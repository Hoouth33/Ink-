// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {BaseTest} from "./Base.t.sol";
import {InkVaultPool} from "../src/InkVaultPool.sol";
import {IInkVaultPool} from "../src/interfaces/IInkVaultPool.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @dev Pool unit tests. Uses a pool whose "vault" is this test contract, so debt can be opened directly.
contract InkVaultPoolTest is BaseTest {
    InkVaultPool internal p;
    address internal borrower = makeAddr("borrower");
    address internal lender2 = makeAddr("lender2");

    uint256 internal constant YEAR = 365 days;

    function setUp() public override {
        super.setUp();
        p = deployPool(owner, address(this));
        vm.prank(owner);
        p.setDepositCap(type(uint256).max); // the cap has its own test
        vm.deal(lender2, 1_000 ether);
        vm.deal(borrower, 100 ether);
    }

    function _deposit(address who, uint256 amount) internal returns (uint256) {
        vm.prank(who);
        return p.deposit{value: amount}();
    }

    // ---------------------------------------------------------------- deposit / withdraw

    function test_defaults() public view {
        assertEq(p.reserveFactorBps(), 1_500);
        assertEq(p.baseRateApr(), 0.02e18);
        assertEq(p.kinkRateApr(), 0.2e18);
        assertEq(p.maxRateApr(), 1e18);
        assertEq(p.kinkUtilization(), 0.8e18);
        assertEq(p.borrowIndex(), 1e18);
        assertEq(p.owner(), owner);
        assertEq(p.vault(), address(this));
    }

    function test_depositWithdrawShares() public {
        uint256 s1 = _deposit(lender, 10 ether);
        assertEq(p.sharesOf(lender), s1);
        assertEq(p.totalShares(), s1);
        assertEq(p.totalAssets(), 10 ether);
        assertEq(p.cash(), 10 ether);
        assertEq(weth.balanceOf(address(p)), 10 ether);

        uint256 s2 = _deposit(lender2, 5 ether);
        assertApproxEqAbs(s2, s1 / 2, 1e6);
        assertEq(p.convertToAssets(s2), 5 ether - 0); // no interest yet

        address payable to = payable(makeAddr("to"));
        vm.prank(lender);
        uint256 out = p.withdraw(s1, to);
        assertApproxEqAbs(out, 10 ether, 1);
        assertLe(out, 10 ether);
        assertEq(to.balance, out);
        assertEq(p.sharesOf(lender), 0);
        assertEq(p.totalShares(), s2);
    }

    function test_withdraw_reverts() public {
        uint256 s = _deposit(lender, 1 ether);
        vm.startPrank(lender);
        vm.expectRevert(InkVaultPool.ZeroAmount.selector);
        p.withdraw(0, payable(lender));
        vm.expectRevert(InkVaultPool.InsufficientShares.selector);
        p.withdraw(s + 1, payable(lender));
        vm.expectRevert(InkVaultPool.ZeroAddress.selector);
        p.withdraw(s, payable(address(0)));
        vm.stopPrank();
    }

    function test_deposit_zeroReverts() public {
        vm.prank(lender);
        vm.expectRevert(InkVaultPool.ZeroAmount.selector);
        p.deposit{value: 0}();
    }

    function test_withdraw_limitedByCash() public {
        uint256 s = _deposit(lender, 1 ether);
        p.borrowFor(borrower, 0.6 ether, payable(borrower));
        vm.prank(lender);
        vm.expectRevert(InkVaultPool.InsufficientCash.selector);
        p.withdraw(s, payable(lender));
        // Partial withdrawal within cash works.
        vm.prank(lender);
        uint256 out = p.withdraw(s / 3, payable(lender));
        assertApproxEqAbs(out, 0.3333 ether, 0.001 ether);
    }

    function test_inflationAttack_donationsIgnored() public {
        address attacker = makeAddr("attacker");
        vm.deal(attacker, 100 ether);
        vm.prank(attacker);
        uint256 aShares = p.deposit{value: 1}();
        // Donate WETH straight to the pool: not counted.
        vm.startPrank(attacker);
        weth.deposit{value: 50 ether}();
        weth.transfer(address(p), 50 ether);
        vm.stopPrank();
        assertEq(p.totalAssets(), 1);

        uint256 vShares = _deposit(lender, 1 ether);
        assertGt(vShares, 0);
        assertApproxEqRel(p.convertToAssets(vShares), 1 ether, 1e12);
        assertLe(p.convertToAssets(aShares), 1);
    }

    function test_receive_rejectsDirectEth() public {
        vm.prank(lender);
        (bool ok,) = address(p).call{value: 1 ether}("");
        assertFalse(ok);
    }

    // ---------------------------------------------------------------- access control

    function test_borrowFor_onlyVault() public {
        _deposit(lender, 1 ether);
        vm.prank(alice);
        vm.expectRevert(InkVaultPool.OnlyVault.selector);
        p.borrowFor(alice, 0.1 ether, payable(alice));
    }

    function test_writeOff_onlyVault() public {
        _deposit(lender, 1 ether);
        p.borrowFor(borrower, 0.1 ether, payable(borrower));
        vm.prank(alice);
        vm.expectRevert(InkVaultPool.OnlyVault.selector);
        p.writeOff(borrower, 0.1 ether);
    }

    function test_borrowFor_exceedsCash() public {
        _deposit(lender, 1 ether);
        vm.expectRevert(InkVaultPool.InsufficientCash.selector);
        p.borrowFor(borrower, 1 ether + 1, payable(borrower));
    }

    function test_adminSetters_onlyOwner() public {
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        p.setVault(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        p.setReserveFactor(1000);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        p.setRateModel(0, 0, 0, 0.5e18);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        p.withdrawReserves(1, payable(alice));
        vm.stopPrank();
    }

    function test_adminSetters_validation() public {
        vm.startPrank(owner);
        vm.expectRevert(InkVaultPool.InvalidParameter.selector);
        p.setReserveFactor(5_001);
        vm.expectRevert(InkVaultPool.InvalidParameter.selector);
        p.setRateModel(0.3e18, 0.2e18, 1e18, 0.8e18);
        vm.expectRevert(InkVaultPool.InvalidParameter.selector);
        p.setRateModel(0.02e18, 0.2e18, 1e18, 1e18);
        vm.expectRevert(InkVaultPool.ZeroAddress.selector);
        p.setVault(address(0));

        vm.expectEmit(address(p));
        emit InkVaultPool.ReserveFactorSet(1000);
        p.setReserveFactor(1000);
        vm.expectEmit(address(p));
        emit InkVaultPool.RateModelSet(0.01e18, 0.1e18, 2e18, 0.9e18);
        p.setRateModel(0.01e18, 0.1e18, 2e18, 0.9e18);
        vm.stopPrank();
    }

    // ---------------------------------------------------------------- interest curve

    function test_rateCurve_points() public {
        _deposit(lender, 10 ether);
        // u = 0
        assertEq(p.borrowRatePerSecond(), uint256(0.02e18) / YEAR);
        assertEq(p.utilization(), 0);

        // u = 80%
        p.borrowFor(borrower, 8 ether, payable(borrower));
        assertEq(p.utilization(), 0.8e18);
        assertEq(p.borrowRatePerSecond(), uint256(0.2e18) / YEAR);

        // u = 40% → 2% + 18% * 0.5 = 11%
        _deposit(lender2, 10 ether);
        assertEq(p.utilization(), 0.4e18);
        assertEq(p.borrowRatePerSecond(), uint256(0.11e18) / YEAR);
    }

    function test_rateCurve_full() public {
        _deposit(lender, 10 ether);
        p.borrowFor(borrower, 10 ether, payable(borrower));
        assertEq(p.utilization(), 1e18);
        assertEq(p.borrowRatePerSecond(), uint256(1e18) / YEAR);
        // u = 90% → 20% + 80% * 0.5 = 60%
        _deposit(lender2, uint256(10 ether) / 9);
        assertApproxEqAbs(p.utilization(), 0.9e18, 1);
        assertApproxEqAbs(p.borrowRatePerSecond(), uint256(0.6e18) / YEAR, 1);
    }

    function test_supplyRate() public {
        _deposit(lender, 10 ether);
        p.borrowFor(borrower, 8 ether, payable(borrower));
        uint256 expected = (uint256(0.2e18) / YEAR) * 8 / 10 * 85 / 100;
        assertApproxEqAbs(p.supplyRatePerSecond(), expected, 2);
    }

    // ---------------------------------------------------------------- accrual and reserve

    function test_interestAccrual_andReserve() public {
        _deposit(lender, 10 ether);
        p.borrowFor(borrower, 8 ether, payable(borrower)); // 20% APR

        vm.warp(block.timestamp + 30 days);
        uint256 debtView = p.debtOf(borrower);
        uint256 expectedInterest = 8 ether * (uint256(0.2e18) / YEAR) * 30 days / 1e18;
        assertApproxEqAbs(debtView, 8 ether + expectedInterest, 10);
        assertEq(p.totalDebt(), debtView);
        uint256 reservesView = p.reserves();
        assertApproxEqAbs(reservesView, expectedInterest * 15 / 100, 10);

        // Views match state after an explicit accrue.
        p.accrue();
        assertEq(p.debtOf(borrower), debtView);
        assertEq(p.reserves(), reservesView);
        assertEq(p.lastAccrual(), block.timestamp);
        // Lenders get 85% of interest.
        assertApproxEqAbs(p.totalAssets(), 10 ether + expectedInterest * 85 / 100, 10);
    }

    function test_accrue_emitsEvent() public {
        _deposit(lender, 10 ether);
        p.borrowFor(borrower, 8 ether, payable(borrower));
        vm.warp(block.timestamp + 1 days);
        vm.recordLogs();
        p.accrue();
        assertEq(vm.getRecordedLogs().length, 1);
    }

    function test_reserve_withdrawByOwner() public {
        _deposit(lender, 10 ether);
        p.borrowFor(borrower, 8 ether, payable(borrower));
        vm.warp(block.timestamp + YEAR);
        uint256 debt = p.debtOf(borrower);
        vm.prank(borrower);
        p.repayFor{value: debt}(borrower);
        assertEq(p.debtOf(borrower), 0);
        assertEq(p.totalDebt(), 0);

        uint256 res = p.reserves();
        assertGt(res, 0);
        assertApproxEqAbs(res, (debt - 8 ether) * 15 / 100, 2);
        // Reserve is protected cash.
        assertEq(p.cash(), p.heldWeth() - res);

        address payable treasury = payable(makeAddr("treasury"));
        vm.prank(owner);
        vm.expectRevert(InkVaultPool.InsufficientCash.selector);
        p.withdrawReserves(res + 1, treasury);
        vm.prank(owner);
        p.withdrawReserves(res, treasury);
        assertEq(treasury.balance, res);
        assertEq(p.reserves(), 0);

        // The lender can take everything else out.
        uint256 shares = p.sharesOf(lender);
        vm.prank(lender);
        uint256 out = p.withdraw(shares, payable(lender));
        assertApproxEqAbs(out, 10 ether + (debt - 8 ether) * 85 / 100, 3);
        assertLe(p.heldWeth(), 3);
    }

    function test_reserveExceedsCash_cashIsZero() public {
        _deposit(lender, 1 ether);
        p.borrowFor(borrower, 1 ether, payable(borrower)); // 100% APR
        vm.warp(block.timestamp + YEAR);
        assertEq(p.cash(), 0);
        assertGt(p.reserves(), 0);
        assertEq(p.utilization(), 1e18);
        vm.prank(owner);
        vm.expectRevert(InkVaultPool.InsufficientCash.selector);
        p.withdrawReserves(1, payable(owner));
    }

    // ---------------------------------------------------------------- repay

    function test_repayFor_thirdPartyWithRefund() public {
        _deposit(lender, 10 ether);
        p.borrowFor(borrower, 1 ether, payable(borrower));
        vm.warp(block.timestamp + 10 days);
        uint256 debt = p.debtOf(borrower);

        uint256 balBefore = bob.balance;
        vm.expectEmit(address(p));
        emit IInkVaultPool.Repay(bob, borrower, debt);
        vm.prank(bob);
        uint256 repaid = p.repayFor{value: 2 ether}(borrower);
        assertEq(repaid, debt);
        assertEq(bob.balance, balBefore - debt);
        assertEq(p.debtOf(borrower), 0);
    }

    function test_repayFor_partial() public {
        _deposit(lender, 10 ether);
        p.borrowFor(borrower, 1 ether, payable(borrower));
        vm.prank(bob);
        uint256 repaid = p.repayFor{value: 0.4 ether}(borrower);
        assertEq(repaid, 0.4 ether);
        assertApproxEqAbs(p.debtOf(borrower), 0.6 ether, 1);
        assertGe(p.debtOf(borrower), 0.6 ether);
    }

    function test_repayFor_noDebtReverts() public {
        vm.prank(bob);
        vm.expectRevert(InkVaultPool.NoDebt.selector);
        p.repayFor{value: 1 ether}(borrower);
    }

    function test_repayWithWETH() public {
        _deposit(lender, 10 ether);
        p.borrowFor(borrower, 1 ether, payable(borrower));
        vm.startPrank(bob);
        weth.deposit{value: 2 ether}();
        weth.approve(address(p), 2 ether);
        uint256 repaid = p.repayWithWETH(borrower, 2 ether);
        vm.stopPrank();
        assertEq(repaid, 1 ether);
        assertEq(weth.balanceOf(bob), 1 ether);
        assertEq(p.debtOf(borrower), 0);
        assertEq(p.cash(), 10 ether);
    }

    /// The protocol's earnings pay for a loss before lenders lose anything.
    function test_writeOff_reservesTakeTheFirstLoss() public {
        address second = makeAddr("second borrower");
        _deposit(lender, 2 ether);
        p.borrowFor(borrower, 1 ether, payable(borrower));
        p.borrowFor(second, 1 ether, payable(second));
        skip(365 days); // everything is lent out: 100% a year
        p.accrue();
        assertApproxEqAbs(p.totalDebt(), 4 ether, 0.01 ether);
        assertApproxEqAbs(p.reserves(), 0.3 ether, 0.01 ether);

        // A loss smaller than the reserves costs lenders nothing.
        uint256 assets = p.totalAssets();
        uint256 reserves = p.reserves();
        p.writeOff(borrower, 0.1 ether);
        assertApproxEqAbs(p.reserves(), reserves - 0.1 ether, 10);
        assertApproxEqAbs(p.totalAssets(), assets, 10);

        // A larger one takes all the reserves first, then falls on the lenders.
        uint256 left = p.debtOf(borrower);
        p.writeOff(borrower, left);
        assertEq(p.reserves(), 0);
        assertApproxEqAbs(p.totalAssets(), assets - (left - (reserves - 0.1 ether)), 10);
    }

    function test_writeOff_lossSharedByLenders() public {
        _deposit(lender, 6 ether);
        _deposit(lender2, 4 ether);
        p.borrowFor(borrower, 5 ether, payable(borrower));
        p.writeOff(borrower, 10 ether); // capped at the debt
        assertEq(p.debtOf(borrower), 0);
        assertEq(p.totalAssets(), 5 ether);
        assertApproxEqAbs(p.convertToAssets(p.sharesOf(lender)), 3 ether, 1);
        assertApproxEqAbs(p.convertToAssets(p.sharesOf(lender2)), 2 ether, 1);
        vm.expectRevert(InkVaultPool.NoDebt.selector);
        p.writeOff(borrower, 1);
    }

    // ---------------------------------------------------------------- fuzz

    // ---- Deposit cap ----

    function test_depositCap() public {
        assertEq(deployPool(owner, address(0)).depositCap(), 10 ether);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(this)));
        pool.setDepositCap(1);

        uint256 assets = pool.totalAssets();
        vm.prank(owner);
        pool.setDepositCap(assets + 1 ether);
        vm.startPrank(lender);
        vm.expectRevert(InkVaultPool.ExceedsDepositCap.selector);
        pool.deposit{value: 1 ether + 1}();
        uint256 shares = pool.deposit{value: 1 ether}();
        vm.expectRevert(InkVaultPool.ExceedsDepositCap.selector);
        pool.deposit{value: 1}();
        vm.stopPrank();

        // A cap below the current assets never blocks withdrawals.
        vm.prank(owner);
        pool.setDepositCap(0);
        vm.prank(lender);
        assertApproxEqAbs(pool.withdraw(shares, payable(lender)), 1 ether, 1);
    }

    // ---- Input guards ----

    function test_inputGuards() public {
        vm.expectRevert(InkVaultPool.ZeroAmount.selector);
        pool.repayFor{value: 0}(alice);
        vm.expectRevert(InkVaultPool.ZeroAmount.selector);
        pool.repayWithWETH(alice, 0);
        vm.expectRevert(InkVaultPool.NoDebt.selector);
        pool.repayWithWETH(alice, 1);
        vm.expectRevert(InkVaultPool.ZeroAddress.selector);
        pool.withdraw(0 + 1, payable(address(0)));

        address v = pool.vault();
        vm.startPrank(v);
        vm.expectRevert(InkVaultPool.ZeroAmount.selector);
        pool.borrowFor(alice, 0, payable(alice));
        vm.expectRevert(InkVaultPool.ZeroAddress.selector);
        pool.borrowFor(address(0), 1, payable(alice));
        vm.expectRevert(InkVaultPool.ZeroAmount.selector);
        pool.writeOff(alice, 0);
        vm.expectRevert(InkVaultPool.NoDebt.selector);
        pool.writeOff(alice, 1);
        vm.stopPrank();
    }

    function testFuzz_depositWithdraw_noProfit(uint256 a, uint256 b) public {
        a = bound(a, 1, 500 ether);
        b = bound(b, 1, 500 ether);
        _deposit(lender, a);
        uint256 sb = _deposit(lender2, b);
        vm.prank(lender2);
        uint256 out = p.withdraw(sb, payable(lender2));
        assertLe(out, b);
        assertApproxEqAbs(out, b, 1);
        // The first lender is not diluted.
        assertGe(p.totalAssets(), a);
    }

    function testFuzz_shareMath_roundsInPoolsFavour(uint256 dep, uint256 borrowAmt, uint256 dt, uint256 assets) public {
        dep = bound(dep, 1 ether, 500 ether);
        borrowAmt = bound(borrowAmt, 1, dep);
        dt = bound(dt, 0, 5 * YEAR);
        assets = bound(assets, 0, 1_000 ether);
        _deposit(lender, dep);
        p.borrowFor(borrower, borrowAmt, payable(borrower));
        vm.warp(block.timestamp + dt);
        uint256 shares = p.convertToShares(assets);
        assertLe(p.convertToAssets(shares), assets);
    }

    function testFuzz_accrual_invariants(uint256 dep, uint256 b1, uint256 b2, uint256 dt1, uint256 dt2) public {
        dep = bound(dep, 1 ether, 500 ether);
        b1 = bound(b1, 1, dep / 2);
        b2 = bound(b2, 1, dep / 2);
        dt1 = bound(dt1, 0, 3 * YEAR);
        dt2 = bound(dt2, 0, 3 * YEAR);
        _deposit(lender, dep);
        p.borrowFor(borrower, b1, payable(borrower));
        p.borrowFor(alice, b2, payable(alice));

        uint256 assets0 = p.totalAssets();
        vm.warp(block.timestamp + dt1);
        p.accrue();
        uint256 d1 = p.debtOf(borrower);
        uint256 d2 = p.debtOf(alice);
        uint256 total = p.totalDebt();
        assertGe(d1, b1);
        assertGe(d2, b2);
        // Sum of individually rounded-up debts is within 2 wei of the total.
        assertApproxEqAbs(d1 + d2, total, 2);
        // Reserve never exceeds the reserve factor share of the interest (+ rounding).
        assertLe(p.reserves(), (total - b1 - b2 + 2) * 1_500 / 10_000 + 1);
        // Lenders never lose from accrual.
        assertGe(p.totalAssets() + 1, assets0);

        // Monotonic in time; view == state.
        vm.warp(block.timestamp + dt2);
        uint256 v = p.debtOf(borrower);
        assertGe(v, d1);
        p.accrue();
        assertEq(p.debtOf(borrower), v);
        assertEq(p.totalAssets(), p.heldWeth() + p.totalDebt() - p.reserves());
    }

    function testFuzz_accrual_splitEqualsWhole(uint256 dt) public {
        // Accruing once over dt vs twice over dt/2 differs only by compounding (twice >= once).
        dt = bound(dt, 2, 2 * YEAR);
        _deposit(lender, 10 ether);
        p.borrowFor(borrower, 5 ether, payable(borrower));
        uint256 snap = vm.snapshotState();
        vm.warp(block.timestamp + dt);
        uint256 once = p.debtOf(borrower);
        vm.revertToState(snap);
        vm.warp(block.timestamp + dt / 2);
        p.accrue();
        vm.warp(block.timestamp + dt - dt / 2);
        uint256 twice = p.debtOf(borrower);
        assertGe(twice + 1, once);
        // Compounding at ≤ 50% APR over ≤ 2 years stays within a few percent.
        assertApproxEqRel(twice, once, 0.1e18);
    }

    function testFuzz_repay_neverOverpays(uint256 amt, uint256 pay, uint256 dt) public {
        amt = bound(amt, 1, 10 ether);
        pay = bound(pay, 1 gwei, 20 ether);
        dt = bound(dt, 0, YEAR);
        _deposit(lender, 10 ether);
        p.borrowFor(borrower, amt, payable(borrower));
        vm.warp(block.timestamp + dt);
        uint256 debt = p.debtOf(borrower);
        uint256 before = bob.balance;
        vm.deal(bob, before + pay);
        vm.prank(bob);
        uint256 repaid = p.repayFor{value: pay}(borrower);
        assertEq(repaid, pay < debt ? pay : debt);
        assertEq(bob.balance, before + pay - repaid);
        // Partial repayments round in the pool's favour by at most 2 wei.
        assertGe(p.debtOf(borrower), debt - repaid);
        assertApproxEqAbs(p.debtOf(borrower), debt - repaid, 2);
    }
}
