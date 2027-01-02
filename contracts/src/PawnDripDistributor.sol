// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";

import {IPawnDripDistributor} from "./interfaces/IPawnDripDistributor.sol";

/// @title PawnDripDistributor
/// @notice PAWN incentives for lenders and borrowers, paid as a drip with vesting instead of
/// only ETH fee share. The treasury funds a PAWN budget here (buying PAWN first is a treasury
/// operation, not something this contract does), then the owner publishes one epoch at a time:
/// a Merkle root over allocations computed off-chain from on-chain use during the epoch —
/// ETH supplied plus ETH borrowed, time-weighted across the pools, with a multiplier for
/// mature PAWN stake. docs/PAWN_DRIP.md defines the formula, the epoch data that must be
/// published with each root so anyone can recompute it, and the risks.
///
/// Why epochs and a Merkle root instead of accruing on-chain: the lending pools do not notify
/// anyone when a position changes, and they keep no list of users, so a contract cannot know
/// every lender's and borrower's time-weighted use. A self-service checkpoint would be
/// exploitable (withdraw without checkpointing and keep earning at the old weight), and adding
/// hooks to the live pools would mean upgrading live accounting for an incentives programme.
/// The epoch computation is therefore off-chain, but its inputs and outputs are public and
/// recomputable, and the damage a wrong or dishonest root can do is bounded on-chain: an epoch
/// can only allocate PAWN that is already funded here, never more than `maxEpochBudget`, and
/// `snapshotBlock` must strictly increase so a period cannot be paid twice.
///
/// Claims vest linearly and are never paused. Anyone can claim for an account; the PAWN always
/// goes to that account. The owner (the partners' Safe) cannot take allocated PAWN back: only
/// unallocated budget, mistaken surplus, and what is still unclaimed after a claim deadline
/// that sits at least 180 days past the end of vesting. This contract is not upgradeable.
contract PawnDripDistributor is IPawnDripDistributor, Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ---- Hard bounds ----

    /// @notice Absolute ceiling on one epoch's budget, whatever the owner sets: 50M PAWN, 5% of
    /// the fixed 1B supply. A monthly epoch should sit far below this; the ceiling only bounds
    /// what one mistaken or dishonest root can allocate.
    uint256 public constant MAX_EPOCH_BUDGET_CAP = 50_000_000 ether;
    /// @notice Vesting cannot be shorter than a week, so an epoch is never a near-instant payout.
    uint64 public constant MIN_VESTING_DURATION = 7 days;
    /// @notice Vesting cannot run longer than two years.
    uint64 public constant MAX_VESTING_DURATION = 730 days;
    /// @notice Vesting must start within 30 days of publishing, so an epoch cannot be parked.
    uint64 public constant MAX_VESTING_START_DELAY = 30 days;
    /// @notice Claims stay open at least this long after vesting ends before anything can be
    /// reclaimed. Exits are never squeezed.
    uint64 public constant MIN_CLAIM_GRACE = 180 days;
    /// @notice Claims cannot stay open forever either: at most five years past the end of vesting,
    /// so unclaimed PAWN is not locked for good.
    uint64 public constant MAX_CLAIM_GRACE = 1825 days;

    /// @notice The PAWN token. Immutable: a different token means a new distributor.
    IERC20 public immutable pawnToken;

    // ---- Storage ----

    Epoch[] private _epochs;
    mapping(uint256 => mapping(address => uint256)) private _claimedOf;

    uint256 public override maxEpochBudget;
    uint256 public override unallocatedBudget;
    uint256 public override totalFunded;
    uint256 public override totalAllocated;
    uint256 public override totalClaimed;
    uint256 private _totalReclaimed;
    uint256 private _lastSnapshotBlock;

    // ---- Errors ----

    error ZeroAmount();
    error ZeroAddress();
    error ZeroRoot();
    error EpochBudgetTooLarge(uint256 totalAmount, uint256 maxEpochBudget);
    error InsufficientBudget(uint256 totalAmount, uint256 unallocatedBudget);
    error SnapshotNotIncreasing(uint256 snapshotBlock, uint256 lastSnapshotBlock);
    error SnapshotInFuture(uint256 snapshotBlock, uint256 currentBlock);
    error InvalidVestingStart(uint64 vestingStart);
    error InvalidVestingDuration(uint64 vestingDuration);
    error InvalidClaimDeadline(uint64 claimDeadline);
    error UnknownEpoch(uint256 epochId);
    error InvalidProof();
    error NothingToClaim();
    error ClaimWindowClosed(uint256 epochId, uint64 claimDeadline);
    error ClaimWindowOpen(uint256 epochId, uint64 claimDeadline);
    error AlreadyReclaimed(uint256 epochId);
    error InsufficientUnallocated(uint256 amount, uint256 unallocatedBudget);
    error InsufficientSurplus(uint256 amount, uint256 surplus);
    error CannotRescuePawn();
    error UnexpectedEth();

    constructor(address pawn_, address initialOwner, uint256 maxEpochBudget_) Ownable(initialOwner) {
        if (pawn_ == address(0) || initialOwner == address(0)) revert ZeroAddress();
        pawnToken = IERC20(pawn_);
        _setMaxEpochBudget(maxEpochBudget_);
    }

    /// @dev This contract only ever holds PAWN. ETH sent here would be stuck, so refuse it.
    receive() external payable {
        revert UnexpectedEth();
    }

    // ---- Funding and publishing ----

    function fund(uint256 amount) external override nonReentrant {
        if (amount == 0) revert ZeroAmount();
        unallocatedBudget += amount;
        totalFunded += amount;
        pawnToken.safeTransferFrom(msg.sender, address(this), amount);
        emit Funded(msg.sender, amount, unallocatedBudget);
    }

    function publishEpoch(
        bytes32 root,
        uint256 totalAmount,
        uint256 snapshotBlock,
        uint64 vestingStart,
        uint64 vestingDuration,
        uint64 claimDeadline
    ) external override onlyOwner returns (uint256 epochId) {
        if (root == bytes32(0)) revert ZeroRoot();
        if (totalAmount == 0) revert ZeroAmount();
        if (totalAmount > maxEpochBudget) revert EpochBudgetTooLarge(totalAmount, maxEpochBudget);
        if (totalAmount > unallocatedBudget) revert InsufficientBudget(totalAmount, unallocatedBudget);
        if (snapshotBlock > block.number) revert SnapshotInFuture(snapshotBlock, block.number);
        if (snapshotBlock <= _lastSnapshotBlock) {
            revert SnapshotNotIncreasing(snapshotBlock, _lastSnapshotBlock);
        }
        if (vestingStart < block.timestamp || vestingStart > block.timestamp + MAX_VESTING_START_DELAY) {
            revert InvalidVestingStart(vestingStart);
        }
        if (vestingDuration < MIN_VESTING_DURATION || vestingDuration > MAX_VESTING_DURATION) {
            revert InvalidVestingDuration(vestingDuration);
        }
        uint256 vestingEnd = uint256(vestingStart) + vestingDuration;
        if (claimDeadline < vestingEnd + MIN_CLAIM_GRACE || claimDeadline > vestingEnd + MAX_CLAIM_GRACE) {
            revert InvalidClaimDeadline(claimDeadline);
        }

        epochId = _epochs.length;
        _epochs.push(
            Epoch({
                root: root,
                totalAmount: totalAmount,
                claimedAmount: 0,
                snapshotBlock: snapshotBlock,
                vestingStart: vestingStart,
                vestingDuration: vestingDuration,
                claimDeadline: claimDeadline,
                reclaimed: false
            })
        );
        _lastSnapshotBlock = snapshotBlock;
        unallocatedBudget -= totalAmount;
        totalAllocated += totalAmount;
        emit EpochPublished(epochId, root, totalAmount, snapshotBlock, vestingStart, vestingDuration, claimDeadline);
    }

    // ---- Claims ----

    function claim(uint256 epochId, address account, uint256 amount, bytes32[] calldata proof)
        external
        override
        nonReentrant
        returns (uint256 amountPaid)
    {
        Epoch storage epoch_ = _epoch(epochId);
        if (account == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (block.timestamp > epoch_.claimDeadline) revert ClaimWindowClosed(epochId, epoch_.claimDeadline);
        if (!MerkleProof.verify(proof, epoch_.root, leafFor(epochId, account, amount))) {
            revert InvalidProof();
        }

        uint256 alreadyClaimed = _claimedOf[epochId][account];
        uint256 vested = _vested(epoch_, amount);
        if (vested <= alreadyClaimed) revert NothingToClaim();
        amountPaid = vested - alreadyClaimed;

        // The leaves of an honest epoch sum to totalAmount, so this never binds. It is the
        // backstop that keeps even a dishonest root inside the epoch budget it allocated.
        if (epoch_.claimedAmount + amountPaid > epoch_.totalAmount) {
            amountPaid = epoch_.totalAmount - epoch_.claimedAmount;
            if (amountPaid == 0) revert NothingToClaim();
        }

        _claimedOf[epochId][account] = alreadyClaimed + amountPaid;
        epoch_.claimedAmount += amountPaid;
        totalClaimed += amountPaid;
        pawnToken.safeTransfer(account, amountPaid);
        emit Claimed(epochId, account, amountPaid, alreadyClaimed + amountPaid);
    }

    // ---- Owner: budget management, never allocated PAWN ----

    function setMaxEpochBudget(uint256 maxEpochBudget_) external override onlyOwner {
        _setMaxEpochBudget(maxEpochBudget_);
    }

    function withdrawUnallocated(address to, uint256 amount) external override onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (amount > unallocatedBudget) revert InsufficientUnallocated(amount, unallocatedBudget);
        unallocatedBudget -= amount;
        pawnToken.safeTransfer(to, amount);
        emit UnallocatedWithdrawn(to, amount);
    }

    function reclaimExpired(uint256 epochId, address to)
        external
        override
        onlyOwner
        nonReentrant
        returns (uint256 amount)
    {
        Epoch storage epoch_ = _epoch(epochId);
        if (to == address(0)) revert ZeroAddress();
        if (epoch_.reclaimed) revert AlreadyReclaimed(epochId);
        if (block.timestamp <= epoch_.claimDeadline) revert ClaimWindowOpen(epochId, epoch_.claimDeadline);
        amount = epoch_.totalAmount - epoch_.claimedAmount;
        epoch_.reclaimed = true;
        _totalReclaimed += amount;
        if (amount > 0) pawnToken.safeTransfer(to, amount);
        emit ExpiredReclaimed(epochId, to, amount);
    }

    function withdrawSurplus(address to, uint256 amount) external override onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        uint256 surplus = _surplus();
        if (amount > surplus) revert InsufficientSurplus(amount, surplus);
        pawnToken.safeTransfer(to, amount);
        emit SurplusWithdrawn(to, amount);
    }

    function rescueToken(address token, address to, uint256 amount) external override onlyOwner nonReentrant {
        if (token == address(pawnToken)) revert CannotRescuePawn();
        if (token == address(0) || to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        IERC20(token).safeTransfer(to, amount);
        emit TokenRescued(token, to, amount);
    }

    // ---- Views ----

    function pawn() external view override returns (address) {
        return address(pawnToken);
    }

    function allocatedOutstanding() public view override returns (uint256) {
        return totalAllocated - totalClaimed - _totalReclaimed;
    }

    function epochCount() external view override returns (uint256) {
        return _epochs.length;
    }

    function epoch(uint256 epochId) external view override returns (Epoch memory) {
        return _epoch(epochId);
    }

    function claimedOf(uint256 epochId, address account) external view override returns (uint256) {
        return _claimedOf[epochId][account];
    }

    function leafFor(uint256 epochId, address account, uint256 amount) public pure override returns (bytes32) {
        // Double hash, the OpenZeppelin standard-tree leaf: it keeps a leaf from ever being
        // reinterpreted as an internal node.
        return keccak256(bytes.concat(keccak256(abi.encode(epochId, account, amount))));
    }

    function vestedAmount(uint256 epochId, uint256 amount) external view override returns (uint256) {
        return _vested(_epoch(epochId), amount);
    }

    function claimable(uint256 epochId, address account, uint256 amount, bytes32[] calldata proof)
        external
        view
        override
        returns (uint256)
    {
        if (epochId >= _epochs.length || account == address(0) || amount == 0) return 0;
        Epoch storage epoch_ = _epochs[epochId];
        if (block.timestamp > epoch_.claimDeadline) return 0;
        if (!MerkleProof.verify(proof, epoch_.root, leafFor(epochId, account, amount))) return 0;
        uint256 vested = _vested(epoch_, amount);
        uint256 alreadyClaimed = _claimedOf[epochId][account];
        if (vested <= alreadyClaimed) return 0;
        uint256 due = vested - alreadyClaimed;
        uint256 epochLeft = epoch_.totalAmount - epoch_.claimedAmount;
        return due > epochLeft ? epochLeft : due;
    }

    // ---- Internals ----

    function _setMaxEpochBudget(uint256 maxEpochBudget_) internal {
        if (maxEpochBudget_ == 0 || maxEpochBudget_ > MAX_EPOCH_BUDGET_CAP) {
            revert EpochBudgetTooLarge(maxEpochBudget_, MAX_EPOCH_BUDGET_CAP);
        }
        maxEpochBudget = maxEpochBudget_;
        emit MaxEpochBudgetSet(maxEpochBudget_);
    }

    function _epoch(uint256 epochId) internal view returns (Epoch storage epoch_) {
        if (epochId >= _epochs.length) revert UnknownEpoch(epochId);
        epoch_ = _epochs[epochId];
    }

    function _vested(Epoch storage epoch_, uint256 amount) internal view returns (uint256) {
        if (block.timestamp <= epoch_.vestingStart) return 0;
        uint256 elapsed = block.timestamp - epoch_.vestingStart;
        if (elapsed >= epoch_.vestingDuration) return amount;
        return (amount * elapsed) / epoch_.vestingDuration;
    }

    /// @dev PAWN held above unallocated budget plus allocated-but-unpaid PAWN. Only plain
    /// transfers that bypassed `fund` can create it.
    function _surplus() internal view returns (uint256) {
        uint256 liabilities = unallocatedBudget + allocatedOutstanding();
        uint256 balance = pawnToken.balanceOf(address(this));
        return balance > liabilities ? balance - liabilities : 0;
    }
}
