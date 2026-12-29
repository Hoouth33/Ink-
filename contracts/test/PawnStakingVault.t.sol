// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";

import {PawnStakingVault} from "../src/PawnStakingVault.sol";
import {IPawnStakingVault} from "../src/interfaces/IPawnStakingVault.sol";
import {MockWIRED} from "./mocks/Mocks.sol";

contract PawnStakingVaultTest is Test {
    MockWIRED internal pawn;
    PawnStakingVault internal staking;

    address internal owner = makeAddr("owner");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal operator = makeAddr("operator");

    function setUp() public {
        pawn = new MockWIRED();
        staking = new PawnStakingVault(address(pawn), owner);
        vm.deal(owner, 100 ether);
        _fund(alice, 30_000_000 ether);
        _fund(bob, 30_000_000 ether);
    }

    function _fund(address who, uint256 amount) internal {
        pawn.mint(who, amount);
        vm.prank(who);
        pawn.approve(address(staking), type(uint256).max);
    }

    function _stake(address who, uint256 amount) internal {
        vm.prank(who);
        staking.stake(amount);
    }

    // ---- Tiers and activation ----

    function test_defaultTiers() public view {
        (uint256 t0, uint256 d0) = staking.tier(0);
        (uint256 t3, uint256 d3) = staking.tier(3);
        assertEq(t0, 250_000 ether);
        assertEq(d0, 300);
        assertEq(t3, 20_000_000 ether);
        assertEq(d3, 1_500);
        assertEq(staking.tierCount(), 4);
    }

    function test_discountOnlyAfterActivation() public {
        _stake(alice, 1_000_000 ether);
        assertEq(staking.discountBps(alice), 0, "no discount inside the activation delay");
        assertEq(staking.matureStakeOf(alice), 0);

        vm.warp(block.timestamp + 12 hours - 1);
        assertEq(staking.discountBps(alice), 0);

        vm.warp(block.timestamp + 1);
        assertEq(staking.discountBps(alice), 500, "5% at 1M PAWN after 12 hours");
        assertEq(staking.matureStakeOf(alice), 1_000_000 ether);
    }

    function test_tierBoundaries() public {
        _stake(alice, 249_999 ether);
        vm.warp(block.timestamp + 12 hours);
        assertEq(staking.discountBps(alice), 0);

        _stake(alice, 1 ether); // 250,000 in total, but the top-up is still maturing
        assertEq(staking.discountBps(alice), 0, "the top-up does not count yet");

        vm.warp(block.timestamp + 12 hours);
        assertEq(staking.discountBps(alice), 300);

        _stake(bob, 20_000_000 ether);
        vm.warp(block.timestamp + 12 hours);
        assertEq(staking.discountBps(bob), 1_500, "15% at the top tier");
    }

    function test_topUpDoesNotMatureEarly() public {
        _stake(alice, 250_000 ether);
        vm.warp(block.timestamp + 12 hours);
        assertEq(staking.discountBps(alice), 300);

        // Topping up to the next tier restarts the delay for the new part only.
        _stake(alice, 750_000 ether);
        assertEq(staking.discountBps(alice), 300, "still the old tier until the top-up matures");
        IPawnStakingVault.Position memory p = staking.positionOf(alice);
        assertEq(p.mature, 250_000 ether);
        assertEq(p.maturing, 750_000 ether);

        vm.warp(block.timestamp + 12 hours);
        assertEq(staking.discountBps(alice), 500);
    }

    // ---- Unstake cooldown ----

    function test_unstakeCooldown() public {
        _stake(alice, 1_000_000 ether);
        vm.warp(block.timestamp + 12 hours);
        assertEq(staking.discountBps(alice), 500);

        vm.prank(alice);
        staking.requestUnstake(1_000_000 ether);
        assertEq(staking.discountBps(alice), 0, "discount ends at once");
        assertEq(staking.totalStaked(), 0);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(PawnStakingVault.CooldownNotOver.selector, block.timestamp + 3 days));
        staking.withdraw();

        vm.warp(block.timestamp + 3 days - 1);
        vm.prank(alice);
        vm.expectRevert();
        staking.withdraw();

        vm.warp(block.timestamp + 1);
        uint256 before = pawn.balanceOf(alice);
        vm.prank(alice);
        staking.withdraw();
        assertEq(pawn.balanceOf(alice) - before, 1_000_000 ether);
        assertEq(staking.positionOf(alice).cooling, 0);
    }

    function test_partialUnstakeDropsTierAtOnce() public {
        _stake(alice, 1_000_000 ether);
        vm.warp(block.timestamp + 12 hours);
        vm.prank(alice);
        staking.requestUnstake(800_000 ether);
        // 200,000 mature PAWN remain, below the first tier.
        assertEq(staking.discountBps(alice), 0);
        assertEq(staking.positionOf(alice).staked, 200_000 ether);
        assertEq(staking.positionOf(alice).cooling, 800_000 ether);
    }

    function test_cancelUnstakeMustMatureAgain() public {
        _stake(alice, 1_000_000 ether);
        vm.warp(block.timestamp + 12 hours);
        vm.prank(alice);
        staking.requestUnstake(1_000_000 ether);
        vm.prank(alice);
        staking.cancelUnstake();
        assertEq(staking.discountBps(alice), 0, "cancelled stake matures again from scratch");
        vm.warp(block.timestamp + 12 hours);
        assertEq(staking.discountBps(alice), 500);
    }

    function test_stakeZeroAndTooMuchRevert() public {
        vm.prank(alice);
        vm.expectRevert(PawnStakingVault.ZeroAmount.selector);
        staking.stake(0);

        vm.prank(alice);
        vm.expectRevert(PawnStakingVault.InsufficientStake.selector);
        staking.requestUnstake(1 ether);
    }

    function test_pauseStopsStakesNotExits() public {
        _stake(alice, 1_000_000 ether);
        vm.prank(owner);
        staking.fundRewards{value: 1 ether}();
        vm.warp(block.timestamp + 7 days);
        vm.prank(owner);
        staking.setStakingPaused(true);

        // Claiming streamed rewards is never paused.
        vm.prank(alice);
        assertApproxEqAbs(staking.claimRewards(), 1 ether, 0.000001 ether);

        vm.prank(bob);
        vm.expectRevert(PawnStakingVault.StakingIsPaused.selector);
        staking.stake(1 ether);

        vm.prank(alice);
        staking.requestUnstake(1_000_000 ether);
        vm.warp(block.timestamp + 3 days);
        vm.prank(alice);
        staking.withdraw();
        assertEq(pawn.balanceOf(alice), 30_000_000 ether);
    }

    // ---- Rewards (streamed over rewardDuration, 7 days by default) ----

    function _fundRewards(uint256 amount) internal {
        vm.prank(owner);
        staking.fundRewards{value: amount}();
    }

    function test_rewardsSharedProRataOverTime() public {
        _stake(alice, 1_000_000 ether);
        _stake(bob, 3_000_000 ether);

        _fundRewards(4 ether);
        assertEq(staking.pendingRewardsOf(alice), 0, "nothing is paid on a snapshot at funding time");
        assertEq(staking.rewardDuration(), 7 days);
        assertEq(staking.periodFinish(), block.timestamp + 7 days);
        assertApproxEqAbs(staking.remainingRewards(), 4 ether, 0.000001 ether);

        vm.warp(block.timestamp + 3.5 days);
        assertApproxEqAbs(
            staking.pendingRewardsOf(alice), 0.5 ether, 0.000001 ether, "half the stream, a quarter of the stake"
        );
        assertApproxEqAbs(staking.pendingRewardsOf(bob), 1.5 ether, 0.000001 ether);

        vm.warp(block.timestamp + 3.5 days);
        assertApproxEqAbs(staking.pendingRewardsOf(alice), 1 ether, 0.000001 ether);
        assertApproxEqAbs(staking.pendingRewardsOf(bob), 3 ether, 0.000001 ether);
        assertEq(staking.remainingRewards(), 0);
        assertEq(staking.rewardRate(), 0, "the stream is over");

        uint256 before = alice.balance;
        vm.prank(alice);
        uint256 claimed = staking.claimRewards();
        assertApproxEqAbs(claimed, 1 ether, 0.000001 ether);
        assertEq(alice.balance - before, claimed);
        assertEq(staking.pendingRewardsOf(alice), 0);

        vm.prank(alice);
        vm.expectRevert(PawnStakingVault.NothingToClaim.selector);
        staking.claimRewards();
    }

    function test_rewardsFollowStakeChanges() public {
        _stake(alice, 1_000_000 ether);
        _fundRewards(1 ether);
        vm.warp(block.timestamp + 7 days);
        assertApproxEqAbs(staking.pendingRewardsOf(alice), 1 ether, 0.000001 ether);

        // Bob stakes after that stream finished, so he earns none of it.
        _stake(bob, 1_000_000 ether);
        assertEq(staking.pendingRewardsOf(bob), 0);

        _fundRewards(1 ether);
        vm.warp(block.timestamp + 3.5 days);
        assertApproxEqAbs(staking.pendingRewardsOf(alice), 1.25 ether, 0.000001 ether);
        assertApproxEqAbs(staking.pendingRewardsOf(bob), 0.25 ether, 0.000001 ether);

        // Requesting an unstake settles rewards and stops new ones for that amount: Bob, now the
        // only staker, earns the whole second half of the stream.
        vm.prank(alice);
        staking.requestUnstake(1_000_000 ether);
        vm.warp(block.timestamp + 3.5 days);
        assertApproxEqAbs(staking.pendingRewardsOf(alice), 1.25 ether, 0.000001 ether, "cooling PAWN earns nothing");
        assertApproxEqAbs(staking.pendingRewardsOf(bob), 0.75 ether, 0.000001 ether);
    }

    function test_lateStakerOnlyEarnsTheTail() public {
        _stake(alice, 1_000_000 ether);
        _fundRewards(0.7 ether);
        vm.warp(block.timestamp + 6 days);

        // Bob arrives with an equal stake for only the last day: he shares that day, nothing before.
        _stake(bob, 1_000_000 ether);
        vm.warp(block.timestamp + 1 days);
        assertApproxEqAbs(staking.pendingRewardsOf(bob), 0.05 ether, 0.000001 ether);
        assertApproxEqAbs(staking.pendingRewardsOf(alice), 0.65 ether, 0.000001 ether);
    }

    /// @notice The snapshot front-run this design replaces: stake a dominating amount right before
    /// a 0.9 ETH funding, leave seconds later, and keep almost all of it. Streamed over 7 days,
    /// 12 seconds in the vault earns about 0.0000178 ETH instead of about 0.89 ETH.
    function test_frontRunOneBlockEarnsAlmostNothing() public {
        _stake(alice, 100_000 ether); // long-term staker, 1% of the stake below
        vm.warp(block.timestamp + 30 days);
        _stake(bob, 9_900_000 ether); // attacker, 99%, staked right before the funding

        _fundRewards(0.9 ether);
        vm.warp(block.timestamp + 12 seconds);
        vm.prank(bob);
        staking.requestUnstake(9_900_000 ether);

        uint256 attackerEarned = staking.pendingRewardsOf(bob);
        assertApproxEqAbs(attackerEarned, 0.000017678 ether, 0.000000001 ether, "12 seconds of a 7 day stream");
        assertLt(attackerEarned, 0.00002 ether, "nowhere near the 0.891 ETH a snapshot would have paid");

        // The rest of the stream still goes to whoever stays staked.
        vm.warp(block.timestamp + 7 days);
        assertApproxEqAbs(attackerEarned + staking.pendingRewardsOf(alice), 0.9 ether, 0.000001 ether, "conservation");
    }

    function test_rolloverExtendsStreamWithoutDoublePaying() public {
        _stake(alice, 1_000_000 ether);
        _fundRewards(1 ether);
        vm.warp(block.timestamp + 3.5 days);
        assertApproxEqAbs(staking.pendingRewardsOf(alice), 0.5 ether, 0.000001 ether);
        assertApproxEqAbs(staking.remainingRewards(), 0.5 ether, 0.000001 ether);

        // Funding again rolls the unstreamed 0.5 ETH into a fresh 7 day period with the new 1 ETH.
        _fundRewards(1 ether);
        assertEq(staking.periodFinish(), block.timestamp + 7 days);
        assertApproxEqAbs(staking.remainingRewards(), 1.5 ether, 0.000001 ether);

        vm.warp(block.timestamp + 3.5 days);
        assertApproxEqAbs(staking.pendingRewardsOf(alice), 1.25 ether, 0.000001 ether);
        vm.warp(block.timestamp + 3.5 days);
        assertApproxEqAbs(staking.pendingRewardsOf(alice), 2 ether, 0.000001 ether, "exactly what was funded");
        assertEq(staking.remainingRewards(), 0);
    }

    function test_claimMidStreamKeepsAccruing() public {
        _stake(alice, 1_000_000 ether);
        _stake(bob, 1_000_000 ether);
        _fundRewards(2 ether);

        vm.warp(block.timestamp + 2 days);
        vm.prank(alice);
        uint256 claimed = staking.claimRewards();
        assertApproxEqAbs(claimed, uint256(2 ether) * 2 / 14, 0.000001 ether);
        assertEq(staking.pendingRewardsOf(alice), 0);

        vm.warp(block.timestamp + 5 days);
        vm.prank(alice);
        claimed += staking.claimRewards();
        vm.prank(bob);
        uint256 bobClaimed = staking.claimRewards();
        assertApproxEqAbs(claimed, 1 ether, 0.000001 ether);
        assertApproxEqAbs(bobClaimed, 1 ether, 0.000001 ether);
        assertApproxEqAbs(claimed + bobClaimed, 2 ether, 0.000001 ether, "conservation");
        assertLe(staking.surplusEth(), 0.000001 ether, "only rounding dust can remain");
    }

    /// @notice L-3: if everyone leaves mid-stream, the remainder must not burn into an empty vault
    /// or stay trapped. The stream pauses and the period end shifts by the idle time.
    function test_idleStallPausesStreamAndNothingIsTrapped() public {
        _stake(alice, 1_000_000 ether);
        _fundRewards(1 ether);
        vm.warp(block.timestamp + 2 days);
        vm.prank(alice);
        staking.requestUnstake(1_000_000 ether);
        assertEq(staking.totalStaked(), 0);
        assertApproxEqAbs(staking.pendingRewardsOf(alice), uint256(1 ether) * 2 / 7, 0.000001 ether);

        // A month with nobody staking consumes none of the remaining 5 days of stream.
        vm.warp(block.timestamp + 30 days);
        assertApproxEqAbs(
            staking.remainingRewards(), uint256(1 ether) * 5 / 7, 0.000001 ether, "idle time burns nothing"
        );
        assertEq(staking.effectivePeriodFinish(), block.timestamp + 5 days);
        assertEq(staking.surplusEth(), 0, "the paused remainder is not owner surplus");

        staking.syncRewardPeriod();
        assertEq(staking.periodFinish(), block.timestamp + 5 days, "period end shifted by the idle time");

        // The owner cannot shorten or reclaim the paused stream either.
        vm.prank(owner);
        vm.expectRevert(PawnStakingVault.RewardPeriodActive.selector);
        staking.setRewardDuration(1 days);

        // Whoever stakes next earns the full remainder over the remaining 5 days.
        _stake(bob, 1_000_000 ether);
        vm.warp(block.timestamp + 5 days);
        assertApproxEqAbs(staking.pendingRewardsOf(bob), uint256(1 ether) * 5 / 7, 0.000001 ether);
        assertApproxEqAbs(
            staking.pendingRewardsOf(alice) + staking.pendingRewardsOf(bob), 1 ether, 0.000001 ether, "conservation"
        );
    }

    function test_cancelUnstakeResumesPausedStream() public {
        _stake(alice, 1_000_000 ether);
        _fundRewards(1 ether);
        vm.warp(block.timestamp + 2 days);
        vm.prank(alice);
        staking.requestUnstake(1_000_000 ether);

        vm.warp(block.timestamp + 10 days);
        vm.prank(alice);
        staking.cancelUnstake();
        assertEq(staking.periodFinish(), block.timestamp + 5 days, "idle time shifted the end");

        vm.warp(block.timestamp + 5 days);
        assertApproxEqAbs(staking.pendingRewardsOf(alice), 1 ether, 0.000001 ether, "the full deposit, eventually");
    }

    function test_fundRewardsWithNoStakersStreamsOnceSomeoneStakes() public {
        _fundRewards(1 ether);
        assertApproxEqAbs(staking.remainingRewards(), 1 ether, 0.000001 ether);

        vm.warp(block.timestamp + 30 days);
        assertApproxEqAbs(staking.remainingRewards(), 1 ether, 0.000001 ether, "nothing burned while empty");
        assertEq(staking.effectivePeriodFinish(), block.timestamp + 7 days);

        _stake(alice, 1_000_000 ether);
        vm.warp(block.timestamp + 7 days);
        assertApproxEqAbs(staking.pendingRewardsOf(alice), 1 ether, 0.000001 ether);
    }

    function test_fundRewardsNeedsOwnerAndNonZero() public {
        vm.prank(owner);
        vm.expectRevert(PawnStakingVault.ZeroAmount.selector);
        staking.fundRewards{value: 0}();

        _stake(alice, 1 ether);
        vm.prank(alice);
        vm.expectRevert();
        staking.fundRewards{value: 1 ether}();
    }

    function test_noStakersNoDivisionByZero() public {
        // Every reward view and entry point is safe on a fresh, empty vault.
        assertEq(staking.pendingRewardsOf(alice), 0);
        assertEq(staking.remainingRewards(), 0);
        assertEq(staking.rewardRate(), 0);
        assertEq(staking.effectivePeriodFinish(), 0);
        staking.syncRewardPeriod();
        vm.prank(alice);
        vm.expectRevert(PawnStakingVault.NothingToClaim.selector);
        staking.claimRewards();

        // And with a stream funded into the empty vault.
        _fundRewards(0.01 ether);
        vm.warp(block.timestamp + 90 days);
        staking.syncRewardPeriod();
        assertEq(staking.pendingRewardsOf(alice), 0);
        assertApproxEqAbs(staking.remainingRewards(), 0.01 ether, 0.000001 ether);
    }

    function test_setRewardDurationBoundsAndBetweenPeriodsOnly() public {
        vm.startPrank(owner);
        vm.expectRevert(PawnStakingVault.InvalidParameter.selector);
        staking.setRewardDuration(1 hours);
        vm.expectRevert(PawnStakingVault.InvalidParameter.selector);
        staking.setRewardDuration(31 days);
        staking.setRewardDuration(1 days);
        assertEq(staking.rewardDuration(), 1 days);
        vm.stopPrank();

        _stake(alice, 1_000_000 ether);
        _fundRewards(1 ether);
        assertEq(staking.periodFinish(), block.timestamp + 1 days, "the new duration applies");

        vm.prank(owner);
        vm.expectRevert(PawnStakingVault.RewardPeriodActive.selector);
        staking.setRewardDuration(7 days);

        vm.warp(block.timestamp + 1 days);
        assertApproxEqAbs(staking.pendingRewardsOf(alice), 1 ether, 0.000001 ether);
        vm.prank(owner);
        staking.setRewardDuration(30 days);
        assertEq(staking.rewardDuration(), 30 days);
    }

    // ---- Rebates ----

    function test_rebateFlow() public {
        vm.prank(owner);
        staking.fundRebates{value: 1 ether}();
        assertEq(staking.rebateReserve(), 1 ether);

        bytes32 period = keccak256("wired-2026-12");
        vm.prank(owner);
        staking.creditRebate(alice, period, 0.01 ether);
        assertEq(staking.claimableRebateOf(alice), 0.01 ether);
        assertEq(staking.rebateReserve(), 0.99 ether);
        assertTrue(staking.rebateCredited(alice, period));

        // The same period cannot be credited twice, so a repeated run pays nobody twice.
        vm.prank(owner);
        vm.expectRevert(PawnStakingVault.RebateAlreadyCredited.selector);
        staking.creditRebate(alice, period, 0.01 ether);

        uint256 before = alice.balance;
        vm.prank(alice);
        staking.claimRebate();
        assertEq(alice.balance - before, 0.01 ether);
        assertEq(staking.claimableRebateOf(alice), 0);
    }

    function test_rebateCaps() public {
        vm.prank(owner);
        staking.fundRebates{value: 0.02 ether}();

        // Above the per-credit cap (0.05 ETH by default).
        vm.prank(owner);
        vm.expectRevert(PawnStakingVault.RebateExceedsCap.selector);
        staking.creditRebate(alice, bytes32("p1"), 0.06 ether);

        // Above the funded reserve: a rebate can never be paid from money that is not there.
        vm.prank(owner);
        staking.setMaxRebatePerCredit(1 ether);
        vm.prank(owner);
        vm.expectRevert(PawnStakingVault.RebateExceedsReserve.selector);
        staking.creditRebate(alice, bytes32("p1"), 0.03 ether);

        // A stranger cannot credit at all.
        vm.prank(alice);
        vm.expectRevert(PawnStakingVault.NotRebateOperator.selector);
        staking.creditRebate(alice, bytes32("p1"), 0.01 ether);
    }

    function test_rebateOperator() public {
        vm.prank(owner);
        staking.fundRebates{value: 1 ether}();
        vm.prank(owner);
        staking.setRebateOperator(operator);

        vm.prank(operator);
        staking.creditRebate(bob, bytes32("p1"), 0.01 ether);
        assertEq(staking.claimableRebateOf(bob), 0.01 ether);

        // The operator cannot fund, pause or change tiers.
        vm.prank(operator);
        vm.expectRevert();
        staking.setStakingPaused(true);
    }

    // ---- Admin bounds ----

    function test_tierBounds() public {
        vm.startPrank(owner);
        // Above the hard discount ceiling.
        vm.expectRevert(PawnStakingVault.InvalidTier.selector);
        staking.setTier(3, 20_000_000 ether, 2_001);
        // Thresholds must stay in order.
        vm.expectRevert(PawnStakingVault.InvalidTier.selector);
        staking.setTier(0, 2_000_000 ether, 300);
        // Discounts must not go down as the tier goes up.
        vm.expectRevert(PawnStakingVault.InvalidTier.selector);
        staking.setTier(3, 20_000_000 ether, 100);
        // A valid change inside the bounds.
        staking.setTier(3, 20_000_000 ether, 2_000);
        vm.stopPrank();
        (, uint256 d) = staking.tier(3);
        assertEq(d, 2_000);
    }

    function test_ownerCannotTakeUserFunds() public {
        _stake(alice, 1_000_000 ether);
        vm.prank(owner);
        staking.fundRewards{value: 1 ether}();
        vm.prank(owner);
        staking.fundRebates{value: 1 ether}();
        vm.prank(owner);
        staking.creditRebate(alice, bytes32("p1"), 0.01 ether);

        // Everything in the contract is accounted for, so there is no surplus to take.
        assertEq(staking.surplusEth(), 0);
        vm.prank(owner);
        vm.expectRevert(PawnStakingVault.InvalidParameter.selector);
        staking.withdrawSurplus(payable(owner), 1 wei);

        // Forced ETH is surplus and only that part can leave. The unstreamed rewards above are a
        // liability, so none of the stream can be pulled back as surplus mid-period.
        vm.deal(address(staking), address(staking).balance + 0.5 ether);
        assertEq(staking.surplusEth(), 0.5 ether);
        vm.prank(owner);
        staking.withdrawSurplus(payable(owner), 0.5 ether);
        assertEq(staking.surplusEth(), 0);
        vm.warp(block.timestamp + 7 days);
        assertApproxEqAbs(staking.pendingRewardsOf(alice), 1 ether, 0.000001 ether, "rewards are still whole");
        assertEq(staking.claimableRebateOf(alice), 0.01 ether, "rebate is still whole");
    }

    function test_plainEthIsRefused() public {
        vm.deal(alice, 1 ether);
        vm.prank(alice);
        (bool ok,) = address(staking).call{value: 1 ether}("");
        assertFalse(ok);
    }

    function testFuzz_stakeUnstakeRoundTrip(uint256 amount) public {
        amount = bound(amount, 1, 30_000_000 ether);
        _stake(alice, amount);
        assertEq(staking.totalStaked(), amount);
        assertEq(pawn.balanceOf(address(staking)), amount);

        vm.prank(alice);
        staking.requestUnstake(amount);
        vm.warp(block.timestamp + 3 days);
        vm.prank(alice);
        staking.withdraw();
        assertEq(pawn.balanceOf(alice), 30_000_000 ether);
        assertEq(pawn.balanceOf(address(staking)), 0);
    }

    /// @notice Conservation across a partial stream, an idle gap with nobody staking, a rollover
    /// funding and a second staker: everything funded is earned by someone, never more.
    function testFuzz_streamConservationAcrossIdleAndRollover(uint256 funded, uint256 elapsed, uint256 idle) public {
        funded = bound(funded, 0.001 ether, 10 ether);
        elapsed = bound(elapsed, 1 hours, 6 days);
        idle = bound(idle, 1 hours, 60 days);
        _stake(alice, 1_000_000 ether);
        _fundRewards(funded);
        vm.warp(block.timestamp + elapsed);

        vm.prank(alice);
        staking.requestUnstake(1_000_000 ether);
        vm.warp(block.timestamp + idle);
        assertLe(staking.remainingRewards(), funded, "idle time cannot create rewards");

        _stake(bob, 2_000_000 ether);
        _fundRewards(funded); // rollover of the paused remainder plus a fresh deposit
        vm.warp(block.timestamp + 7 days);

        uint256 total = staking.pendingRewardsOf(alice) + staking.pendingRewardsOf(bob);
        assertLe(total, 2 * funded, "rewards paid can never exceed rewards funded");
        assertGe(total, 2 * funded - funded / 1000 - 2, "only rounding dust is left behind");
        assertEq(staking.remainingRewards(), 0);
    }

    function testFuzz_rewardsNeverExceedFunded(uint256 stakeA, uint256 stakeB, uint256 funded) public {
        stakeA = bound(stakeA, 1 ether, 20_000_000 ether);
        stakeB = bound(stakeB, 1 ether, 20_000_000 ether);
        funded = bound(funded, 0.001 ether, 10 ether);
        _stake(alice, stakeA);
        _stake(bob, stakeB);
        vm.prank(owner);
        staking.fundRewards{value: funded}();
        vm.warp(block.timestamp + 7 days);
        uint256 total = staking.pendingRewardsOf(alice) + staking.pendingRewardsOf(bob);
        assertLe(total, funded, "rewards paid can never exceed rewards funded");
        assertGe(total, funded - funded / 1000 - 2, "only rounding dust is left behind");
    }
}
