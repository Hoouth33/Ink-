// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title PAWN staking vault
/// @notice Stake PAWN to earn a share of protocol fee revenue paid in ETH, and to qualify for an
/// interest discount on Inkpawn loans in both markets. The discount is paid as a rebate funded by
/// protocol fee revenue: borrowers pay the full pool rate, lenders keep their full share of the
/// interest, and the pool reserve (the first-loss buffer) is never spent on discounts.
/// All PAWN amounts are in wei (18 decimals). Discounts are in basis points of the interest owed.
interface IPawnStakingVault {
    struct Position {
        /// @notice PAWN currently staked and earning rewards (excludes the cooling amount).
        uint256 staked;
        /// @notice Part of `staked` that has passed the activation delay and counts toward the tier.
        uint256 mature;
        /// @notice Part of `staked` still inside the activation delay.
        uint256 maturing;
        /// @notice When the maturing part starts to count toward the tier (0 when nothing is maturing).
        uint256 maturesAt;
        /// @notice PAWN in the unstake cooldown. It earns nothing and gives no discount.
        uint256 cooling;
        /// @notice When the cooling amount can be withdrawn (0 when nothing is cooling).
        uint256 cooldownEnds;
        /// @notice ETH rewards earned and not yet claimed.
        uint256 pendingRewards;
        /// @notice ETH interest rebate credited and not yet claimed.
        uint256 claimableRebate;
    }

    event Staked(address indexed account, uint256 amount, uint256 staked);
    event UnstakeRequested(address indexed account, uint256 amount, uint256 cooldownEnds);
    event UnstakeCancelled(address indexed account, uint256 amount);
    event Withdrawn(address indexed account, uint256 amount);
    /// @notice `amount` of new ETH starts streaming until `periodFinish` at `rewardRate` wei per
    /// second (the rate also covers any unstreamed remainder rolled over from the previous period).
    event RewardsFunded(
        address indexed funder, uint256 amount, uint256 totalStaked, uint256 periodFinish, uint256 rewardRate
    );
    event RewardDurationSet(uint256 rewardDuration);
    /// @notice The stream was paused while nobody was staking, so the period end moved forward.
    event RewardPeriodExtended(uint256 periodFinish);
    event RewardsClaimed(address indexed account, uint256 amount);
    event RebateFunded(address indexed funder, uint256 amount, uint256 rebateReserve);
    event RebateCredited(address indexed account, bytes32 indexed period, uint256 amount);
    event RebateClaimed(address indexed account, uint256 amount);
    event RebateOperatorSet(address indexed operator);
    event MaxRebatePerCreditSet(uint256 amount);
    event TierSet(uint256 indexed index, uint256 threshold, uint256 discountBps);
    event StakingPausedSet(bool paused);
    event SurplusWithdrawn(address indexed to, uint256 amount);

    /// @notice Stake PAWN. The new amount counts toward the discount tier after the activation delay.
    function stake(uint256 amount) external;

    /// @notice Move staked PAWN into the cooldown. The discount and rewards stop for this amount at
    /// once; it can be withdrawn after the cooldown.
    function requestUnstake(uint256 amount) external;

    /// @notice Move the whole cooling amount back to staking. It must pass the activation delay again
    /// before it counts toward the tier.
    function cancelUnstake() external;

    /// @notice Withdraw the cooling amount after the cooldown has passed.
    function withdraw() external;

    /// @notice Claim earned ETH rewards.
    function claimRewards() external returns (uint256 amount);

    /// @notice Claim a credited ETH interest rebate.
    function claimRebate() external returns (uint256 amount);

    /// @notice Fund ETH rewards. The deposit streams linearly over `rewardDuration` and is shared
    /// pro rata by the PAWN staked over time, not by a snapshot at deposit time. Funding again
    /// mid-period rolls the unstreamed remainder into a fresh period. If nobody is staking the
    /// stream pauses (the period end shifts forward) instead of burning rewards into an empty
    /// vault. Owner only, so rewards are always protocol fee revenue deposited on purpose, never a
    /// promised rate.
    function fundRewards() external payable;

    /// @notice Settle the reward stream up to now. Permissionless and harmless: it only materialises
    /// accrual, including shifting the period end forward after idle time with no stakers.
    function syncRewardPeriod() external;

    /// @notice Fund the ETH rebate reserve. Owner only. Rebates are credited from this reserve and
    /// can never exceed it, so a rebate can never be paid from lender funds or the pool reserve.
    function fundRebates() external payable;

    /// @notice Credit an interest rebate for one accounting period. Owner or rebate operator only.
    /// `period` identifies the period (for example a hash of the market and the period end); each
    /// account can be credited at most once per period, which makes a repeated run harmless.
    function creditRebate(address account, bytes32 period, uint256 amount) external;

    function pawn() external view returns (address);
    function totalStaked() external view returns (uint256);
    function stakingPaused() external view returns (bool);
    function rebateReserve() external view returns (uint256);
    function rebateOperator() external view returns (address);
    /// @notice Largest single rebate credit. Bounds what a rebate operator key can pay out at once.
    function maxRebatePerCredit() external view returns (uint256);

    /// @notice One tier: stake at least `threshold` mature PAWN for `discountBps` off the interest.
    function tier(uint256 index) external view returns (uint256 threshold, uint256 discountBps);
    function tierCount() external view returns (uint256);

    function positionOf(address account) external view returns (Position memory);

    /// @notice Discount the account qualifies for right now, in basis points of the interest owed.
    /// Zero until the stake has passed the activation delay, and zero for any amount in cooldown.
    function discountBps(address account) external view returns (uint256);

    /// @notice Mature PAWN of the account right now, including a maturing part whose delay has passed.
    function matureStakeOf(address account) external view returns (uint256);

    /// @notice Length of one reward stream in seconds (7 days by default).
    function rewardDuration() external view returns (uint256);
    /// @notice Stored end of the current stream; shifts forward after idle time with no stakers.
    function periodFinish() external view returns (uint256);
    /// @notice When the reward index was last settled.
    function lastUpdateTime() external view returns (uint256);
    /// @notice Current stream rate in ETH wei per second (0 before any funding and after a period ends).
    function rewardRate() external view returns (uint256);
    /// @notice ETH still to stream in the current period, including a remainder paused while idle.
    function remainingRewards() external view returns (uint256);
    /// @notice Live period end: while nobody is staking, the full remaining stream is still ahead.
    function effectivePeriodFinish() external view returns (uint256);

    function pendingRewardsOf(address account) external view returns (uint256);
    function claimableRebateOf(address account) external view returns (uint256);
    function rebateCredited(address account, bytes32 period) external view returns (bool);
}
