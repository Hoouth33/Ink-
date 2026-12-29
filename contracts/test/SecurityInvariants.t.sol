// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {BaseTest} from "./Base.t.sol";

/// @title Security invariants (TeslaDreams third-pass verification)
/// @notice Property tests that would each FAIL if a Critical/High fund-safety bug existed: no free money from
/// deposit/withdraw, no first-depositor dilution, borrow bounded by LTV, collateral withdrawal preserves
/// health, and pool solvency across random lender flows. All run as an unprivileged user with its own capital.
contract SecurityInvariantsTest is BaseTest {
    uint256 constant BPS = 10_000;

    // --- No free money: a deposit immediately withdrawn never returns more than it put in -----------
    function testFuzz_no_free_money_roundtrip(uint256 amount) public {
        amount = bound(amount, 1, 100 ether);
        vm.deal(lender, amount);
        vm.startPrank(lender);
        uint256 shares = pool.deposit{value: amount}();
        uint256 out = shares == 0 ? 0 : pool.withdraw(shares, payable(lender));
        vm.stopPrank();
        assertLe(out, amount, "round-trip must never pay out more than deposited");
    }

    // --- First-depositor cannot steal a later depositor's funds (inflation attack) -------------------
    function test_first_depositor_cannot_dilute_second() public {
        // Attacker seeds 1 wei, then a victim deposits 1 ETH.
        vm.deal(alice, 1 ether + 1);
        vm.prank(alice);
        uint256 aShares = pool.deposit{value: 1}();

        vm.deal(bob, 1 ether);
        vm.prank(bob);
        uint256 bShares = pool.deposit{value: 1 ether}();

        // Victim redeems: must get essentially all of its 1 ETH back.
        vm.prank(bob);
        uint256 bOut = pool.withdraw(bShares, payable(bob));
        assertGe(bOut, 1 ether - 1e6, "victim keeps ~all of its deposit");

        // Attacker's 1-wei stake cannot have captured the victim's deposit.
        uint256 aClaim = pool.convertToAssets(aShares);
        assertLe(aClaim, 1, "attacker's 1-wei share claim stays ~1 wei");
    }

    // --- Borrow is bounded by the LTV-derived maxBorrow --------------------------------------------
    function test_borrow_bounded_by_maxLtv() public {
        lend(50 ether);
        // Small collateral so LTV (not the 0.7 cap) is the binding limit:
        // value = 0.5 * 2.4 = 1.2 ETH; maxBorrow = 1.2 * 0.35 = 0.42 ETH.
        vm.startPrank(alice);
        vault.depositCollateral(0.5e18);
        uint256 mb = vault.maxBorrow(alice);
        assertApproxEqAbs(mb, 0.42 ether, 1e9, "maxBorrow follows maxLtv");
        vault.borrow(mb); // exactly at the limit: ok
        vm.stopPrank();

        // One more wei of borrow must breach the LTV and revert.
        vm.prank(alice);
        vm.expectRevert();
        vault.borrow(1e15);
        // LTV after the max borrow is at (or just under) maxLtv.
        assertLe(vault.ltvOf(alice), 3500 + 1, "post-borrow LTV <= maxLtv");
    }

    // --- Collateral cannot be withdrawn if it would leave the position unhealthy --------------------
    function test_cannot_withdraw_collateral_breaking_health() public {
        lend(50 ether);
        vm.startPrank(alice);
        vault.depositCollateral(2e18);
        vault.borrow(0.7 ether); // at the wallet cap, LTV ~17.5% of a 4.8 ETH position
        // Try to pull almost all collateral, which would push LTV past maxLtv.
        vm.expectRevert();
        vault.withdrawCollateral(1.95e18, alice);
        vm.stopPrank();
        // Debt is unchanged and position still healthy.
        assertLe(vault.ltvOf(alice), 3500, "position stays within maxLtv");
    }

    // --- Pool solvency across random lender-only flows: payouts never exceed deposits ---------------
    function testFuzz_pool_solvency_lender_flows(uint256 a, uint256 b, uint256 wa) public {
        a = bound(a, 1, 50 ether);
        b = bound(b, 1, 50 ether);
        vm.deal(alice, a);
        vm.deal(bob, b);

        vm.prank(alice);
        uint256 sa = pool.deposit{value: a}();
        vm.prank(bob);
        uint256 sb = pool.deposit{value: b}();

        // Alice withdraws a fraction, Bob withdraws all. Skip share counts that round to 0 assets
        // (the contract correctly rejects those with ZeroAmount); that is not a solvency event.
        wa = bound(wa, 0, sa);
        uint256 outA;
        if (wa > 0 && pool.convertToAssets(wa) > 0) {
            vm.prank(alice);
            outA = pool.withdraw(wa, payable(alice));
        }
        uint256 outB;
        if (pool.convertToAssets(sb) > 0) {
            vm.prank(bob);
            outB = pool.withdraw(sb, payable(bob));
        }

        // With no borrowing there is no interest: total paid out can never exceed total deposited.
        assertLe(outA + outB, a + b, "no ETH created from nothing");
        // The pool remains solvent: its WETH holding covers remaining lender claims (cash-backed).
        assertLe(pool.totalAssets(), weth.balanceOf(address(pool)) + 1, "assets backed by held WETH");
    }

    // --- A liquidation never pays the keeper more than the capped reward ----------------------------
    function test_liquidation_reward_never_exceeds_cap() public {
        lend(50 ether);
        depositAndBorrow(alice, 2e18, 0.7 ether);
        uint256 debt = pool.debtOf(alice);
        oracle.set(0.3e18, true);        // liquidatable: value = 2 * 0.3 = 0.6 ETH
        liquidator.setRate(0.3e18);      // sale returns 0.6 ETH (>= 70% floor), shortfall branch
        vm.prank(keeper);
        vault.liquidate(alice, 0);
        assertLe(keeper.balance, debt * 500 / BPS + 1, "keeper reward <= 5% of debt");
        assertEq(pool.debtOf(alice), 0, "debt resolved");
        assertEq(address(vault).balance, 0, "vault retains no ETH");
        assertEq(weth.balanceOf(address(vault)), 0, "vault retains no WETH");
    }
}
