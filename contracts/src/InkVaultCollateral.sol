// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import {Ownable2StepUpgradeable} from "@openzeppelin/contracts-upgradeable/access/Ownable2StepUpgradeable.sol";
import {
    ReentrancyGuardTransientUpgradeable
} from "@openzeppelin/contracts-upgradeable/utils/ReentrancyGuardTransientUpgradeable.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {IInkVaultCollateral} from "./interfaces/IInkVaultCollateral.sol";
import {IInkVaultPool} from "./interfaces/IInkVaultPool.sol";
import {IMarketPart} from "./interfaces/IMarketPart.sol";
import {IInkVaultOracle} from "./interfaces/IInkVaultOracle.sol";
import {IInkVaultLiquidator} from "./interfaces/IInkVaultLiquidator.sol";
import {IChimeraToken404, IWETH} from "./interfaces/external/IChimeraToken404.sol";

/// @title InkVaultCollateral
/// @notice Holds borrowers' WIRED (ERC20 side) as collateral, enforces LTV, caps, whitelist and
/// pause, and runs liquidations through the liquidator. Debt lives in the pool.
contract InkVaultCollateral is
    IMarketPart,
    IInkVaultCollateral,
    Initializable,
    UUPSUpgradeable,
    Ownable2StepUpgradeable,
    ReentrancyGuardTransientUpgradeable
{
    using Math for uint256;
    using SafeERC20 for IERC20;

    uint256 internal constant BPS = 10_000;
    uint256 internal constant WAD = 1e18;
    /// @notice Upper bound for the liquidation reward.
    uint256 public constant MAX_LIQUIDATION_REWARD_BPS = 2_000;
    /// @notice Upper bound for the sale floor, so it always leaves room for fees and price impact.
    uint256 public constant MAX_MIN_SALE_BPS = 9_000;
    /// @notice Gas forwarded when paying a liquidation surplus to the borrower in native ETH.
    /// If that call fails, the surplus is paid in WETH instead, so a borrower cannot block its own
    /// liquidation by rejecting ETH.
    uint256 public constant SURPLUS_ETH_GAS = 50_000;

    /// @notice Smallest debt a borrow can leave, so that every loan is worth a liquidator's gas.
    uint256 public constant MIN_DEBT = 0.01 ether;

    IChimeraToken404 public immutable WIRED;
    IWETH public immutable WETH;

    // ---- Storage ----

    IInkVaultPool public pool;
    IInkVaultOracle public oracle;
    IInkVaultLiquidator public liquidator;

    mapping(address => uint256) internal _collateral;
    uint256 public totalCollateral;

    uint256 public maxLtvBps;
    uint256 public liquidationLtvBps;
    uint256 public liquidationRewardBps;
    uint256 public minSaleBps;
    uint256 public globalDebtCap;
    uint256 public walletDebtCap;
    bool public whitelistEnabled;
    bool public borrowPaused;
    mapping(address => bool) public isWhitelisted;
    /// @notice Blocks collateral from wallets without debt. Borrowers can always add collateral to protect a loan.
    bool public collateralPaused;
    /// @notice Emergency pause guardian. Appended after every pre-existing variable so upgrading a
    /// live proxy keeps the old storage layout untouched (it packs into the free bytes of the
    /// `collateralPaused` slot). The guardian can only flip the two pause flags, instantly, so an
    /// emergency never waits for the 48h timelock that owns this contract. It has no other power:
    /// it cannot change parameters, oracle, liquidator, itself, or upgrade. Zero disables it.
    address public guardian;

    // ---- Events (admin) ----

    event PoolSet(address indexed pool);
    event OracleSet(address indexed oracle);
    event LiquidatorSet(address indexed liquidator);
    event LtvParamsSet(uint256 maxLtvBps, uint256 liquidationLtvBps);
    event LiquidationRewardSet(uint256 liquidationRewardBps);
    event MinSaleSet(uint256 minSaleBps);
    event GlobalDebtCapSet(uint256 cap);
    event WalletDebtCapSet(uint256 cap);
    event WhitelistEnabledSet(bool enabled);
    event WhitelistSet(address indexed who, bool allowed);
    event BorrowPausedSet(bool paused);
    event CollateralPausedSet(bool paused);
    event GuardianSet(address indexed guardian);
    event SurplusPaid(address indexed borrower, uint256 amount, bool asWeth);

    // ---- Errors ----

    error ZeroAmount();
    error ZeroAddress();
    error InvalidParameter();
    error BorrowPaused();
    error CollateralPaused();
    error NotWhitelisted();
    error OracleUnsafe();
    error OracleZeroPrice();
    error DebtTooSmall();
    error ExceedsMaxLtv();
    error ExceedsWalletCap();
    error ExceedsGlobalCap();
    error InsufficientCollateral();
    error NotLiquidatable();
    error NoCollateral();
    error TransferFailed();
    error EthTransferFailed();
    error UnexpectedEth();
    error LiquidatorShortfall();
    error WrongToken();
    error NotGuardianOrOwner();

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor(address wired, address weth) {
        if (wired == address(0) || weth == address(0)) revert ZeroAddress();
        WIRED = IChimeraToken404(wired);
        WETH = IWETH(weth);
        _disableInitializers();
    }

    function initialize(address owner_, address pool_, address oracle_, address liquidator_) external initializer {
        if (pool_ == address(0) || oracle_ == address(0) || liquidator_ == address(0)) revert ZeroAddress();
        __Ownable_init(owner_);
        __Ownable2Step_init();
        __ReentrancyGuardTransient_init();
        __UUPSUpgradeable_init();

        // Must happen before any WIRED arrives, or deposits would mint NFTs to the vault.
        _optOutOfNfts();

        _requireSameToken(oracle_);
        _requireSameToken(liquidator_);
        pool = IInkVaultPool(pool_);
        emit PoolSet(pool_);
        oracle = IInkVaultOracle(oracle_);
        emit OracleSet(oracle_);
        liquidator = IInkVaultLiquidator(liquidator_);
        emit LiquidatorSet(liquidator_);

        maxLtvBps = 3_500;
        liquidationLtvBps = 5_000;
        emit LtvParamsSet(3_500, 5_000);
        liquidationRewardBps = 500;
        emit LiquidationRewardSet(500);
        minSaleBps = 7_000;
        emit MinSaleSet(7_000);
        globalDebtCap = 5 ether;
        emit GlobalDebtCapSet(5 ether);
        walletDebtCap = 0.7 ether;
        emit WalletDebtCapSet(0.7 ether);
        whitelistEnabled = true;
        emit WhitelistEnabledSet(true);
    }

    /// @dev Native ETH only arrives from WETH when unwrapping liquidation proceeds.
    receive() external payable {
        if (msg.sender != address(WETH)) revert UnexpectedEth();
    }

    // =====================================================================
    // Borrowers
    // =====================================================================

    /// @inheritdoc IInkVaultCollateral
    function depositCollateral(uint256 amount) public virtual nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (collateralPaused && pool.debtOf(msg.sender) == 0) revert CollateralPaused();
        uint256 before = WIRED.balanceOf(address(this));
        if (!WIRED.transferFrom(msg.sender, address(this), amount)) revert TransferFailed();
        // Credit what actually arrived, in case the (upgradeable) token ever takes a fee.
        uint256 received = WIRED.balanceOf(address(this)) - before;
        if (received == 0) revert ZeroAmount();
        _collateral[msg.sender] += received;
        totalCollateral += received;
        emit CollateralDeposited(msg.sender, received);
    }

    /// @inheritdoc IInkVaultCollateral
    /// @dev A position with no debt can always withdraw, without reading the oracle.
    function withdrawCollateral(uint256 amount, address to) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (to == address(0)) revert ZeroAddress();
        uint256 coll = _collateral[msg.sender];
        if (amount > coll) revert InsufficientCollateral();

        pool.accrue();
        uint256 debt = pool.debtOf(msg.sender);
        uint256 remaining = coll - amount;
        if (debt > 0) {
            (uint256 px, bool safe) = _freshPrice();
            if (!safe) revert OracleUnsafe();
            if (debt * BPS > _value(remaining, px) * maxLtvBps) revert ExceedsMaxLtv();
        }

        _collateral[msg.sender] = remaining;
        totalCollateral -= amount;
        emit CollateralWithdrawn(msg.sender, to, amount);
        if (!WIRED.transfer(to, amount)) revert TransferFailed();
    }

    /// @inheritdoc IInkVaultCollateral
    function borrow(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (borrowPaused) revert BorrowPaused();
        if (whitelistEnabled && !isWhitelisted[msg.sender]) revert NotWhitelisted();

        (uint256 px, bool safe) = _freshPrice();
        if (!safe) revert OracleUnsafe();

        pool.accrue();
        uint256 newDebt = pool.debtOf(msg.sender) + amount;
        if (newDebt < MIN_DEBT) revert DebtTooSmall();
        if (newDebt * BPS > _value(_collateral[msg.sender], px) * maxLtvBps) revert ExceedsMaxLtv();
        if (newDebt > walletDebtCap) revert ExceedsWalletCap();
        if (pool.totalDebt() + amount > globalDebtCap) revert ExceedsGlobalCap();

        emit Borrowed(msg.sender, amount);
        pool.borrowFor(msg.sender, amount, payable(msg.sender));

        // The pool rounds scaled debt up, so the debt actually booked can exceed
        // `debt + amount` by a wei or so and slip past the checks above. Re-check
        // the booked debt exactly; a breach reverts the whole borrow, ETH included.
        uint256 bookedDebt = pool.debtOf(msg.sender);
        if (bookedDebt * BPS > _value(_collateral[msg.sender], px) * maxLtvBps) revert ExceedsMaxLtv();
        if (bookedDebt > walletDebtCap) revert ExceedsWalletCap();
        if (pool.totalDebt() > globalDebtCap) revert ExceedsGlobalCap();
    }

    // =====================================================================
    // Liquidation
    // =====================================================================

    /// @inheritdoc IInkVaultCollateral
    /// @dev Proceeds are split with the caller's reward subordinated to the lenders:
    ///   - proceeds >= debt * (1 + r): repay all, reward = debt * r, surplus to the borrower.
    ///   - otherwise: repaid = min(debt, proceeds), reward = proceeds - repaid, and any debt
    ///     left over is written off. So whenever the sale covers the debt, lenders are made
    ///     whole before the caller earns anything, and in a deeper shortfall every wei of
    ///     proceeds goes to the lenders instead of part of it funding the reward.
    /// Uses the oracle's liquidation price, the twap, so a spot pushed in the same transaction neither
    /// liquidates a healthy position nor protects an unsafe one. The sale floor stops a caller from dumping the pool around the
    /// sale and pocketing the difference. Runs while the circuit breaker is tripped.
    function liquidate(address borrower, uint256 minWethOut) external nonReentrant {
        uint256 coll = _collateral[borrower];
        if (coll == 0) revert NoCollateral();

        uint256 value = _value(coll, _freshLiquidationPrice());
        pool.accrue();
        uint256 debt = pool.debtOf(borrower);
        if (debt == 0 || debt * BPS <= value * liquidationLtvBps) revert NotLiquidatable();

        // Effects: the borrower loses all collateral.
        _collateral[borrower] = 0;
        totalCollateral -= coll;

        uint256 proceeds = _sell(coll, Math.max(minWethOut, value * minSaleBps / BPS));
        (uint256 toRepay, uint256 reward, uint256 surplus) = _split(proceeds, debt);

        uint256 repaid;
        if (toRepay > 0) {
            IERC20(address(WETH)).forceApprove(address(pool), toRepay);
            repaid = pool.repayWithWETH(borrower, toRepay);
            // repaid <= toRepay; anything not taken by the pool goes to the borrower.
            surplus += toRepay - repaid;
        }

        uint256 badDebt = pool.debtOf(borrower);
        if (badDebt > 0) pool.writeOff(borrower, badDebt);

        emit Liquidated(borrower, msg.sender, coll, proceeds, repaid, reward, badDebt);

        // Interactions: pay out last.
        if (reward > 0) {
            WETH.withdraw(reward);
            (bool ok,) = payable(msg.sender).call{value: reward}("");
            if (!ok) revert EthTransferFailed();
        }
        if (surplus > 0) _paySurplus(borrower, surplus);
    }

    /// @dev Send `amount` WIRED to the liquidator and sell it. Returns the WETH that actually arrived.
    function _sell(uint256 amount, uint256 minWethOut) internal returns (uint256 proceeds) {
        IInkVaultLiquidator liq = liquidator;
        if (!WIRED.transfer(address(liq), amount)) revert TransferFailed();
        uint256 wethBefore = WETH.balanceOf(address(this));
        uint256 reported = liq.sellCollateral(amount, minWethOut, address(this));
        proceeds = WETH.balanceOf(address(this)) - wethBefore;
        if (proceeds < reported || proceeds < minWethOut) revert LiquidatorShortfall();
    }

    /// @dev Split sale proceeds into (debt to repay, caller reward, borrower surplus).
    function _split(uint256 proceeds, uint256 debt)
        internal
        view
        returns (uint256 toRepay, uint256 reward, uint256 surplus)
    {
        uint256 r = liquidationRewardBps;
        uint256 fullCost = debt + debt * r / BPS;
        if (proceeds >= fullCost) {
            toRepay = debt;
            reward = fullCost - debt;
            surplus = proceeds - fullCost;
        } else {
            // Shortfall: lenders first. The reward is only what is left after the
            // debt is covered, so it shrinks to zero before lenders lose a wei.
            toRepay = Math.min(debt, proceeds);
            reward = proceeds - toRepay;
        }
    }

    /// @dev Try native ETH with a gas cap; fall back to WETH so the borrower cannot block liquidation.
    function _paySurplus(address borrower, uint256 amount) internal {
        WETH.withdraw(amount);
        (bool ok,) = payable(borrower).call{value: amount, gas: SURPLUS_ETH_GAS}("");
        if (!ok) {
            WETH.deposit{value: amount}();
            if (!WETH.transfer(borrower, amount)) revert TransferFailed();
        }
        emit SurplusPaid(borrower, amount, !ok);
    }

    // =====================================================================
    // Views
    // =====================================================================

    function collateralOf(address borrower) external view returns (uint256) {
        return _collateral[borrower];
    }

    /// @inheritdoc IInkVaultCollateral
    function collateralValue(address borrower) public view returns (uint256) {
        (uint256 px,) = oracle.price();
        return _value(_collateral[borrower], px);
    }

    /// @inheritdoc IInkVaultCollateral
    function ltvOf(address borrower) public view returns (uint256) {
        uint256 debt = pool.debtOf(borrower);
        if (debt == 0) return 0;
        uint256 value = collateralValue(borrower);
        if (value == 0) return type(uint256).max;
        return debt.mulDiv(BPS, value, Math.Rounding.Ceil);
    }

    /// @inheritdoc IInkVaultCollateral
    /// @dev Also bounded by the pool's available cash. Returns 0 when borrowing is not possible now
    /// (paused, not whitelisted, oracle unsafe, or less than MIN_DEBT would be owed).
    function maxBorrow(address borrower) external view returns (uint256) {
        if (borrowPaused) return 0;
        if (whitelistEnabled && !isWhitelisted[borrower]) return 0;
        (uint256 px, bool safe) = oracle.price();
        if (!safe || px == 0) return 0;

        uint256 debt = pool.debtOf(borrower);
        uint256 limit = _value(_collateral[borrower], px) * maxLtvBps / BPS;
        if (walletDebtCap < limit) limit = walletDebtCap;
        if (limit <= debt) return 0;
        uint256 room = limit - debt;

        uint256 total = pool.totalDebt();
        uint256 globalRoom = globalDebtCap > total ? globalDebtCap - total : 0;
        if (globalRoom < room) room = globalRoom;

        uint256 cash_ = pool.cash();
        if (cash_ < room) room = cash_;

        // Once the borrow index is above 1, scaled-debt rounding books a wei or
        // so more debt than requested, so quoting the exact room would quote an
        // amount that then reverts at the cap. Quote a few wei less instead.
        uint256 index = pool.borrowIndex();
        if (index > WAD) {
            uint256 buffer = index / WAD + 2;
            if (room <= buffer) return 0;
            room -= buffer;
        }
        return debt + room < MIN_DEBT ? 0 : room;
    }

    /// @inheritdoc IInkVaultCollateral
    function isLiquidatable(address borrower) external view returns (bool) {
        uint256 coll = _collateral[borrower];
        if (coll == 0) return false;
        uint256 debt = pool.debtOf(borrower);
        if (debt == 0) return false;
        (uint256 px, bool ready) = oracle.liquidationPrice();
        return ready && px > 0 && debt * BPS > _value(coll, px) * liquidationLtvBps;
    }

    // =====================================================================
    // Admin
    // =====================================================================

    function setLtvParams(uint256 maxLtv, uint256 liquidationLtv) external onlyOwner {
        if (maxLtv == 0 || maxLtv >= liquidationLtv || liquidationLtv >= BPS) revert InvalidParameter();
        maxLtvBps = maxLtv;
        liquidationLtvBps = liquidationLtv;
        emit LtvParamsSet(maxLtv, liquidationLtv);
    }

    function setLiquidationReward(uint256 bps) external onlyOwner {
        if (bps > MAX_LIQUIDATION_REWARD_BPS) revert InvalidParameter();
        liquidationRewardBps = bps;
        emit LiquidationRewardSet(bps);
    }

    /// @notice Zero turns the sale floor off, in case a collapsed market makes it block liquidations.
    function setMinSaleBps(uint256 bps) external onlyOwner {
        if (bps > MAX_MIN_SALE_BPS) revert InvalidParameter();
        minSaleBps = bps;
        emit MinSaleSet(bps);
    }

    function setGlobalDebtCap(uint256 cap) external onlyOwner {
        globalDebtCap = cap;
        emit GlobalDebtCapSet(cap);
    }

    function setWalletDebtCap(uint256 cap) external onlyOwner {
        walletDebtCap = cap;
        emit WalletDebtCapSet(cap);
    }

    function setWhitelistEnabled(bool enabled) external onlyOwner {
        whitelistEnabled = enabled;
        emit WhitelistEnabledSet(enabled);
    }

    function setWhitelisted(address[] calldata accounts, bool allowed) external onlyOwner {
        for (uint256 i; i < accounts.length; ++i) {
            isWhitelisted[accounts[i]] = allowed;
            emit WhitelistSet(accounts[i], allowed);
        }
    }

    /// @notice Set or clear the emergency pause guardian. Owner only, so once ownership moves to
    /// the timelock, changing the guardian is itself a 48h-delayed operation.
    function setGuardian(address guardian_) external onlyOwner {
        guardian = guardian_;
        emit GuardianSet(guardian_);
    }

    /// @dev Owner or guardian. The guardian exists so pausing in an emergency does not wait for
    /// the timelock; unpausing is allowed too, so a mistaken pause can be undone instantly.
    modifier onlyOwnerOrGuardian() {
        if (msg.sender != owner() && msg.sender != guardian) revert NotGuardianOrOwner();
        _;
    }

    function setBorrowPaused(bool paused) external onlyOwnerOrGuardian {
        borrowPaused = paused;
        emit BorrowPausedSet(paused);
    }

    function setCollateralPaused(bool paused) external onlyOwnerOrGuardian {
        collateralPaused = paused;
        emit CollateralPausedSet(paused);
    }

    function setOracle(address oracle_) external onlyOwner {
        if (oracle_ == address(0)) revert ZeroAddress();
        _requireSameToken(oracle_);
        oracle = IInkVaultOracle(oracle_);
        emit OracleSet(oracle_);
    }

    function setLiquidator(address liquidator_) external onlyOwner {
        if (liquidator_ == address(0)) revert ZeroAddress();
        _requireSameToken(liquidator_);
        liquidator = IInkVaultLiquidator(liquidator_);
        emit LiquidatorSet(liquidator_);
    }

    /// @notice The token this vault holds.
    function collateralToken() public view returns (address) {
        return address(WIRED);
    }

    /// @dev Every market has the same storage layout, so another market's implementation would be accepted and leave
    /// the collateral stuck. The same check stops an oracle or a liquidator made for another token.
    function _authorizeUpgrade(address implementation) internal view override onlyOwner {
        _requireSameToken(implementation);
    }

    function _requireSameToken(address part) internal view {
        if (IMarketPart(part).collateralToken() != address(WIRED)) revert WrongToken();
    }

    /// @dev Each 404 token has its own way to hold tokens without NFTs.
    function _optOutOfNfts() internal virtual {
        WIRED.setSkipNFT(true);
    }

    // =====================================================================
    // Internal
    // =====================================================================

    /// @dev Poke the oracle opportunistically (never reverts), then read the price.
    function _freshPrice() internal returns (uint256 px, bool safe) {
        IInkVaultOracle o = oracle;
        try o.poke() {} catch {}
        (px, safe) = o.price();
        if (px == 0) revert OracleZeroPrice();
    }

    /// @dev Same as _freshPrice for liquidations. Reverts if the TWAP cannot be trusted.
    function _freshLiquidationPrice() internal returns (uint256 px) {
        IInkVaultOracle o = oracle;
        try o.poke() {} catch {}
        bool ready;
        (px, ready) = o.liquidationPrice();
        if (!ready) revert OracleUnsafe();
        if (px == 0) revert OracleZeroPrice();
    }

    function _value(uint256 amount, uint256 px) internal pure returns (uint256) {
        return amount.mulDiv(px, WAD);
    }
}
