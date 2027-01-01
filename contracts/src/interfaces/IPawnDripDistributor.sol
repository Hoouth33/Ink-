// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title PAWN drip distributor
/// @notice Pays PAWN incentives to lenders and borrowers in published epochs. Each epoch is a
/// Merkle root over allocations computed off-chain from on-chain use (ETH supplied and ETH
/// borrowed over the epoch, with a multiplier for mature PAWN stake; see docs/PAWN_DRIP.md).
/// The treasury funds a PAWN budget into this contract first; publishing an epoch can only
/// allocate budget that is already here, and one epoch can never allocate more than
/// `maxEpochBudget`. Claims vest linearly and are never paused: anyone can claim for an account,
/// and the PAWN always goes to that account. The owner can only take back budget that was never
/// allocated, surplus sent here by mistake, and what is still unclaimed long after an epoch's
/// vesting has ended. All PAWN amounts are in wei (18 decimals).
interface IPawnDripDistributor {
    struct Epoch {
        /// @notice Merkle root over leaves `keccak256(abi.encode(epochId, account, amount))`,
        /// double-hashed the OpenZeppelin way (see `leafFor`).
        bytes32 root;
        /// @notice Total PAWN this epoch can pay out. Set it to the exact sum of the leaves.
        uint256 totalAmount;
        /// @notice PAWN already paid out of this epoch.
        uint256 claimedAmount;
        /// @notice Block the epoch's use was measured up to. Strictly increasing across epochs,
        /// so the same period cannot be published (and paid) twice by accident.
        uint256 snapshotBlock;
        /// @notice When linear vesting starts.
        uint64 vestingStart;
        /// @notice Length of the linear vesting, in seconds.
        uint64 vestingDuration;
        /// @notice Last moment a claim is accepted. Always at least 180 days after vesting ends.
        uint64 claimDeadline;
        /// @notice True once the owner reclaimed what was left after the claim deadline.
        bool reclaimed;
    }

    event Funded(address indexed funder, uint256 amount, uint256 unallocatedBudget);
    event EpochPublished(
        uint256 indexed epochId,
        bytes32 root,
        uint256 totalAmount,
        uint256 snapshotBlock,
        uint64 vestingStart,
        uint64 vestingDuration,
        uint64 claimDeadline
    );
    event Claimed(uint256 indexed epochId, address indexed account, uint256 amount, uint256 claimedTotal);
    event MaxEpochBudgetSet(uint256 maxEpochBudget);
    event UnallocatedWithdrawn(address indexed to, uint256 amount);
    event ExpiredReclaimed(uint256 indexed epochId, address indexed to, uint256 amount);
    event SurplusWithdrawn(address indexed to, uint256 amount);
    event TokenRescued(address indexed token, address indexed to, uint256 amount);

    /// @notice Add PAWN to the budget future epochs can allocate. Anyone can fund; in practice
    /// the treasury buys PAWN and funds the monthly budget here before an epoch is published.
    function fund(uint256 amount) external;

    /// @notice Publish one epoch against budget that is already funded. Owner only (the Safe).
    /// `totalAmount` must fit the unallocated budget and `maxEpochBudget`. Vesting runs linearly
    /// from `vestingStart` (now to 30 days ahead) over `vestingDuration` (7 to 730 days), and
    /// claims stay open until `claimDeadline`, at least 180 days after vesting ends.
    /// @return epochId the new epoch's id, counting from 0.
    function publishEpoch(
        bytes32 root,
        uint256 totalAmount,
        uint256 snapshotBlock,
        uint64 vestingStart,
        uint64 vestingDuration,
        uint64 claimDeadline
    ) external returns (uint256 epochId);

    /// @notice Claim the vested part of an allocation. Permissionless: anyone can call, the PAWN
    /// always goes to `account`. Claiming early pays only what has vested so far; the rest stays
    /// claimable as vesting runs, until the epoch's claim deadline.
    /// @return amountPaid PAWN paid by this call.
    function claim(uint256 epochId, address account, uint256 amount, bytes32[] calldata proof)
        external
        returns (uint256 amountPaid);

    /// @notice Set the most PAWN one epoch may allocate. Owner only, bounded by a hard ceiling
    /// in the contract, and it never changes epochs that are already published.
    function setMaxEpochBudget(uint256 maxEpochBudget) external;

    /// @notice Take back budget that no epoch has allocated. Owner only. Allocated PAWN, vested
    /// or not, can never leave through here.
    function withdrawUnallocated(address to, uint256 amount) external;

    /// @notice After an epoch's claim deadline, take back what nobody claimed. Owner only.
    function reclaimExpired(uint256 epochId, address to) external returns (uint256 amount);

    /// @notice Withdraw PAWN held above every accounted liability (sent here by mistake, for
    /// example by a plain transfer). Owner only, and it can never touch budget or allocations.
    function withdrawSurplus(address to, uint256 amount) external;

    /// @notice Rescue a token other than PAWN sent here by mistake. Owner only.
    function rescueToken(address token, address to, uint256 amount) external;

    function pawn() external view returns (address);
    /// @notice Most PAWN one epoch may allocate right now.
    function maxEpochBudget() external view returns (uint256);
    /// @notice Funded PAWN no epoch has allocated yet.
    function unallocatedBudget() external view returns (uint256);
    /// @notice PAWN allocated to epochs and not yet claimed or reclaimed.
    function allocatedOutstanding() external view returns (uint256);
    function totalFunded() external view returns (uint256);
    function totalAllocated() external view returns (uint256);
    function totalClaimed() external view returns (uint256);
    function epochCount() external view returns (uint256);
    function epoch(uint256 epochId) external view returns (Epoch memory);
    /// @notice PAWN already paid to one account from one epoch.
    function claimedOf(uint256 epochId, address account) external view returns (uint256);
    /// @notice The Merkle leaf for an allocation, exactly as `claim` verifies it.
    function leafFor(uint256 epochId, address account, uint256 amount) external pure returns (bytes32);
    /// @notice How much of `amount` has vested in an epoch by now, ignoring past claims.
    function vestedAmount(uint256 epochId, uint256 amount) external view returns (uint256);
    /// @notice What `claim` would pay right now; 0 for a wrong proof or after the deadline.
    function claimable(uint256 epochId, address account, uint256 amount, bytes32[] calldata proof)
        external
        view
        returns (uint256);
}
