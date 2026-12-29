// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

import {BaseTest} from "./Base.t.sol";
import {InkVaultCollateral} from "../src/InkVaultCollateral.sol";
import {IInkVaultCollateral} from "../src/interfaces/IInkVaultCollateral.sol";

/// @notice Partial liquidations: the crash escape hatch for the full-sale floor. The mock oracle's
/// liquidation price stands in for the TWAP and the mock liquidator's rate for what the spot
/// actually pays, so a crash is TWAP value the spot sale cannot clear at `minSaleBps`.
contract PartialLiquidationTest is BaseTest {
    /// @dev Alice borrows 0.7 ETH against 2 WIRED, then the TWAP falls to 0.6 (value 1.2 ETH,
    /// LTV 58%) while the spot only pays 0.3 per WIRED: a full sale brings 0.6 ETH, below the
    /// 70% floor of 0.84 ETH, so `liquidate` reverts.
    function _setupCrash() internal returns (uint256 debt) {
        lend(10 ether);
        depositAndBorrow(alice, 2e18, 0.7 ether);
        oracle.set(0.6e18, true);
        liquidator.setRate(0.3e18);
        debt = pool.debtOf(alice);
        assertTrue(vault.isLiquidatable(alice));
        vm.expectRevert("slippage");
        vault.liquidate(alice, 0);
    }

    function test_freshDeploymentStartsEnabled() public view {
        assertEq(vault.partialCloseBps(), 5_000);
        assertEq(vault.partialMinSaleBps(), 4_000);
        assertEq(vault.partialCooldown(), 30 minutes);
        assertEq(vault.lastPartialLiquidationAt(alice), 0);
    }

    /// The core L-2 case: the full sale is blocked by its floor, one tranche still clears.
    function test_partial_clearsWhenFullSaleIsBlockedByFloor() public {
        uint256 debt = _setupCrash();
        // Tranche: 1 WIRED, TWAP value 0.6 ETH, floor 40% = 0.24 ETH, spot pays 0.3 ETH.
        uint256 proceeds = 0.3 ether;
        // Proceeds are below the debt, so lenders take all of it and the keeper earns
        // nothing yet (N-1: the reward is subordinated to debt repayment).
        uint256 repaid = proceeds;
        uint256 reward = 0;
        uint256 keeperBefore = keeper.balance;

        vm.expectEmit(address(vault));
        emit IInkVaultCollateral.PartialLiquidated(
            alice, keeper, 1e18, proceeds, repaid, reward, 0, 1e18, debt - repaid
        );
        vm.prank(keeper);
        vault.liquidatePartial(alice, 0);

        assertEq(vault.collateralOf(alice), 1e18);
        assertEq(vault.totalCollateral(), 1e18);
        assertEq(pool.debtOf(alice), debt - repaid);
        assertEq(keeper.balance, keeperBefore + reward);
        assertEq(weth.balanceOf(address(vault)), 0);
        assertEq(vault.lastPartialLiquidationAt(alice), block.timestamp);
        // Nothing was written off: the remaining debt is still backed by the remaining WIRED.
        assertEq(pool.totalDebt(), debt - repaid);
    }

    /// After the cooldown a second tranche can run; before it, only a full liquidation may.
    function test_partial_cooldownBetweenTranches() public {
        _setupCrash();
        vm.prank(keeper);
        vault.liquidatePartial(alice, 0);

        vm.prank(keeper);
        vm.expectRevert(InkVaultCollateral.PartialLiquidationCooldown.selector);
        vault.liquidatePartial(alice, 0);

        // The cooldown never blocks a full liquidation; it still fails here only on its floor.
        vm.expectRevert("slippage");
        vault.liquidate(alice, 0);

        vm.warp(block.timestamp + 30 minutes);
        vm.prank(keeper);
        vault.liquidatePartial(alice, 0);
        assertEq(vault.collateralOf(alice), 0.5e18);
    }

    /// If the price recovers after one tranche, the borrower keeps the rest of the collateral.
    function test_partial_borrowerKeepsRemainderAfterRecovery() public {
        _setupCrash();
        vm.prank(keeper);
        vault.liquidatePartial(alice, 0);

        oracle.set(PRICE, true);
        assertFalse(vault.isLiquidatable(alice));
        uint256 debt = pool.debtOf(alice);
        vm.startPrank(alice);
        pool.repayFor{value: debt}(alice);
        vault.withdrawCollateral(1e18, alice);
        vm.stopPrank();
        assertEq(vault.collateralOf(alice), 0);
        assertEq(pool.debtOf(alice), 0);
    }

    /// A sale below the tranche floor reverts and leaves the position, and the cooldown, untouched.
    function test_partial_floorStillBlocksDump() public {
        _setupCrash();
        liquidator.setRate(0.23e18); // tranche proceeds 0.23 ETH < 0.24 ETH floor
        vm.prank(keeper);
        vm.expectRevert("slippage");
        vault.liquidatePartial(alice, 0);
        assertEq(vault.collateralOf(alice), 2e18);
        assertEq(vault.lastPartialLiquidationAt(alice), 0);

        // The caller's own limit is honoured on top of the floor.
        liquidator.setRate(0.3e18);
        vm.prank(keeper);
        vm.expectRevert("slippage");
        vault.liquidatePartial(alice, 0.3 ether + 1);
        assertEq(vault.collateralOf(alice), 2e18);
    }

    /// Pushing the spot down does not make a healthy position partially liquidatable either:
    /// the TWAP decides, exactly as for a full liquidation.
    function test_partial_needsLiquidatableAtTwap() public {
        lend(10 ether);
        depositAndBorrow(alice, 2e18, 0.7 ether);
        oracle.setLiquidation(PRICE, true); // TWAP still says the position is fine
        liquidator.setRate(0.1e18); // spot crashed
        vm.prank(keeper);
        vm.expectRevert(InkVaultCollateral.NotLiquidatable.selector);
        vault.liquidatePartial(alice, 0);
    }

    function test_partial_disabledRevertsAndFullStillWorks() public {
        uint256 debt = _setupCrash();
        vm.prank(owner);
        vault.setPartialLiquidation(0, 0, 0);
        vm.prank(keeper);
        vm.expectRevert(InkVaultCollateral.PartialLiquidationDisabled.selector);
        vault.liquidatePartial(alice, 0);

        liquidator.setRate(0.6e18); // spot back at the TWAP: the full sale clears its floor
        vm.prank(keeper);
        vault.liquidate(alice, 0);
        assertEq(pool.debtOf(alice), 0);
        assertGt(debt, 0);
    }

    /// Proceeds above debt plus reward repay in full, pay the surplus, and leave the rest of the
    /// collateral with the now debt-free borrower.
    function test_partial_surplusAndRemainingCollateral() public {
        uint256 debt = _setupCrash();
        liquidator.setFixedOut(0.8 ether);
        uint256 reward = debt * 500 / 10_000;
        uint256 aliceBefore = alice.balance;
        vm.prank(keeper);
        vault.liquidatePartial(alice, 0);
        assertEq(pool.debtOf(alice), 0);
        assertEq(alice.balance, aliceBefore + 0.8 ether - debt - reward);
        assertEq(vault.collateralOf(alice), 1e18);

        vm.prank(alice);
        vault.withdrawCollateral(1e18, alice);
        assertEq(vault.collateralOf(alice), 0);
    }

    /// Debt left below the smallest loan but still backed stays owed; it is not written off, and
    /// the borrower cannot walk away with all the remaining collateral.
    function test_partial_solventDustDebtStaysOwed() public {
        _setupCrash();
        liquidator.setFixedOut(0.695 ether); // repays 0.695 ETH of the 0.7 ETH debt, leaving dust
        vm.prank(keeper);
        vault.liquidatePartial(alice, 0);
        uint256 dust = pool.debtOf(alice);
        assertGt(dust, 0);
        assertLt(dust, vault.MIN_DEBT());
        assertEq(vault.collateralOf(alice), 1e18);

        vm.prank(alice);
        vm.expectRevert(InkVaultCollateral.ExceedsMaxLtv.selector);
        vault.withdrawCollateral(1e18, alice);
    }

    /// A remainder worth less than the smallest loan closes the position out instead of being
    /// stranded, and the unbacked rest of the debt is written off as in a full liquidation.
    function test_partial_dustRemainderClosesOut() public {
        lend(10 ether);
        depositAndBorrow(alice, 0.04e18, 0.03 ether);
        oracle.set(0.4e18, true); // value 0.016 ETH, LTV 187%
        liquidator.setRate(0.2e18); // selling all brings 0.008 ETH, above the 40% floor of 0.0064
        uint256 debt = pool.debtOf(alice);
        // Proceeds are below the debt: all of it repays, keeper reward is zero (N-1).
        uint256 repaid = 0.008 ether;

        vm.expectEmit(address(vault));
        emit IInkVaultCollateral.PartialLiquidated(
            alice, keeper, 0.04e18, 0.008 ether, repaid, 0.008 ether - repaid, debt - repaid, 0, 0
        );
        vm.prank(keeper);
        vault.liquidatePartial(alice, 0);
        assertEq(vault.collateralOf(alice), 0);
        assertEq(pool.debtOf(alice), 0);
    }

    /// The tranche floor never exceeds the full-sale floor the owner has already lowered.
    function test_partial_floorCappedByMinSaleBps() public {
        _setupCrash();
        vm.prank(owner);
        vault.setMinSaleBps(3_000); // below the 40% tranche floor
        liquidator.setRate(0.2e18); // tranche proceeds 0.2 ETH: under 40%, over 30% of 0.6 ETH
        vm.prank(keeper);
        vault.liquidatePartial(alice, 0);
        assertEq(vault.collateralOf(alice), 1e18);
    }

    function test_setPartialLiquidation_boundsAndOwnerOnly() public {
        bytes memory err = abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice);
        vm.prank(alice);
        vm.expectRevert(err);
        vault.setPartialLiquidation(5_000, 4_000, 30 minutes);

        // The guardian cannot enable or retune it either.
        vm.prank(owner);
        vault.setGuardian(carol);
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, carol));
        vault.setPartialLiquidation(5_000, 4_000, 30 minutes);

        vm.startPrank(owner);
        vm.expectRevert(InkVaultCollateral.InvalidParameter.selector);
        vault.setPartialLiquidation(5_001, 4_000, 30 minutes); // more than half per tranche
        vm.expectRevert(InkVaultCollateral.InvalidParameter.selector);
        vault.setPartialLiquidation(5_000, 2_499, 30 minutes); // floor into dump territory
        vm.expectRevert(InkVaultCollateral.InvalidParameter.selector);
        vault.setPartialLiquidation(5_000, 7_000, 30 minutes); // not below the full-sale floor
        vm.expectRevert(InkVaultCollateral.InvalidParameter.selector);
        vault.setPartialLiquidation(5_000, 4_000, 9 minutes); // tranches too close together
        vm.expectRevert(InkVaultCollateral.InvalidParameter.selector);
        vault.setPartialLiquidation(5_000, 4_000, 8 days);
        vm.expectRevert(InkVaultCollateral.InvalidParameter.selector);
        vault.setPartialLiquidation(0, 4_000, 0); // disabling must be unambiguous

        vm.expectEmit(address(vault));
        emit InkVaultCollateral.PartialLiquidationSet(2_500, 3_500, 1 hours);
        vault.setPartialLiquidation(2_500, 3_500, 1 hours);
        assertEq(vault.partialCloseBps(), 2_500);
        assertEq(vault.partialMinSaleBps(), 3_500);
        assertEq(vault.partialCooldown(), 1 hours);
        vm.stopPrank();
    }

    /// Upgrading a live proxy changes nothing by itself: the new parameters read as disabled,
    /// slot 13 (collateralPaused + guardian) is untouched, and enabling afterwards does not
    /// disturb the guardian or the pause flag packed beside the new values.
    function test_upgrade_partialStartsDisabledAndSlot13Preserved() public {
        lend(10 ether);
        depositAndBorrow(alice, 2e18, 0.7 ether);
        vm.startPrank(owner);
        vault.setPartialLiquidation(0, 0, 0); // simulate the pre-partial live contract
        vault.setGuardian(carol);
        vault.setCollateralPaused(true);
        vm.stopPrank();
        bytes32 slot13Before = vm.load(address(vault), bytes32(uint256(13)));

        InkVaultCollateral newImpl = new InkVaultCollateral(address(wired), address(weth));
        vm.prank(owner);
        vault.upgradeToAndCall(address(newImpl), "");

        assertEq(vault.partialCloseBps(), 0);
        assertEq(vault.partialMinSaleBps(), 0);
        assertEq(vault.partialCooldown(), 0);
        assertEq(vault.guardian(), carol);
        assertTrue(vault.collateralPaused());
        assertEq(vault.collateralOf(alice), 2e18);
        assertEq(vm.load(address(vault), bytes32(uint256(13))), slot13Before);

        vm.prank(owner);
        vault.setPartialLiquidation(5_000, 4_000, 30 minutes);
        assertEq(vault.guardian(), carol);
        assertTrue(vault.collateralPaused());
        // Only the free bytes of slot 13 changed: pause flag and guardian bits are identical.
        uint256 mask = (uint256(1) << 168) - 1; // bool at offset 0, guardian at offset 1..20
        assertEq(uint256(vm.load(address(vault), bytes32(uint256(13)))) & mask, uint256(slot13Before) & mask);
    }

    /// Whatever the owner sets within the hard bounds, one tranche never sells more than half
    /// the position (the dust close-out aside, which this position is far too large for).
    function testFuzz_partial_neverSellsMoreThanHalf(uint256 closeBps, uint256 rate) public {
        closeBps = bound(closeBps, 1, 5_000);
        rate = bound(rate, 0.24e18, 0.6e18); // at or above the tranche floor
        _setupCrash();
        vm.prank(owner);
        vault.setPartialLiquidation(closeBps, 4_000, 30 minutes);
        liquidator.setRate(rate);
        vm.prank(keeper);
        vault.liquidatePartial(alice, 0);
        assertGe(vault.collateralOf(alice), 1e18);
        assertEq(vault.collateralOf(alice), 2e18 - 2e18 * closeBps / 10_000);
    }
}
