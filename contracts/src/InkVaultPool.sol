// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import {Ownable2StepUpgradeable} from "@openzeppelin/contracts-upgradeable/access/Ownable2StepUpgradeable.sol";
import {
    ReentrancyGuardTransientUpgradeable
} from "@openzeppelin/contracts-upgradeable/utils/ReentrancyGuardTransientUpgradeable.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {IInkVaultPool} from "./interfaces/IInkVaultPool.sol";
import {IWETH} from "./interfaces/external/IChimeraToken404.sol";

/// @title InkVaultPool
/// @notice ETH lending pool for InkVault. Lenders deposit native ETH and receive shares; the vault opens
/// debt on behalf of borrowers. ETH is held as WETH. Debt grows with a per-second borrow index.
///
/// Accounting notes:
/// - All balances are tracked internally (`_held`). WETH or ETH sent to the pool outside the API is
///   ignored, so donations cannot move the share price (first-depositor inflation attack). Virtual
///   shares and a virtual asset add a second layer of protection.
/// - `reserves` is the protocol's claim on the pool. It is protected cash: lenders and borrowers can
///   only use `cash() = held WETH - reserves`. When interest is still owed (not yet repaid in cash),
///   the reserve can exceed the WETH held; `cash()` is then 0 until repayments arrive.
/// - `totalAssets() = held WETH + totalDebt - reserves` (the interface's "cash + totalDebt - reserves",
///   with cash meaning the gross WETH held).
contract InkVaultPool is
    IInkVaultPool,
    Initializable,
    UUPSUpgradeable,
    Ownable2StepUpgradeable,
    ReentrancyGuardTransientUpgradeable
{
    using Math for uint256;

    // ---- Constants ----

    uint256 internal constant WAD = 1e18;
    uint256 internal constant BPS = 10_000;
    uint256 internal constant SECONDS_PER_YEAR = 365 days;
    /// @dev Virtual shares/assets used in share conversions (inflation attack protection).
    uint256 internal constant VIRTUAL_SHARES = 1e6;
    uint256 internal constant VIRTUAL_ASSETS = 1;
    uint256 public constant MAX_RESERVE_FACTOR_BPS = 5_000;
    uint256 public constant MAX_APR = 10e18; // 1000% APR, sanity bound for setRateModel

    /// @notice Wrapped ether. Immutable: lives in the implementation's code.
    IWETH public immutable WETH;

    // ---- Storage ----

    address public vault;

    uint256 internal _totalShares;
    mapping(address => uint256) internal _shares;

    /// @dev WETH held by the pool according to its own accounting (includes reserves).
    uint256 internal _held;
    uint256 internal _reserves;

    /// @dev Debt is stored scaled by the borrow index: debt = scaled * borrowIndex / 1e18.
    uint256 public borrowIndex;
    uint256 public lastAccrual;
    uint256 internal _totalScaledDebt;
    mapping(address => uint256) internal _scaledDebt;

    uint256 public reserveFactorBps;

    /// @notice Kinked rate model, APRs scaled by 1e18 (1e18 = 100% APR).
    uint256 public baseRateApr;
    uint256 public kinkRateApr;
    uint256 public maxRateApr;
    uint256 public kinkUtilization;

    /// @inheritdoc IInkVaultPool
    uint256 public depositCap;

    // ---- Events (admin) ----

    event VaultSet(address indexed vault);
    event ReserveFactorSet(uint256 reserveFactorBps);
    event RateModelSet(uint256 baseRateApr, uint256 kinkRateApr, uint256 maxRateApr, uint256 kinkUtilization);
    event DepositCapSet(uint256 cap);
    event ReservesWithdrawn(address indexed to, uint256 amount);

    // ---- Errors ----

    error ZeroAmount();
    error ZeroAddress();
    error ZeroShares();
    error OnlyVault();
    error ExceedsDepositCap();
    error InsufficientShares();
    error InsufficientCash();
    error NoDebt();
    error EthTransferFailed();
    error UnexpectedEth();
    error InvalidParameter();

    modifier onlyVault() {
        if (msg.sender != vault) revert OnlyVault();
        _;
    }

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor(address weth) {
        if (weth == address(0)) revert ZeroAddress();
        WETH = IWETH(weth);
        _disableInitializers();
    }

    /// @param owner_ initial owner (the deployer; ownership is then moved to the Safe in two steps).
    /// @param vault_ the collateral vault; may be zero and set later with setVault.
    function initialize(address owner_, address vault_) external initializer {
        __Ownable_init(owner_);
        __Ownable2Step_init();
        __ReentrancyGuardTransient_init();
        __UUPSUpgradeable_init();

        vault = vault_;
        emit VaultSet(vault_);

        borrowIndex = WAD;
        lastAccrual = block.timestamp;

        reserveFactorBps = 1_500;
        emit ReserveFactorSet(1_500);

        baseRateApr = 0.02e18;
        kinkRateApr = 0.2e18;
        maxRateApr = 1e18;
        kinkUtilization = 0.8e18;
        emit RateModelSet(0.02e18, 0.2e18, 1e18, 0.8e18);

        depositCap = 10 ether;
        emit DepositCapSet(10 ether);
    }

    /// @dev Only WETH may send native ETH (when unwrapping).
    receive() external payable {
        if (msg.sender != address(WETH)) revert UnexpectedEth();
    }

    // =====================================================================
    // Lenders
    // =====================================================================

    /// @inheritdoc IInkVaultPool
    function deposit() external payable nonReentrant returns (uint256 shares) {
        if (msg.value == 0) revert ZeroAmount();
        _accrue();
        // Price shares on the state before this deposit.
        uint256 assetsBefore = _totalAssets();
        if (assetsBefore + msg.value > depositCap) revert ExceedsDepositCap();
        shares = _convertToShares(msg.value, assetsBefore);
        if (shares == 0) revert ZeroShares();

        WETH.deposit{value: msg.value}();
        _held += msg.value;
        _totalShares += shares;
        _shares[msg.sender] += shares;

        emit Deposit(msg.sender, msg.value, shares);
    }

    /// @inheritdoc IInkVaultPool
    /// @dev Never paused. Limited only by available cash.
    function withdraw(uint256 shares, address payable to) external nonReentrant returns (uint256 assets) {
        if (shares == 0) revert ZeroAmount();
        if (to == address(0)) revert ZeroAddress();
        if (shares > _shares[msg.sender]) revert InsufficientShares();
        _accrue();

        assets = _convertToAssets(shares, _totalAssets());
        if (assets == 0) revert ZeroAmount();
        if (assets > cash()) revert InsufficientCash();

        _shares[msg.sender] -= shares;
        _totalShares -= shares;
        _held -= assets;

        emit Withdraw(msg.sender, to, assets, shares);

        _sendEth(to, assets);
    }

    // =====================================================================
    // Borrowing
    // =====================================================================

    /// @inheritdoc IInkVaultPool
    function borrowFor(address borrower, uint256 amount, address payable to) external onlyVault nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (borrower == address(0) || to == address(0)) revert ZeroAddress();
        _accrue();
        if (amount > cash()) revert InsufficientCash();

        // Round the scaled debt up so the borrower owes at least `amount`.
        uint256 scaled = amount.mulDiv(WAD, borrowIndex, Math.Rounding.Ceil);
        _scaledDebt[borrower] += scaled;
        _totalScaledDebt += scaled;
        _held -= amount;

        emit Borrow(borrower, to, amount);

        _sendEth(to, amount);
    }

    /// @inheritdoc IInkVaultPool
    /// @dev Never paused. Anyone can repay for anyone.
    function repayFor(address borrower) external payable nonReentrant returns (uint256 repaid) {
        if (msg.value == 0) revert ZeroAmount();
        _accrue();

        repaid = _repay(borrower, msg.value);

        WETH.deposit{value: repaid}();
        _held += repaid;

        emit Repay(msg.sender, borrower, repaid);

        uint256 refund = msg.value - repaid;
        // The excess was never wrapped: send it back as native ETH.
        if (refund > 0) _sendNative(payable(msg.sender), refund);
    }

    /// @inheritdoc IInkVaultPool
    /// @dev Anyone can call. Pulls only the amount applied to the debt.
    function repayWithWETH(address borrower, uint256 amount) external nonReentrant returns (uint256 repaid) {
        if (amount == 0) revert ZeroAmount();
        _accrue();

        repaid = _repay(borrower, amount);

        _held += repaid;
        emit Repay(msg.sender, borrower, repaid);

        if (!WETH.transferFrom(msg.sender, address(this), repaid)) revert InsufficientCash();
    }

    function _repay(address borrower, uint256 amount) internal returns (uint256 repaid) {
        uint256 scaledBefore = _scaledDebt[borrower];
        repaid = _reduceDebt(borrower, amount);
        if (repaid == 0) revert NoDebt();
        // A few wei can round down to no reduction at all: do not keep them. The vault is exempt, so that tiny
        // sale proceeds never block a liquidation.
        if (_scaledDebt[borrower] == scaledBefore && msg.sender != vault) revert ZeroAmount();
    }

    /// @inheritdoc IInkVaultPool
    function writeOff(address borrower, uint256 amount) external onlyVault nonReentrant {
        if (amount == 0) revert ZeroAmount();
        _accrue();
        uint256 written = _reduceDebt(borrower, amount);
        if (written == 0) revert NoDebt();
        // The protocol's share of interest that will never be paid is lost with the loan. Without this, the next
        // lender's deposit would cover it.
        uint256 left = _held + _debtAt(_totalScaledDebt, borrowIndex);
        if (_reserves > left) _reserves = left;
        emit WriteOff(borrower, written);
    }

    /// @dev Reduce `borrower`'s debt by up to `amount`. Returns the amount actually applied.
    /// Rounds the burned scaled debt down (in favour of the pool) unless the debt is cleared.
    function _reduceDebt(address borrower, uint256 amount) internal returns (uint256 applied) {
        uint256 scaled = _scaledDebt[borrower];
        if (scaled == 0) return 0;
        uint256 index = borrowIndex;
        uint256 debt = scaled.mulDiv(index, WAD, Math.Rounding.Ceil);

        uint256 burn;
        if (amount >= debt) {
            applied = debt;
            burn = scaled;
        } else {
            applied = amount;
            burn = amount.mulDiv(WAD, index, Math.Rounding.Floor);
        }
        _scaledDebt[borrower] = scaled - burn;
        _totalScaledDebt -= burn;
    }

    // =====================================================================
    // Interest
    // =====================================================================

    /// @inheritdoc IInkVaultPool
    function accrue() external {
        _accrue();
    }

    function _accrue() internal {
        uint256 dt = block.timestamp - lastAccrual;
        if (dt == 0) return;
        lastAccrual = block.timestamp;

        uint256 totalScaled = _totalScaledDebt;
        if (totalScaled == 0) return;

        uint256 oldIndex = borrowIndex;
        uint256 rate = _borrowRatePerSecond(_utilization(_debtAt(totalScaled, oldIndex), _cashOf(_held, _reserves)));
        uint256 newIndex = oldIndex + oldIndex.mulDiv(rate * dt, WAD);
        if (newIndex == oldIndex) return;

        uint256 interest = _debtAt(totalScaled, newIndex) - _debtAt(totalScaled, oldIndex);
        uint256 toReserve = interest * reserveFactorBps / BPS;
        borrowIndex = newIndex;
        _reserves += toReserve;

        emit Accrue(interest, toReserve, newIndex);
    }

    /// @dev State as if accrue() ran now: (borrowIndex, reserves).
    function _previewAccrue() internal view returns (uint256 index, uint256 reserves_) {
        index = borrowIndex;
        reserves_ = _reserves;
        uint256 dt = block.timestamp - lastAccrual;
        uint256 totalScaled = _totalScaledDebt;
        if (dt == 0 || totalScaled == 0) return (index, reserves_);

        uint256 rate = _borrowRatePerSecond(_utilization(_debtAt(totalScaled, index), _cashOf(_held, reserves_)));
        uint256 newIndex = index + index.mulDiv(rate * dt, WAD);
        uint256 interest = _debtAt(totalScaled, newIndex) - _debtAt(totalScaled, index);
        return (newIndex, reserves_ + interest * reserveFactorBps / BPS);
    }

    function _debtAt(uint256 scaled, uint256 index) internal pure returns (uint256) {
        return scaled.mulDiv(index, WAD, Math.Rounding.Ceil);
    }

    function _cashOf(uint256 held, uint256 reserves_) internal pure returns (uint256) {
        return held > reserves_ ? held - reserves_ : 0;
    }

    function _utilization(uint256 debt, uint256 cash_) internal pure returns (uint256) {
        if (debt == 0) return 0;
        return debt.mulDiv(WAD, cash_ + debt);
    }

    /// @dev Kinked curve. APR at utilization u (1e18 = 100%), converted to a per-second rate.
    function _borrowRatePerSecond(uint256 u) internal view returns (uint256) {
        uint256 kink = kinkUtilization;
        uint256 apr;
        if (u <= kink) {
            apr = baseRateApr + (kinkRateApr - baseRateApr).mulDiv(u, kink);
        } else {
            if (u > WAD) u = WAD;
            apr = kinkRateApr + (maxRateApr - kinkRateApr).mulDiv(u - kink, WAD - kink);
        }
        return apr / SECONDS_PER_YEAR;
    }

    // =====================================================================
    // Views
    // =====================================================================

    function sharesOf(address lender) external view returns (uint256) {
        return _shares[lender];
    }

    function totalShares() external view returns (uint256) {
        return _totalShares;
    }

    function convertToAssets(uint256 shares) external view returns (uint256) {
        return _convertToAssets(shares, totalAssets());
    }

    function convertToShares(uint256 assets) external view returns (uint256) {
        return _convertToShares(assets, totalAssets());
    }

    function _convertToShares(uint256 assets, uint256 totalAssets_) internal view returns (uint256) {
        return assets.mulDiv(_totalShares + VIRTUAL_SHARES, totalAssets_ + VIRTUAL_ASSETS, Math.Rounding.Floor);
    }

    function _convertToAssets(uint256 shares, uint256 totalAssets_) internal view returns (uint256) {
        return shares.mulDiv(totalAssets_ + VIRTUAL_ASSETS, _totalShares + VIRTUAL_SHARES, Math.Rounding.Floor);
    }

    /// @inheritdoc IInkVaultPool
    function debtOf(address borrower) external view returns (uint256) {
        (uint256 index,) = _previewAccrue();
        return _debtAt(_scaledDebt[borrower], index);
    }

    /// @inheritdoc IInkVaultPool
    function totalDebt() public view returns (uint256) {
        (uint256 index,) = _previewAccrue();
        return _debtAt(_totalScaledDebt, index);
    }

    /// @inheritdoc IInkVaultPool
    function cash() public view returns (uint256) {
        (, uint256 reserves_) = _previewAccrue();
        return _cashOf(_held, reserves_);
    }

    /// @inheritdoc IInkVaultPool
    function reserves() external view returns (uint256) {
        (, uint256 reserves_) = _previewAccrue();
        return reserves_;
    }

    /// @notice WETH held by the pool according to its accounting, reserves included.
    function heldWeth() external view returns (uint256) {
        return _held;
    }

    /// @inheritdoc IInkVaultPool
    function totalAssets() public view returns (uint256) {
        (uint256 index, uint256 reserves_) = _previewAccrue();
        return _totalAssetsAt(_debtAt(_totalScaledDebt, index), reserves_);
    }

    /// @dev Uses current storage; call after _accrue().
    function _totalAssets() internal view returns (uint256) {
        return _totalAssetsAt(_debtAt(_totalScaledDebt, borrowIndex), _reserves);
    }

    function _totalAssetsAt(uint256 debt, uint256 reserves_) internal view returns (uint256) {
        uint256 gross = _held + debt;
        return gross > reserves_ ? gross - reserves_ : 0;
    }

    /// @inheritdoc IInkVaultPool
    function utilization() public view returns (uint256) {
        (uint256 index, uint256 reserves_) = _previewAccrue();
        return _utilization(_debtAt(_totalScaledDebt, index), _cashOf(_held, reserves_));
    }

    /// @inheritdoc IInkVaultPool
    function borrowRatePerSecond() public view returns (uint256) {
        return _borrowRatePerSecond(utilization());
    }

    /// @inheritdoc IInkVaultPool
    /// @dev borrowRate * utilization * (1 - reserveFactor).
    function supplyRatePerSecond() external view returns (uint256) {
        uint256 u = utilization();
        return _borrowRatePerSecond(u).mulDiv(u, WAD).mulDiv(BPS - reserveFactorBps, BPS);
    }

    // =====================================================================
    // Admin
    // =====================================================================

    /// @notice Only while nobody owes anything: a new vault could not write off or liquidate the old debt.
    function setVault(address vault_) external onlyOwner {
        if (vault_ == address(0)) revert ZeroAddress();
        if (_totalScaledDebt != 0) revert InvalidParameter();
        vault = vault_;
        emit VaultSet(vault_);
    }

    /// @notice Lowering the cap below the current assets only blocks new deposits.
    function setDepositCap(uint256 cap) external onlyOwner {
        depositCap = cap;
        emit DepositCapSet(cap);
    }

    function setReserveFactor(uint256 bps) external onlyOwner {
        if (bps > MAX_RESERVE_FACTOR_BPS) revert InvalidParameter();
        _accrue();
        reserveFactorBps = bps;
        emit ReserveFactorSet(bps);
    }

    function setRateModel(uint256 baseApr, uint256 kinkApr, uint256 maxApr, uint256 kinkU) external onlyOwner {
        if (!(baseApr <= kinkApr && kinkApr <= maxApr && maxApr <= MAX_APR && kinkU > 0 && kinkU < WAD)) {
            revert InvalidParameter();
        }
        _accrue();
        baseRateApr = baseApr;
        kinkRateApr = kinkApr;
        maxRateApr = maxApr;
        kinkUtilization = kinkU;
        emit RateModelSet(baseApr, kinkApr, maxApr, kinkU);
    }

    /// @notice Withdraw protocol reserves as native ETH. Limited by the WETH the pool holds.
    function withdrawReserves(uint256 amount, address payable to) external onlyOwner nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (to == address(0)) revert ZeroAddress();
        _accrue();
        if (amount > _reserves || amount > _held) revert InsufficientCash();
        _reserves -= amount;
        _held -= amount;
        emit ReservesWithdrawn(to, amount);
        _sendEth(to, amount);
    }

    function _authorizeUpgrade(address) internal override onlyOwner {}

    // =====================================================================
    // Internal
    // =====================================================================

    /// @dev Unwrap WETH and send native ETH. State must be final before calling.
    function _sendEth(address payable to, uint256 amount) internal {
        WETH.withdraw(amount);
        _sendNative(to, amount);
    }

    function _sendNative(address payable to, uint256 amount) internal {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert EthTransferFailed();
    }
}
