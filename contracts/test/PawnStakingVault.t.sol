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
        staking.setStakingPaused(true);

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

    // ---- Rewards ----

    function test_rewardsSharedProRata() public {
        _stake(alice, 1_000_000 ether);
        _stake(bob, 3_000_000 ether);

        vm.prank(owner);
        staking.fundRewards{value: 4 ether}();
        assertEq(staking.pendingRewardsOf(alice), 1 ether);
        assertEq(staking.pendingRewardsOf(bob), 3 ether);

        uint256 before = alice.balance;
        vm.prank(alice);
        uint256 claimed = staking.claimRewards();
        assertEq(claimed, 1 ether);
        assertEq(alice.balance - before, 1 ether);
        assertEq(staking.pendingRewardsOf(alice), 0);

        vm.prank(alice);
        vm.expectRevert(PawnStakingVault.NothingToClaim.selector);
        staking.claimRewards();
    }

    function test_rewardsFollowStakeChanges() public {
        _stake(alice, 1_000_000 ether);
        vm.prank(owner);
        staking.fundRewards{value: 1 ether}();

        // Bob stakes after the funding, so he earns none of it.
        _stake(bob, 1_000_000 ether);
        assertEq(staking.pendingRewardsOf(bob), 0);
        assertEq(staking.pendingRewardsOf(alice), 1 ether);

        vm.prank(owner);
        staking.fundRewards{value: 1 ether}();
        assertEq(staking.pendingRewardsOf(alice), 1.5 ether);
        assertEq(staking.pendingRewardsOf(bob), 0.5 ether);

        // Requesting an unstake settles rewards and stops new ones for that amount.
        vm.prank(alice);
        staking.requestUnstake(1_000_000 ether);
        vm.prank(owner);
        staking.fundRewards{value: 1 ether}();
        assertEq(staking.pendingRewardsOf(alice), 1.5 ether, "cooling PAWN earns nothing");
        assertEq(staking.pendingRewardsOf(bob), 1.5 ether);
    }

    function test_fundRewardsNeedsStakersAndOwner() public {
        vm.prank(owner);
        vm.expectRevert(PawnStakingVault.NoStakers.selector);
        staking.fundRewards{value: 1 ether}();

        _stake(alice, 1 ether);
        vm.prank(alice);
        vm.expectRevert();
        staking.fundRewards{value: 1 ether}();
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

        // Forced ETH is surplus and only that part can leave.
        vm.deal(address(staking), address(staking).balance + 0.5 ether);
        assertEq(staking.surplusEth(), 0.5 ether);
        vm.prank(owner);
        staking.withdrawSurplus(payable(owner), 0.5 ether);
        assertEq(staking.surplusEth(), 0);
        assertEq(staking.pendingRewardsOf(alice), 1 ether, "rewards are still whole");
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

    function testFuzz_rewardsNeverExceedFunded(uint256 stakeA, uint256 stakeB, uint256 funded) public {
        stakeA = bound(stakeA, 1 ether, 20_000_000 ether);
        stakeB = bound(stakeB, 1 ether, 20_000_000 ether);
        funded = bound(funded, 0.001 ether, 10 ether);
        _stake(alice, stakeA);
        _stake(bob, stakeB);
        vm.prank(owner);
        staking.fundRewards{value: funded}();
        uint256 total = staking.pendingRewardsOf(alice) + staking.pendingRewardsOf(bob);
        assertLe(total, funded, "rewards paid can never exceed rewards funded");
        assertGe(total, funded - funded / 1000 - 2, "only rounding dust is left behind");
    }
}
