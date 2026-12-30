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
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";

import {IInkVaultPool} from "../interfaces/IInkVaultPool.sol";
import {IInkVaultOracle} from "../interfaces/IInkVaultOracle.sol";
import {IInkVaultLiquidator} from "../interfaces/IInkVaultLiquidator.sol";
import {IMarketPart} from "../interfaces/IMarketPart.sol";
import {IWETH} from "../interfaces/external/IChimeraToken404.sol";
import {IWiredCollection, IWiredToken, IQuotronNftToken} from "./NftCollections.sol";
import {NftLiquidationLib} from "./NftLiquidationLib.sol";

/// @title InkNftVault
/// @notice Borrowing ETH against a literal NFT, one vault (and one separate InkVaultPool) per
/// collection. The borrower pushes the NFT in with `safeTransferFrom`; the vault registers the
/// exact tokenId, lends against a reference value derived from the fungible token's oracle, and
/// returns the same tokenId on withdrawal. Debt lives in the pool, exactly as in the fungible
/// markets, and a position is open-ended: no fixed term, repay any time.
///
/// Why pushes: the WIRED and QUOTRON collections use a Limit Break transfer validator that
/// blocks approve-and-pull, so the vault can never pull an NFT in. The owner must push it, and
/// `onERC721Received` is the deposit. Every transfer out is likewise a push by the vault as
/// current owner, which the validator allows.
///
/// Liquidation differs per collection because the exit differs:
/// - WIRED: claim the NFTs' pending rewards, `redeem` each NFT for exactly 1 WIRED, sell the
///   WIRED through a dedicated liquidator instance.
/// - SIPHON: `surface` the creatures for 0.95 SIPHON each, sell through a dedicated
///   two-hop liquidator instance.
/// - QUOTRON: hardwiring is irreversible and there is no redeem, so the position itself is
///   sold in a Dutch auction and the buyer receives the exact tokenIds.
///
/// In every case the proceeds split is the fungible markets' split, with the keeper reward
/// subordinated to the lenders: lenders are repaid in full before any reward is paid, the
/// reward shrinks to zero before lenders lose a wei, surplus goes to the borrower, and any
/// remaining debt is written off against the pool (reserves first, then lenders).
///
/// The vault is born paused (deposits and borrows) and is meant to be owned by the Safe, then
/// the timelock, with the Safe as pause guardian. Pausing never blocks repay, withdrawal or
/// liquidation.
contract InkNftVault is Initializable, UUPSUpgradeable, Ownable2StepUpgradeable, ReentrancyGuardTransientUpgradeable {
    using Math for uint256;
    using SafeERC20 for IERC20;

    enum Kind {
        Wired,
        Quotron,
        Siphon
    }

    struct Params {
        uint256 maxLtvBps;
        uint256 liquidationLtvBps;
        uint256 liquidationRewardBps;
        uint256 minSaleBps;
        uint256 globalDebtCap;
        uint256 walletDebtCap;
        uint256 maxNftsPerWallet;
        /// @notice Reference value of one NFT as a share of the fungible oracle price:
        /// WIRED 10_000 (redeem pays exactly 1 token), SIPHON 9_500 (surface pays 0.95),
        /// QUOTRON a haircut (no redeem exists, so the NFT may sell below the fungible price).
        uint256 referenceBps;
    }

    struct Auction {
        address starter;
        uint64 startTime;
        uint256 startPrice;
        uint256 floorPrice;
    }

    uint256 internal constant BPS = 10_000;
    uint256 internal constant WAD = 1e18;

    /// @notice Smallest debt a borrow can leave, so every loan is worth a liquidator's gas.
    uint256 public constant MIN_DEBT = 0.01 ether;
    /// @notice Hard bounds, so a fat-fingered owner call cannot open the vault up.
    uint256 public constant MAX_MAX_LTV_BPS = 5_000;
    uint256 public constant MAX_LIQUIDATION_LTV_BPS = 9_000;
    uint256 public constant MAX_LIQUIDATION_REWARD_BPS = 2_000;
    uint256 public constant MAX_MIN_SALE_BPS = 9_000;
    /// @notice Liquidation converts or transfers the whole position in one transaction, so the
    /// position size is bounded well below any block gas limit.
    uint256 public constant MAX_NFTS_PER_WALLET = 100;
    /// @notice Bounds for the QUOTRON reference haircut. The floor stops the reference value
    /// being set so low that healthy positions liquidate; the ceiling stops it pretending a
    /// hardwired NFT is worth nearly the fungible token when no redeem guarantees that.
    uint256 public constant MIN_REFERENCE_BPS = 1_000;
    uint256 public constant MAX_REFERENCE_BPS = 9_000;
    /// @notice Dutch auction length for QUOTRON positions.
    uint256 public constant AUCTION_DURATION = 3 days;
    /// @notice Auction floor as a share of the auction's start price.
    uint256 public constant AUCTION_FLOOR_BPS = 4_000;
    /// @notice Gas forwarded when paying out in native ETH. If the call fails the amount is
    /// paid in WETH instead, so nobody can block a liquidation or an auction by rejecting ETH.
    uint256 public constant PAYOUT_ETH_GAS = 50_000;

    Kind public immutable kind;
    IERC721 public immutable collection;
    /// @notice The fungible token of the same asset (oracle and liquidator are priced in it).
    IERC20 public immutable token;
    IWETH public immutable WETH;
    /// @notice WIRED rewards ledger; zero for the other kinds.
    address public immutable rewards;

    // ---- Storage ----

    IInkVaultPool public pool;
    IInkVaultOracle public oracle;
    /// @notice Dedicated liquidator instance for this vault. Zero for QUOTRON (auction instead).
    IInkVaultLiquidator public liquidator;
    /// @notice Emergency pause guardian: can only flip the two pause flags. Zero disables it.
    address public guardian;

    uint256 public maxLtvBps;
    uint256 public liquidationLtvBps;
    uint256 public liquidationRewardBps;
    uint256 public minSaleBps;
    uint256 public globalDebtCap;
    uint256 public walletDebtCap;
    uint256 public maxNftsPerWallet;
    uint256 public referenceBps;

    /// @notice Blocks deposits from wallets without debt. A borrower with debt can always add
    /// collateral to protect a loan, so pausing can never trap a position.
    bool public depositPaused;
    bool public borrowPaused;

    /// @notice Registered tokenIds per borrower. An NFT held by the vault but absent here
    /// arrived by a plain (hookless) transfer and is not collateral; see `rescueUnregistered`.
    mapping(address => uint256[]) internal _tokenIds;
    /// @notice Borrower a tokenId is registered to; zero when unregistered.
    mapping(uint256 => address) public registeredOwner;
    /// @dev Index of a tokenId in its owner's array, plus one.
    mapping(uint256 => uint256) internal _indexPlusOne;
    uint256 public totalNfts;

    mapping(address => Auction) internal _auctions;

    uint256[32] private __gap;

    // ---- Events ----

    event NftDeposited(address indexed borrower, uint256 indexed tokenId);
    event NftWithdrawn(address indexed borrower, address indexed to, uint256 indexed tokenId);
    event Borrowed(address indexed borrower, uint256 amount);
    event Liquidated(
        address indexed borrower,
        address indexed keeper,
        uint256 nftCount,
        uint256 proceeds,
        uint256 repaid,
        uint256 reward,
        uint256 badDebt
    );
    event AuctionStarted(
        address indexed borrower, address indexed starter, uint256 startPrice, uint256 floorPrice, bool restarted
    );
    event AuctionCancelled(address indexed borrower);
    event AuctionSold(
        address indexed borrower,
        address indexed buyer,
        address indexed starter,
        uint256 nftCount,
        uint256 price,
        uint256 repaid,
        uint256 reward,
        uint256 badDebt
    );
    event UnregisteredRescued(uint256 indexed tokenId, address indexed to);
    event Erc20Rescued(address indexed token_, address indexed to, uint256 amount);
    event Payout(address indexed to, uint256 amount, bool asWeth);
    event OracleSet(address indexed oracle);
    event LiquidatorSet(address indexed liquidator);
    event GuardianSet(address indexed guardian);
    event LtvParamsSet(uint256 maxLtvBps, uint256 liquidationLtvBps);
    event LiquidationRewardSet(uint256 liquidationRewardBps);
    event MinSaleSet(uint256 minSaleBps);
    event GlobalDebtCapSet(uint256 cap);
    event WalletDebtCapSet(uint256 cap);
    event MaxNftsPerWalletSet(uint256 cap);
    event ReferenceBpsSet(uint256 referenceBps);
    event DepositPausedSet(bool paused);
    event BorrowPausedSet(bool paused);

    // ---- Errors ----

    error ZeroAmount();
    error ZeroAddress();
    error InvalidParameter();
    error WrongCollection();
    error InvalidNft();
    error AlreadyRegistered();
    error NotRegistered();
    error NotPositionOwner();
    error DepositPaused();
    error BorrowPaused();
    error OracleUnsafe();
    error OracleZeroPrice();
    error DebtTooSmall();
    error ExceedsMaxLtv();
    error ExceedsWalletCap();
    error ExceedsGlobalCap();
    error NftCapExceeded();
    error NoCollateral();
    error NotLiquidatable();
    error LiquidatorShortfall();
    error TransferFailed();
    error UnexpectedEth();
    error WrongToken();
    error NotGuardianOrOwner();
    error AuctionKindOnly();
    error AuctionActive();
    error NoAuction();
    error AuctionExpired();
    error AuctionNotCancellable();
    error PriceTooLow();

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor(Kind kind_, address collection_, address token_, address weth, address rewards_) {
        if (collection_ == address(0) || token_ == address(0) || weth == address(0)) revert ZeroAddress();
        if (kind_ == Kind.Wired) {
            if (rewards_ == address(0)) revert ZeroAddress();
        } else if (rewards_ != address(0)) {
            revert InvalidParameter();
        }
        kind = kind_;
        collection = IERC721(collection_);
        token = IERC20(token_);
        WETH = IWETH(weth);
        rewards = rewards_;
        _disableInitializers();
    }

    function initialize(
        address owner_,
        address pool_,
        address oracle_,
        address liquidator_,
        address guardian_,
        Params calldata params
    ) external initializer {
        if (pool_ == address(0) || oracle_ == address(0)) revert ZeroAddress();
        if (kind == Kind.Quotron) {
            if (liquidator_ != address(0)) revert InvalidParameter();
        } else if (liquidator_ == address(0)) {
            revert ZeroAddress();
        }
        __Ownable_init(owner_);
        __Ownable2Step_init();
        __ReentrancyGuardTransient_init();
        __UUPSUpgradeable_init();

        // A WIRED vault must never mint dark NFTs: redeem credits fungible WIRED here, and
        // without the opt-out every whole token would also mint a dark NFT to the vault.
        // With it, dark NFTs also cannot be pushed in (the transfer reverts), which is a
        // second line of defence behind the `permanent` check in the deposit hook.
        if (kind == Kind.Wired) IWiredToken(address(token)).setSkipNFT(true);

        _requireSameToken(oracle_);
        if (liquidator_ != address(0)) _requireSameToken(liquidator_);
        pool = IInkVaultPool(pool_);
        oracle = IInkVaultOracle(oracle_);
        emit OracleSet(oracle_);
        liquidator = IInkVaultLiquidator(liquidator_);
        emit LiquidatorSet(liquidator_);
        guardian = guardian_;
        emit GuardianSet(guardian_);

        _setLtvParams(params.maxLtvBps, params.liquidationLtvBps);
        _setLiquidationReward(params.liquidationRewardBps);
        _setMinSaleBps(params.minSaleBps);
        globalDebtCap = params.globalDebtCap;
        emit GlobalDebtCapSet(params.globalDebtCap);
        walletDebtCap = params.walletDebtCap;
        emit WalletDebtCapSet(params.walletDebtCap);
        _setMaxNftsPerWallet(params.maxNftsPerWallet);
        _setReferenceBps(params.referenceBps);

        // Born closed. The owner (Safe, later the timelock) opens the market explicitly.
        depositPaused = true;
        emit DepositPausedSet(true);
        borrowPaused = true;
        emit BorrowPausedSet(true);
    }

    /// @dev Native ETH only arrives from WETH unwraps, pool repay refunds, or the WIRED
    /// rewards ledger paying out a claim.
    receive() external payable {
        if (msg.sender != address(WETH) && msg.sender != address(pool) && msg.sender != rewards) {
            revert UnexpectedEth();
        }
    }

    // =====================================================================
    // Deposit (push only)
    // =====================================================================

    /// @notice The deposit. The borrower calls `collection.safeTransferFrom(borrower, vault, id)`
    /// and this hook registers the exact tokenId to `from`. There is no pull deposit: the
    /// WIRED/QUOTRON transfer validator blocks it, and one flow for all three collections
    /// keeps the accounting identical.
    /// @dev Reverting here reverts the transfer, so an invalid NFT never lands in the vault.
    /// A plain `transferFrom` deposit skips this hook and registers nothing; the NFT is then
    /// not collateral and only the owner can rescue it (`rescueUnregistered`). The app must
    /// always use `safeTransferFrom`.
    function onERC721Received(address, address from, uint256 tokenId, bytes calldata) external returns (bytes4) {
        if (msg.sender != address(collection)) revert WrongCollection();
        if (from == address(0) || from == address(this)) revert InvalidNft();
        if (registeredOwner[tokenId] != address(0)) revert AlreadyRegistered();
        if (depositPaused && pool.debtOf(from) == 0) revert DepositPaused();
        if (_tokenIds[from].length >= maxNftsPerWallet) revert NftCapExceeded();
        _validateNft(tokenId);

        // A top-up is allowed even while an auction is live or expired: adding collateral
        // can only improve the position, and blocking it would leave full repayment as the
        // only rescue. But the auction prices the whole position, so its prices must scale
        // with the enlarged position. Without this, a live sale (or a restart anchored to
        // the expired auction's floor) would sell every NFT at a price set for the smaller
        // position that started the auction. Scaling keeps the per-NFT price the market
        // already saw, so the restart walk-down is preserved and topping up cannot be used
        // to reset the auction to the full reference value.
        Auction storage auction = _auctions[from];
        if (auction.startTime != 0) {
            uint256 count = _tokenIds[from].length;
            if (count == 0) {
                // No position backs this record, so it cannot price anything; drop it
                // rather than letting a stale anchor attach to a fresh deposit.
                delete _auctions[from];
                emit AuctionCancelled(from);
            } else {
                auction.startPrice = auction.startPrice.mulDiv(count + 1, count, Math.Rounding.Ceil);
                auction.floorPrice = auction.floorPrice.mulDiv(count + 1, count, Math.Rounding.Ceil);
            }
        }

        _indexPlusOne[tokenId] = _tokenIds[from].length + 1;
        _tokenIds[from].push(tokenId);
        registeredOwner[tokenId] = from;
        totalNfts += 1;
        emit NftDeposited(from, tokenId);
        return this.onERC721Received.selector;
    }

    function _validateNft(uint256 tokenId) internal view {
        if (kind == Kind.Wired) {
            if (!IWiredCollection(address(collection)).permanent(tokenId)) revert InvalidNft();
        } else if (kind == Kind.Quotron) {
            if (!IQuotronNftToken(address(token)).isHardwired(tokenId)) revert InvalidNft();
        }
        // SIPHON: every creature in the collection converts at the same 0.95 rate, so
        // membership in the collection (checked by the caller) is the whole validation.
    }

    // =====================================================================
    // Borrow / withdraw
    // =====================================================================

    function borrow(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (borrowPaused) revert BorrowPaused();
        if (_auctionActive(msg.sender)) revert AuctionActive();
        uint256 count = _tokenIds[msg.sender].length;
        if (count == 0) revert NoCollateral();

        (uint256 px, bool safe) = _freshPrice();
        if (!safe) revert OracleUnsafe();
        uint256 value = _value(count, px);

        pool.accrue();
        uint256 newDebt = pool.debtOf(msg.sender) + amount;
        if (newDebt < MIN_DEBT) revert DebtTooSmall();
        if (newDebt * BPS > value * maxLtvBps) revert ExceedsMaxLtv();
        if (newDebt > walletDebtCap) revert ExceedsWalletCap();
        if (pool.totalDebt() + amount > globalDebtCap) revert ExceedsGlobalCap();

        emit Borrowed(msg.sender, amount);
        pool.borrowFor(msg.sender, amount, payable(msg.sender));

        // The pool rounds scaled debt up, so the booked debt can exceed `debt + amount` by a
        // wei or so. Re-check the booked debt exactly; a breach reverts the whole borrow.
        uint256 bookedDebt = pool.debtOf(msg.sender);
        if (bookedDebt * BPS > value * maxLtvBps) revert ExceedsMaxLtv();
        if (bookedDebt > walletDebtCap) revert ExceedsWalletCap();
        if (pool.totalDebt() > globalDebtCap) revert ExceedsGlobalCap();
    }

    /// @notice Withdraw one specific NFT, returned as the exact tokenId deposited. Allowed
    /// whenever the remaining position is healthy at max LTV, and always when there is no
    /// debt (no oracle read, so an oracle outage cannot trap a debt-free NFT). Never paused.
    /// @dev Pending WIRED rewards follow the NFT, so they return with it untouched.
    function withdrawNft(uint256 tokenId, address to) external nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (registeredOwner[tokenId] != msg.sender) revert NotPositionOwner();

        pool.accrue();
        uint256 debt = pool.debtOf(msg.sender);
        if (debt > 0) {
            if (_auctionActive(msg.sender)) revert AuctionActive();
            (uint256 px, bool safe) = _freshPrice();
            if (!safe) revert OracleUnsafe();
            uint256 remaining = _tokenIds[msg.sender].length - 1;
            if (debt * BPS > _value(remaining, px) * maxLtvBps) revert ExceedsMaxLtv();
        } else if (_auctions[msg.sender].startTime != 0) {
            // Debt is gone (repaid directly in the pool), so a stale auction record must not
            // lock the NFTs. Clear it instead of making the borrower cancel first.
            delete _auctions[msg.sender];
            emit AuctionCancelled(msg.sender);
        }

        _removeToken(msg.sender, tokenId);
        emit NftWithdrawn(msg.sender, to, tokenId);
        collection.safeTransferFrom(address(this), to, tokenId);
    }

    // =====================================================================
    // Liquidation by conversion (WIRED / SIPHON)
    // =====================================================================

    /// @notice Liquidate a whole position by converting its NFTs to the fungible token and
    /// selling it. Permissionless; the caller earns the (subordinated) liquidation reward.
    /// @param minProceeds Minimum total proceeds (rewards plus sale) the caller accepts, on
    /// top of the vault's own sale floor of `minSaleBps` of the position's reference value.
    /// @dev Uses the oracle's liquidation price (the TWAP), so a spot pushed in the same
    /// transaction neither liquidates a healthy position nor protects an unsafe one. The sale
    /// floor stops a caller dumping the pool around the sale and pocketing the difference.
    /// Conversion destroys any rarity premium: a WIRED NFT redeems for exactly 1 WIRED and a
    /// SIPHON creature surfaces for exactly 0.95 SIPHON, whatever the NFT might have sold for.
    function liquidate(address borrower, uint256 minProceeds) external nonReentrant returns (uint256 proceeds) {
        if (kind == Kind.Quotron) revert AuctionKindOnly();
        uint256 count = _tokenIds[borrower].length;
        if (count == 0) revert NoCollateral();

        uint256 px = _freshLiquidationPrice();
        uint256 value = _value(count, px);
        pool.accrue();
        uint256 debt = pool.debtOf(borrower);
        if (debt == 0 || debt * BPS <= value * liquidationLtvBps) revert NotLiquidatable();

        proceeds = NftLiquidationLib.convertAndSell(
            NftLiquidationLib.Ctx(
                uint8(kind),
                address(collection),
                address(token),
                address(WETH),
                rewards,
                address(liquidator),
                minSaleBps
            ),
            _clearPosition(borrower),
            value,
            minProceeds
        );

        (uint256 repaid, uint256 reward, uint256 badDebt) = _settle(borrower, proceeds, debt, msg.sender);
        emit Liquidated(borrower, msg.sender, count, proceeds, repaid, reward, badDebt);
    }

    // =====================================================================
    // Liquidation by Dutch auction (QUOTRON)
    // =====================================================================

    /// @notice Start (or, after expiry, restart) a Dutch auction of a liquidatable QUOTRON
    /// position. Price starts at the position's reference value and decays linearly over
    /// `AUCTION_DURATION` to `AUCTION_FLOOR_BPS` of the start. A restart starts at the
    /// previous floor (capped at the current reference value) and decays to 40% of that, so
    /// repeated restarts walk the price down until the thin NFT market clears it. The
    /// previous floor is per position as priced when the auction ran: any top-up since then
    /// scaled it in the deposit hook, so a restart never anchors an enlarged position to a
    /// floor set for fewer NFTs.
    /// @dev The starter earns the liquidation reward if the position sells, which is what
    /// makes starting an auction worth the gas. While an auction is live the position is
    /// locked against new borrows and withdrawals, but the borrower may still top up
    /// collateral (the deposit hook scales the auction prices to the enlarged position, and
    /// a top-up that restores health stops any sale from settling). Repaying in full always
    /// works and cancels the auction (see `repayAndCancelAuction` / `cancelAuction`).
    function startAuction(address borrower) external nonReentrant {
        if (kind != Kind.Quotron) revert AuctionKindOnly();
        uint256 count = _tokenIds[borrower].length;
        if (count == 0) revert NoCollateral();

        uint256 px = _freshLiquidationPrice();
        uint256 value = _value(count, px);
        pool.accrue();
        uint256 debt = pool.debtOf(borrower);
        if (debt == 0 || debt * BPS <= value * liquidationLtvBps) revert NotLiquidatable();

        Auction storage auction = _auctions[borrower];
        bool restarted = auction.startTime != 0;
        uint256 startPrice;
        if (restarted) {
            if (block.timestamp <= uint256(auction.startTime) + AUCTION_DURATION) revert AuctionActive();
            startPrice = Math.min(auction.floorPrice, value);
        } else {
            startPrice = value;
        }
        uint256 floorPrice = startPrice * AUCTION_FLOOR_BPS / BPS;

        auction.starter = msg.sender;
        auction.startTime = uint64(block.timestamp);
        auction.startPrice = startPrice;
        auction.floorPrice = floorPrice;
        emit AuctionStarted(borrower, msg.sender, startPrice, floorPrice, restarted);
    }

    /// @notice Current Dutch auction price for a borrower, or 0 when no auction is live.
    function auctionPrice(address borrower) public view returns (uint256) {
        Auction storage auction = _auctions[borrower];
        if (auction.startTime == 0) return 0;
        uint256 elapsed = block.timestamp - auction.startTime;
        if (elapsed >= AUCTION_DURATION) return auction.floorPrice;
        uint256 decay = (auction.startPrice - auction.floorPrice) * elapsed / AUCTION_DURATION;
        return auction.startPrice - decay;
    }

    /// @notice Buy a whole auctioned position at the current price. The exact tokenIds are
    /// pushed to the buyer atomically; proceeds split exactly as in a conversion liquidation,
    /// with the reward going to whoever started the auction. Excess ETH is refunded.
    /// @dev The position must still be liquidatable at the liquidation price when the sale
    /// settles: a borrower who repaid or topped up back to health (or a price recovery) cannot
    /// have the NFTs sold from under them by a stale auction.
    function buyAuction(address borrower) external payable nonReentrant returns (uint256 price) {
        if (kind != Kind.Quotron) revert AuctionKindOnly();
        Auction storage auction = _auctions[borrower];
        if (auction.startTime == 0) revert NoAuction();
        if (block.timestamp > uint256(auction.startTime) + AUCTION_DURATION) revert AuctionExpired();
        price = auctionPrice(borrower);
        if (msg.value < price) revert PriceTooLow();
        address starter = auction.starter;

        uint256 count = _tokenIds[borrower].length;
        uint256 px = _freshLiquidationPrice();
        uint256 value = _value(count, px);
        pool.accrue();
        uint256 debt = pool.debtOf(borrower);
        if (debt == 0 || debt * BPS <= value * liquidationLtvBps) revert NotLiquidatable();

        uint256[] memory ids = _clearPosition(borrower);
        delete _auctions[borrower];

        for (uint256 i; i < ids.length; ++i) {
            collection.safeTransferFrom(address(this), msg.sender, ids[i]);
        }

        WETH.deposit{value: price}();
        (uint256 repaid, uint256 reward, uint256 badDebt) = _settle(borrower, price, debt, starter);
        emit AuctionSold(borrower, msg.sender, starter, count, price, repaid, reward, badDebt);
        uint256 refund = msg.value - price;
        if (refund > 0) _payEthOrWeth(msg.sender, refund);
    }

    /// @notice Cancel an auction whose position is no longer liquidatable (debt repaid in the
    /// pool, or health restored). Permissionless.
    function cancelAuction(address borrower) external nonReentrant {
        Auction storage auction = _auctions[borrower];
        if (auction.startTime == 0) revert NoAuction();
        pool.accrue();
        uint256 debt = pool.debtOf(borrower);
        if (debt > 0) {
            uint256 px = _freshLiquidationPrice();
            uint256 value = _value(_tokenIds[borrower].length, px);
            if (debt * BPS > value * liquidationLtvBps) revert AuctionNotCancellable();
        }
        delete _auctions[borrower];
        emit AuctionCancelled(borrower);
    }

    /// @notice Repay a borrower's debt (anyone may pay) and cancel their auction once the debt
    /// is fully repaid. Excess ETH is refunded. Repaying directly in the pool also works;
    /// the auction then simply cannot settle and can be cancelled with `cancelAuction`.
    function repayAndCancelAuction(address borrower) external payable nonReentrant returns (uint256 repaid) {
        if (msg.value == 0) revert ZeroAmount();
        repaid = pool.repayFor{value: msg.value}(borrower);
        if (pool.debtOf(borrower) == 0 && _auctions[borrower].startTime != 0) {
            delete _auctions[borrower];
            emit AuctionCancelled(borrower);
        }
        // The pool refunds any excess to this vault; forward it to the payer.
        uint256 refund = msg.value - repaid;
        if (refund > 0) _payEthOrWeth(msg.sender, refund);
    }

    function _auctionActive(address borrower) internal view returns (bool) {
        Auction storage auction = _auctions[borrower];
        return auction.startTime != 0 && block.timestamp <= uint256(auction.startTime) + AUCTION_DURATION;
    }

    // =====================================================================
    // Proceeds split (shared by conversion liquidation and auction)
    // =====================================================================

    /// @dev Split and settle proceeds via the liquidation library (see NftLiquidationLib).
    function _settle(address borrower, uint256 proceeds, uint256 debt, address rewardRecipient)
        internal
        returns (uint256 repaid, uint256 reward, uint256 badDebt)
    {
        return NftLiquidationLib.settle(
            address(pool), address(WETH), borrower, proceeds, debt, rewardRecipient, liquidationRewardBps
        );
    }

    function _payEthOrWeth(address to, uint256 amount) internal {
        NftLiquidationLib.payEthOrWeth(address(WETH), to, amount);
    }

    // =====================================================================
    // Position bookkeeping
    // =====================================================================

    function _removeToken(address borrower, uint256 tokenId) internal {
        uint256[] storage ids = _tokenIds[borrower];
        uint256 index = _indexPlusOne[tokenId] - 1;
        uint256 lastId = ids[ids.length - 1];
        if (lastId != tokenId) {
            ids[index] = lastId;
            _indexPlusOne[lastId] = index + 1;
        }
        ids.pop();
        delete _indexPlusOne[tokenId];
        delete registeredOwner[tokenId];
        totalNfts -= 1;
    }

    /// @dev Detach a whole position before converting or selling it, so no callback during
    /// conversion, sale or transfer can observe or re-use a half-liquidated position.
    function _clearPosition(address borrower) internal returns (uint256[] memory ids) {
        ids = _tokenIds[borrower];
        for (uint256 i; i < ids.length; ++i) {
            delete _indexPlusOne[ids[i]];
            delete registeredOwner[ids[i]];
        }
        totalNfts -= ids.length;
        delete _tokenIds[borrower];
    }

    // =====================================================================
    // Views
    // =====================================================================

    function tokenIdsOf(address borrower) external view returns (uint256[] memory) {
        return _tokenIds[borrower];
    }

    function positionCount(address borrower) external view returns (uint256) {
        return _tokenIds[borrower].length;
    }

    function auctionOf(address borrower) external view returns (Auction memory) {
        return _auctions[borrower];
    }

    /// @notice Reference value of one NFT at a given fungible price (wei per 1e18 token).
    function referenceValuePerNft(uint256 fungiblePrice) public view returns (uint256) {
        return fungiblePrice * referenceBps / BPS;
    }

    /// @notice Reference value of a borrower's position at the oracle's lending price.
    function collateralValue(address borrower) public view returns (uint256) {
        (uint256 px,) = oracle.price();
        return _value(_tokenIds[borrower].length, px);
    }

    function ltvOf(address borrower) public view returns (uint256) {
        uint256 debt = pool.debtOf(borrower);
        if (debt == 0) return 0;
        uint256 value = collateralValue(borrower);
        if (value == 0) return type(uint256).max;
        return debt.mulDiv(BPS, value, Math.Rounding.Ceil);
    }

    /// @notice Most the borrower can still borrow now. Zero when borrowing is not possible
    /// (paused, auction live, oracle unsafe, caps reached, or below the minimum debt).
    function maxBorrow(address borrower) external view returns (uint256) {
        if (borrowPaused || _auctionActive(borrower)) return 0;
        (uint256 px, bool safe) = oracle.price();
        if (!safe || px == 0) return 0;

        uint256 debt = pool.debtOf(borrower);
        uint256 limit = _value(_tokenIds[borrower].length, px) * maxLtvBps / BPS;
        if (walletDebtCap < limit) limit = walletDebtCap;
        if (limit <= debt) return 0;
        uint256 room = limit - debt;

        uint256 total = pool.totalDebt();
        uint256 globalRoom = globalDebtCap > total ? globalDebtCap - total : 0;
        if (globalRoom < room) room = globalRoom;

        uint256 cash_ = pool.cash();
        if (cash_ < room) room = cash_;

        // Scaled-debt rounding books a wei or so more than requested once the borrow index is
        // above 1, so quoting the exact room would quote an amount that then reverts.
        uint256 index = pool.borrowIndex();
        if (index > WAD) {
            uint256 buffer = index / WAD + 2;
            if (room <= buffer) return 0;
            room -= buffer;
        }
        return debt + room < MIN_DEBT ? 0 : room;
    }

    function isLiquidatable(address borrower) external view returns (bool) {
        uint256 count = _tokenIds[borrower].length;
        if (count == 0) return false;
        uint256 debt = pool.debtOf(borrower);
        if (debt == 0) return false;
        (uint256 px, bool ready) = oracle.liquidationPrice();
        return ready && px > 0 && debt * BPS > _value(count, px) * liquidationLtvBps;
    }

    /// @notice The fungible token this vault's market is priced in.
    function collateralToken() public view returns (address) {
        return address(token);
    }

    // =====================================================================
    // Rescue (owner only)
    // =====================================================================

    /// @notice Rescue an NFT that sits in the vault without being registered collateral: it
    /// arrived by a plain `transferFrom` (no hook), a mint, or a mistaken transfer. Registered
    /// collateral can never be rescued. The owner is expected to return it to its sender,
    /// which is visible in the collection's transfer history; the event records the rescue.
    function rescueUnregistered(uint256 tokenId, address to) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (registeredOwner[tokenId] != address(0)) revert AlreadyRegistered();
        if (collection.ownerOf(tokenId) != address(this)) revert NotRegistered();
        emit UnregisteredRescued(tokenId, to);
        collection.safeTransferFrom(address(this), to, tokenId);
    }

    /// @notice Rescue ERC20s stuck in the vault (donations, or a rewards payout in an
    /// unexpected token). The vault holds no ERC20 balance between transactions in normal
    /// operation: proceeds are split and paid out inside the liquidation that created them.
    function rescueErc20(address token_, address to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        emit Erc20Rescued(token_, to, amount);
        IERC20(token_).safeTransfer(to, amount);
    }

    // =====================================================================
    // Admin
    // =====================================================================

    function setLtvParams(uint256 maxLtv, uint256 liquidationLtv) external onlyOwner {
        _setLtvParams(maxLtv, liquidationLtv);
    }

    function _setLtvParams(uint256 maxLtv, uint256 liquidationLtv) internal {
        if (
            maxLtv == 0 || maxLtv > MAX_MAX_LTV_BPS || maxLtv >= liquidationLtv
                || liquidationLtv > MAX_LIQUIDATION_LTV_BPS
        ) revert InvalidParameter();
        maxLtvBps = maxLtv;
        liquidationLtvBps = liquidationLtv;
        emit LtvParamsSet(maxLtv, liquidationLtv);
    }

    function setLiquidationReward(uint256 bps) external onlyOwner {
        _setLiquidationReward(bps);
    }

    function _setLiquidationReward(uint256 bps) internal {
        if (bps > MAX_LIQUIDATION_REWARD_BPS) revert InvalidParameter();
        liquidationRewardBps = bps;
        emit LiquidationRewardSet(bps);
    }

    /// @notice Zero turns the sale floor off, in case a collapsed market makes it block
    /// liquidations. QUOTRON has no sale floor (the auction is the price discovery), so the
    /// parameter is stored but unused there.
    function setMinSaleBps(uint256 bps) external onlyOwner {
        _setMinSaleBps(bps);
    }

    function _setMinSaleBps(uint256 bps) internal {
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

    function setMaxNftsPerWallet(uint256 cap) external onlyOwner {
        _setMaxNftsPerWallet(cap);
    }

    function _setMaxNftsPerWallet(uint256 cap) internal {
        if (cap == 0 || cap > MAX_NFTS_PER_WALLET) revert InvalidParameter();
        maxNftsPerWallet = cap;
        emit MaxNftsPerWalletSet(cap);
    }

    /// @notice Retune the QUOTRON reference haircut within hard bounds. WIRED and SIPHON are
    /// fixed by their conversion rates (1.0 and 0.95) and cannot be retuned: pretending a
    /// creature is worth more than `surface` pays would lend against value that cannot be
    /// realised in a liquidation.
    function setReferenceBps(uint256 bps) external onlyOwner {
        _setReferenceBps(bps);
    }

    function _setReferenceBps(uint256 bps) internal {
        if (kind == Kind.Wired) {
            if (bps != BPS) revert InvalidParameter();
        } else if (kind == Kind.Siphon) {
            if (bps != 9_500) revert InvalidParameter();
        } else if (bps < MIN_REFERENCE_BPS || bps > MAX_REFERENCE_BPS) {
            revert InvalidParameter();
        }
        referenceBps = bps;
        emit ReferenceBpsSet(bps);
    }

    /// @notice Set or clear the pause guardian. Owner only, so once ownership moves to the
    /// timelock, changing the guardian is itself a delayed operation.
    function setGuardian(address guardian_) external onlyOwner {
        guardian = guardian_;
        emit GuardianSet(guardian_);
    }

    modifier onlyOwnerOrGuardian() {
        if (msg.sender != owner() && msg.sender != guardian) revert NotGuardianOrOwner();
        _;
    }

    function setDepositPaused(bool paused) external onlyOwnerOrGuardian {
        depositPaused = paused;
        emit DepositPausedSet(paused);
    }

    function setBorrowPaused(bool paused) external onlyOwnerOrGuardian {
        borrowPaused = paused;
        emit BorrowPausedSet(paused);
    }

    function setOracle(address oracle_) external onlyOwner {
        if (oracle_ == address(0)) revert ZeroAddress();
        _requireSameToken(oracle_);
        oracle = IInkVaultOracle(oracle_);
        emit OracleSet(oracle_);
    }

    function setLiquidator(address liquidator_) external onlyOwner {
        if (kind == Kind.Quotron) revert AuctionKindOnly();
        if (liquidator_ == address(0)) revert ZeroAddress();
        _requireSameToken(liquidator_);
        liquidator = IInkVaultLiquidator(liquidator_);
        emit LiquidatorSet(liquidator_);
    }

    /// @dev An implementation for another collection or kind would strand the NFTs, so an
    /// upgrade must report the same kind, collection and token. The immutables live in the
    /// implementation's code, which is exactly what this reads.
    function _authorizeUpgrade(address implementation) internal view override onlyOwner {
        InkNftVault next = InkNftVault(payable(implementation));
        if (next.kind() != kind || address(next.collection()) != address(collection)) revert WrongToken();
        if (address(next.token()) != address(token) || next.rewards() != rewards) revert WrongToken();
    }

    function _requireSameToken(address part) internal view {
        if (IMarketPart(part).collateralToken() != address(token)) revert WrongToken();
    }

    // =====================================================================
    // Internal
    // =====================================================================

    function _freshPrice() internal returns (uint256 px, bool safe) {
        IInkVaultOracle o = oracle;
        try o.poke() {} catch {}
        (px, safe) = o.price();
        if (px == 0) revert OracleZeroPrice();
    }

    function _freshLiquidationPrice() internal returns (uint256 px) {
        IInkVaultOracle o = oracle;
        try o.poke() {} catch {}
        bool ready;
        (px, ready) = o.liquidationPrice();
        if (!ready) revert OracleUnsafe();
        if (px == 0) revert OracleZeroPrice();
    }

    /// @dev Reference value of `count` NFTs at a fungible price.
    function _value(uint256 count, uint256 fungiblePrice) internal view returns (uint256) {
        return count * referenceValuePerNft(fungiblePrice);
    }

    /// @notice ERC165: this contract receives ERC721 pushes.
    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == 0x01ffc9a7 || interfaceId == 0x150b7a02;
    }
}
