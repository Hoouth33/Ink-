// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

import {IPawnStakingVault} from "./interfaces/IPawnStakingVault.sol";

/// @title PawnStakingVault
/// @notice Staking for PAWN, the Inkpawn token. Stakers share protocol fee revenue paid in ETH and
/// qualify for a discount on loan interest in both markets (WIRED and QUOTRON).
///
/// How the discount is paid, and why: the lending pools charge every borrower one global rate, so a
/// per-borrower rate would mean rewriting live pool accounting. Instead the borrower pays the full
/// rate and the discount is returned as an ETH rebate. Rebates are credited from a reserve that the
/// owner funds with protocol fee revenue (`fundRebates`), and a credit can never exceed that
/// reserve. Lender yield is therefore never reduced by a discount, and the pool reserve that
/// absorbs the first loss on a bad loan is never spent here. See docs/STAKING.md for how a rebate
/// amount is calculated for a period.
///
/// Timing: a stake counts toward the discount tier only after ACTIVATION_DELAY, so buying PAWN,
/// borrowing at a discount and selling in one go does not work. Requesting an unstake ends the
/// discount and the rewards for that amount at once, and the PAWN can be withdrawn after
/// UNSTAKE_COOLDOWN. Rewards are not paid on a snapshot: each `fundRewards` deposit streams
/// linearly over `rewardDuration` (7 days by default) and is shared pro rata by the PAWN staked
/// over time, Synthetix-style, so staking one block before a deposit and leaving right after earns
/// only a few seconds of the stream. Funding again mid-period rolls the unstreamed remainder into
/// a fresh period. If nobody is staking, the stream pauses instead of burning rewards into an
/// empty vault: the period end shifts forward by the idle time, so the full remainder is still
/// there for whoever stakes next. There is no promised rate, only fee revenue actually deposited.
///
/// This contract is not upgradeable. The owner (the partners' Safe) can pause new stakes, adjust
/// the tiers within the hard bounds below, set the rebate operator and fund rewards and rebates.
/// The owner cannot take staked PAWN, earned rewards or credited rebates: withdrawals and claims
/// are never paused, and only ETH above every accounted liability can be withdrawn as surplus.
contract PawnStakingVault is IPawnStakingVault, Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ---- Constants and hard bounds ----

    /// @notice Time a stake must sit before it counts toward the discount tier.
    uint256 public constant ACTIVATION_DELAY = 12 hours;
    /// @notice Time between requesting an unstake and withdrawing the PAWN.
    uint256 public constant UNSTAKE_COOLDOWN = 3 days;
    /// @notice Absolute ceiling on any tier discount, whatever the owner sets: 20% of the interest.
    uint256 public constant MAX_DISCOUNT_BPS = 2_000;
    /// @notice Absolute ceiling on one rebate credit, whatever the owner sets.
    uint256 public constant MAX_REBATE_PER_CREDIT_CAP = 1 ether;
    uint256 public constant TIER_COUNT = 4;
    /// @notice Default length of a reward stream: one week, matching the weekly fee/rebate cadence.
    uint256 public constant DEFAULT_REWARD_DURATION = 7 days;
    /// @notice Bounds on `rewardDuration`. The floor keeps a deposit from becoming a near-snapshot
    /// payout again; the ceiling keeps fee revenue from being locked in a stream for too long.
    uint256 public constant MIN_REWARD_DURATION = 1 days;
    uint256 public constant MAX_REWARD_DURATION = 30 days;

    uint256 private constant ACC_SCALE = 1e18;

    /// @notice The PAWN token. Immutable: a different token means a new vault.
    IERC20 public immutable pawnToken;

    struct Tier {
        uint256 threshold;
        uint256 discountBps;
    }

    struct Account {
        uint256 staked; // mature + maturing
        uint256 mature;
        uint256 maturing;
        uint256 maturesAt;
        uint256 cooling;
        uint256 cooldownEnds;
        uint256 pendingRewards;
        uint256 rewardDebt;
        uint256 claimableRebate;
    }

    // ---- Storage ----

    Tier[TIER_COUNT] private _tiers;
    mapping(address => Account) private _accounts;
    mapping(address => mapping(bytes32 => bool)) private _rebateCredited;

    uint256 public override totalStaked;
    bool public override stakingPaused;
    address public override rebateOperator;
    uint256 public override maxRebatePerCredit;

    /// @dev ETH funded for rebates and not yet credited to anyone.
    uint256 public override rebateReserve;
    uint256 private _totalRebateClaimable;

    /// @dev Rewards accumulator: ETH per staked PAWN wei, scaled by ACC_SCALE.
    uint256 private _accRewardPerShare;
    uint256 private _totalRewardsFunded;
    uint256 private _totalRewardsClaimed;

    /// @notice Length of one reward stream. Only changeable between periods.
    uint256 public override rewardDuration;
    /// @notice When the current stream ends. While nobody is staking the stream is paused and this
    /// end shifts forward by the idle time (see `effectivePeriodFinish` for the live value).
    uint256 public override periodFinish;
    /// @notice Last time the reward index was settled into `_accRewardPerShare`.
    uint256 public override lastUpdateTime;
    /// @dev ETH wei streamed per second, scaled by ACC_SCALE so small deposits keep precision.
    uint256 private _rewardRateScaled;

    // ---- Errors ----

    error ZeroAmount();
    error ZeroAddress();
    error StakingIsPaused();
    error InsufficientStake();
    error NothingCooling();
    error CooldownNotOver(uint256 cooldownEnds);
    error NothingToClaim();
    error RewardPeriodActive();
    error NotRebateOperator();
    error RebateAlreadyCredited();
    error RebateExceedsReserve();
    error RebateExceedsCap();
    error InvalidTier();
    error InvalidParameter();
    error EthTransferFailed();
    error UnexpectedEth();

    constructor(address pawn_, address initialOwner) Ownable(initialOwner) {
        if (pawn_ == address(0) || initialOwner == address(0)) revert ZeroAddress();
        pawnToken = IERC20(pawn_);

        _tiers[0] = Tier(250_000 ether, 300); // 3% off the interest
        _tiers[1] = Tier(1_000_000 ether, 500); // 5%
        _tiers[2] = Tier(5_000_000 ether, 1_000); // 10%
        _tiers[3] = Tier(20_000_000 ether, 1_500); // 15%

        maxRebatePerCredit = 0.05 ether;
        rewardDuration = DEFAULT_REWARD_DURATION;
    }

    /// @dev ETH only enters through fundRewards and fundRebates, where it is accounted for.
    receive() external payable {
        revert UnexpectedEth();
    }

    // ---- Staking ----

    /// @inheritdoc IPawnStakingVault
    function stake(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (stakingPaused) revert StakingIsPaused();
        Account storage a = _accounts[msg.sender];
        _checkpoint(a);
        _updateRewards(a);

        uint256 before = pawnToken.balanceOf(address(this));
        pawnToken.safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = pawnToken.balanceOf(address(this)) - before;
        if (received == 0) revert ZeroAmount();

        // The whole maturing part restarts its delay: topping up cannot mature new PAWN early by
        // riding on an older stake.
        a.maturing += received;
        a.maturesAt = block.timestamp + ACTIVATION_DELAY;
        a.staked += received;
        totalStaked += received;
        _resetRewardDebt(a);

        emit Staked(msg.sender, received, a.staked);
    }

    /// @inheritdoc IPawnStakingVault
    function requestUnstake(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        Account storage a = _accounts[msg.sender];
        _checkpoint(a);
        if (amount > a.staked) revert InsufficientStake();
        _updateRewards(a);

        // Mature PAWN leaves the tier first, so the discount really does end at once.
        uint256 fromMature = amount < a.mature ? amount : a.mature;
        a.mature -= fromMature;
        a.maturing -= amount - fromMature;
        if (a.maturing == 0) a.maturesAt = 0;
        a.staked -= amount;
        totalStaked -= amount;

        a.cooling += amount;
        // A later request restarts the cooldown for the whole cooling amount.
        a.cooldownEnds = block.timestamp + UNSTAKE_COOLDOWN;
        _resetRewardDebt(a);

        emit UnstakeRequested(msg.sender, amount, a.cooldownEnds);
    }

    /// @inheritdoc IPawnStakingVault
    function cancelUnstake() external nonReentrant {
        Account storage a = _accounts[msg.sender];
        _checkpoint(a);
        uint256 amount = a.cooling;
        if (amount == 0) revert NothingCooling();
        _updateRewards(a);

        a.cooling = 0;
        a.cooldownEnds = 0;
        a.maturing += amount;
        a.maturesAt = block.timestamp + ACTIVATION_DELAY;
        a.staked += amount;
        totalStaked += amount;
        _resetRewardDebt(a);

        emit UnstakeCancelled(msg.sender, amount);
    }

    /// @inheritdoc IPawnStakingVault
    function withdraw() external nonReentrant {
        _updateRewardIndex();
        Account storage a = _accounts[msg.sender];
        uint256 amount = a.cooling;
        if (amount == 0) revert NothingCooling();
        if (block.timestamp < a.cooldownEnds) revert CooldownNotOver(a.cooldownEnds);

        a.cooling = 0;
        a.cooldownEnds = 0;
        pawnToken.safeTransfer(msg.sender, amount);

        emit Withdrawn(msg.sender, amount);
    }

    // ---- Rewards and rebates ----

    /// @inheritdoc IPawnStakingVault
    function fundRewards() external payable onlyOwner {
        if (msg.value == 0) revert ZeroAmount();
        _updateRewardIndex();

        // Rollover: whatever has not streamed yet joins the new deposit and the combined amount
        // streams over a fresh period. Nothing is paid twice and nothing is dropped.
        uint256 remaining;
        if (block.timestamp < periodFinish) {
            remaining = (periodFinish - block.timestamp) * _rewardRateScaled / ACC_SCALE;
        }
        uint256 total = msg.value + remaining;
        _rewardRateScaled = total * ACC_SCALE / rewardDuration;
        lastUpdateTime = block.timestamp;
        periodFinish = block.timestamp + rewardDuration;
        _totalRewardsFunded += msg.value;
        emit RewardsFunded(msg.sender, msg.value, totalStaked, periodFinish, rewardRate());
    }

    /// @inheritdoc IPawnStakingVault
    function syncRewardPeriod() external {
        _updateRewardIndex();
    }

    /// @inheritdoc IPawnStakingVault
    function claimRewards() external nonReentrant returns (uint256 amount) {
        Account storage a = _accounts[msg.sender];
        _updateRewards(a);
        amount = a.pendingRewards;
        if (amount == 0) revert NothingToClaim();
        a.pendingRewards = 0;
        _totalRewardsClaimed += amount;
        _resetRewardDebt(a);
        _sendEth(msg.sender, amount);
        emit RewardsClaimed(msg.sender, amount);
    }

    /// @inheritdoc IPawnStakingVault
    function fundRebates() external payable onlyOwner {
        if (msg.value == 0) revert ZeroAmount();
        rebateReserve += msg.value;
        emit RebateFunded(msg.sender, msg.value, rebateReserve);
    }

    /// @inheritdoc IPawnStakingVault
    function creditRebate(address account, bytes32 period, uint256 amount) external {
        if (msg.sender != owner() && msg.sender != rebateOperator) revert NotRebateOperator();
        if (account == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (period == bytes32(0)) revert InvalidParameter();
        if (_rebateCredited[account][period]) revert RebateAlreadyCredited();
        if (amount > maxRebatePerCredit) revert RebateExceedsCap();
        if (amount > rebateReserve) revert RebateExceedsReserve();

        _rebateCredited[account][period] = true;
        rebateReserve -= amount;
        _accounts[account].claimableRebate += amount;
        _totalRebateClaimable += amount;

        emit RebateCredited(account, period, amount);
    }

    /// @inheritdoc IPawnStakingVault
    function claimRebate() external nonReentrant returns (uint256 amount) {
        Account storage a = _accounts[msg.sender];
        amount = a.claimableRebate;
        if (amount == 0) revert NothingToClaim();
        a.claimableRebate = 0;
        _totalRebateClaimable -= amount;
        _sendEth(msg.sender, amount);
        emit RebateClaimed(msg.sender, amount);
    }

    // ---- Views ----

    /// @inheritdoc IPawnStakingVault
    function pawn() external view returns (address) {
        return address(pawnToken);
    }

    /// @inheritdoc IPawnStakingVault
    function tierCount() external pure returns (uint256) {
        return TIER_COUNT;
    }

    /// @inheritdoc IPawnStakingVault
    function tier(uint256 index) external view returns (uint256 threshold, uint256 discountBps_) {
        if (index >= TIER_COUNT) revert InvalidTier();
        Tier storage t = _tiers[index];
        return (t.threshold, t.discountBps);
    }

    /// @inheritdoc IPawnStakingVault
    function positionOf(address account) external view returns (Position memory p) {
        Account storage a = _accounts[account];
        (uint256 mature, uint256 maturing, uint256 maturesAt) = _maturity(a);
        p = Position({
            staked: a.staked,
            mature: mature,
            maturing: maturing,
            maturesAt: maturesAt,
            cooling: a.cooling,
            cooldownEnds: a.cooldownEnds,
            pendingRewards: _pendingRewards(a),
            claimableRebate: a.claimableRebate
        });
    }

    /// @inheritdoc IPawnStakingVault
    function matureStakeOf(address account) public view returns (uint256) {
        (uint256 mature,,) = _maturity(_accounts[account]);
        return mature;
    }

    /// @inheritdoc IPawnStakingVault
    function discountBps(address account) external view returns (uint256) {
        uint256 mature = matureStakeOf(account);
        uint256 discount;
        for (uint256 i = 0; i < TIER_COUNT; i++) {
            if (mature >= _tiers[i].threshold) discount = _tiers[i].discountBps;
        }
        return discount;
    }

    /// @inheritdoc IPawnStakingVault
    function pendingRewardsOf(address account) external view returns (uint256) {
        return _pendingRewards(_accounts[account]);
    }

    /// @inheritdoc IPawnStakingVault
    function claimableRebateOf(address account) external view returns (uint256) {
        return _accounts[account].claimableRebate;
    }

    /// @inheritdoc IPawnStakingVault
    function rebateCredited(address account, bytes32 period) external view returns (bool) {
        return _rebateCredited[account][period];
    }

    /// @inheritdoc IPawnStakingVault
    function rewardRate() public view override returns (uint256) {
        // After the period ends with stakers present the stream is over. While idle-paused the
        // stored rate is still the rate that will resume, so it stays reported.
        if (periodFinish != 0 && totalStaked > 0 && block.timestamp >= periodFinish) return 0;
        return _rewardRateScaled / ACC_SCALE;
    }

    /// @inheritdoc IPawnStakingVault
    function remainingRewards() public view override returns (uint256) {
        if (_rewardRateScaled == 0 || periodFinish <= lastUpdateTime) return 0;
        uint256 remainingTime;
        if (totalStaked == 0) {
            // Paused while idle: the whole unstreamed remainder is still to come.
            remainingTime = periodFinish - lastUpdateTime;
        } else if (block.timestamp >= periodFinish) {
            return 0;
        } else {
            uint256 from = block.timestamp > lastUpdateTime ? block.timestamp : lastUpdateTime;
            remainingTime = periodFinish - from;
        }
        return remainingTime * _rewardRateScaled / ACC_SCALE;
    }

    /// @inheritdoc IPawnStakingVault
    function effectivePeriodFinish() public view override returns (uint256) {
        if (periodFinish == 0) return 0;
        if (totalStaked == 0 && periodFinish > lastUpdateTime) {
            // Idle time does not consume the stream, so the end is always the full remaining
            // stream length away from now until somebody stakes again.
            return block.timestamp + (periodFinish - lastUpdateTime);
        }
        return periodFinish;
    }

    /// @notice ETH held above every accounted liability (rewards, rebate reserve and credited
    /// rebates). Only this surplus can ever be withdrawn by the owner. Unstreamed rewards are a
    /// liability like earned ones, so the owner cannot pull a stream back mid-period.
    function surplusEth() public view returns (uint256) {
        uint256 liabilities = (_totalRewardsFunded - _totalRewardsClaimed) + rebateReserve + _totalRebateClaimable;
        uint256 balance = address(this).balance;
        return balance > liabilities ? balance - liabilities : 0;
    }

    // ---- Admin ----

    /// @notice Adjust one tier. Thresholds and discounts must stay in increasing order, and no
    /// discount can pass MAX_DISCOUNT_BPS.
    function setTier(uint256 index, uint256 threshold, uint256 discountBps_) external onlyOwner {
        if (index >= TIER_COUNT || threshold == 0 || discountBps_ == 0 || discountBps_ > MAX_DISCOUNT_BPS) {
            revert InvalidTier();
        }
        if (index > 0) {
            Tier storage lower = _tiers[index - 1];
            if (threshold <= lower.threshold || discountBps_ < lower.discountBps) revert InvalidTier();
        }
        if (index + 1 < TIER_COUNT) {
            Tier storage upper = _tiers[index + 1];
            if (threshold >= upper.threshold || discountBps_ > upper.discountBps) revert InvalidTier();
        }
        _tiers[index] = Tier(threshold, discountBps_);
        emit TierSet(index, threshold, discountBps_);
    }

    /// @notice Change the length of future reward streams, within the hard bounds. Only between
    /// periods: an active (or idle-paused) stream keeps the rate it was funded at, so the owner
    /// cannot shorten a stream after stakers have relied on it.
    function setRewardDuration(uint256 duration) external onlyOwner {
        if (duration < MIN_REWARD_DURATION || duration > MAX_REWARD_DURATION) revert InvalidParameter();
        _updateRewardIndex();
        if (block.timestamp < periodFinish) revert RewardPeriodActive();
        rewardDuration = duration;
        emit RewardDurationSet(duration);
    }

    /// @notice Pause new stakes only. Unstaking, withdrawing and claiming always stay open.
    function setStakingPaused(bool paused) external onlyOwner {
        stakingPaused = paused;
        emit StakingPausedSet(paused);
    }

    /// @notice Set the key that may credit rebates (for example a keeper). Zero disables it, and
    /// only the owner can credit. A credit is bounded by maxRebatePerCredit and by the funded
    /// rebate reserve, and each account can be credited once per period.
    function setRebateOperator(address operator) external onlyOwner {
        rebateOperator = operator;
        emit RebateOperatorSet(operator);
    }

    function setMaxRebatePerCredit(uint256 amount) external onlyOwner {
        if (amount == 0 || amount > MAX_REBATE_PER_CREDIT_CAP) revert InvalidParameter();
        maxRebatePerCredit = amount;
        emit MaxRebatePerCreditSet(amount);
    }

    /// @notice Withdraw ETH that arrived outside the accounted flows (for example forced ETH).
    /// Staked PAWN, earned rewards and credited rebates can never be taken this way.
    function withdrawSurplus(address payable to, uint256 amount) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (amount > surplusEth()) revert InvalidParameter();
        _sendEth(to, amount);
        emit SurplusWithdrawn(to, amount);
    }

    // ---- Internal ----

    /// @dev Move a maturing part whose delay has passed into the mature part.
    function _checkpoint(Account storage a) internal {
        if (a.maturing > 0 && block.timestamp >= a.maturesAt) {
            a.mature += a.maturing;
            a.maturing = 0;
            a.maturesAt = 0;
        }
    }

    function _maturity(Account storage a) internal view returns (uint256 mature, uint256 maturing, uint256 maturesAt) {
        mature = a.mature;
        maturing = a.maturing;
        maturesAt = a.maturesAt;
        if (maturing > 0 && block.timestamp >= maturesAt) {
            mature += maturing;
            maturing = 0;
            maturesAt = 0;
        }
    }

    /// @dev Settle the stream up to now into the accumulator. Called before every change to
    /// `totalStaked`, so each second of the stream is split by the stake that was actually there.
    /// While nobody is staking the stream pauses: the period end shifts forward by the idle time
    /// instead of the rewards for that time being burned into an empty vault and trapped.
    function _updateRewardIndex() internal {
        if (_rewardRateScaled == 0 || periodFinish == 0) {
            lastUpdateTime = block.timestamp;
            return;
        }
        if (block.timestamp <= lastUpdateTime) return;
        if (totalStaked == 0) {
            if (lastUpdateTime >= periodFinish) return; // stream already finished; nothing to pause
            periodFinish = block.timestamp + (periodFinish - lastUpdateTime);
            lastUpdateTime = block.timestamp;
            emit RewardPeriodExtended(periodFinish);
            return;
        }
        uint256 applicable = block.timestamp < periodFinish ? block.timestamp : periodFinish;
        if (applicable <= lastUpdateTime) return;
        _accRewardPerShare += (applicable - lastUpdateTime) * _rewardRateScaled / totalStaked;
        lastUpdateTime = applicable;
    }

    /// @dev The accumulator as it would be if settled now. No accrual while nobody is staking.
    function _currentAccRewardPerShare() internal view returns (uint256) {
        if (totalStaked == 0 || _rewardRateScaled == 0 || periodFinish == 0) return _accRewardPerShare;
        uint256 applicable = block.timestamp < periodFinish ? block.timestamp : periodFinish;
        if (applicable <= lastUpdateTime) return _accRewardPerShare;
        return _accRewardPerShare + (applicable - lastUpdateTime) * _rewardRateScaled / totalStaked;
    }

    function _pendingRewards(Account storage a) internal view returns (uint256) {
        return a.pendingRewards + a.staked * _currentAccRewardPerShare() / ACC_SCALE - a.rewardDebt;
    }

    /// @dev Settle earned rewards into pendingRewards before the staked amount changes.
    function _updateRewards(Account storage a) internal {
        _updateRewardIndex();
        a.pendingRewards = _pendingRewards(a);
        _resetRewardDebt(a);
    }

    function _resetRewardDebt(Account storage a) internal {
        a.rewardDebt = a.staked * _accRewardPerShare / ACC_SCALE;
    }

    function _sendEth(address to, uint256 amount) internal {
        (bool ok,) = payable(to).call{value: amount}("");
        if (!ok) revert EthTransferFailed();
    }
}
