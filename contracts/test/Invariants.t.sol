// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Test} from "forge-std/Test.sol";
import {BaseTest} from "./Base.t.sol";
import {InkVaultPool} from "../src/InkVaultPool.sol";
import {InkVaultCollateral} from "../src/InkVaultCollateral.sol";
import {MockOracle, MockLiquidator, MockWIRED} from "./mocks/Mocks.sol";

/// @dev Random users doing random things in random order, with prices and time moving.
contract Handler is Test {
    InkVaultPool immutable pool;
    InkVaultCollateral immutable vault;
    MockOracle immutable oracle;
    MockLiquidator immutable liquidator;
    address[] public users;
    mapping(bytes32 => uint256) public done;

    constructor(InkVaultPool p, InkVaultCollateral v, MockOracle o, MockLiquidator l, address[] memory u) {
        (pool, vault, oracle, liquidator, users) = (p, v, o, l, u);
    }

    function _user(uint256 seed) internal view returns (address) {
        return users[seed % users.length];
    }

    /// @dev The pool rounds debt up when it opens it, so allow 2 wei.
    function _assertWithinMaxLtv(address u) internal view {
        assertLe(pool.debtOf(u), vault.collateralValue(u) * vault.maxLtvBps() / 10_000 + 2, "LTV over max");
    }

    function lend(uint256 seed, uint256 amount) external {
        address u = _user(seed);
        amount = bound(amount, 1, 5 ether);
        vm.deal(u, u.balance + amount);
        vm.prank(u);
        pool.deposit{value: amount}();
        done["lend"]++;
    }

    function leave(uint256 seed, uint256 shares) external {
        address u = _user(seed);
        uint256 have = pool.sharesOf(u);
        if (have == 0) return;
        shares = bound(shares, 1, have);
        uint256 out = pool.convertToAssets(shares);
        if (out == 0 || out > pool.cash()) return;
        vm.prank(u);
        pool.withdraw(shares, payable(u));
        done["leave"]++;
    }

    function addCollateral(uint256 seed, uint256 amount) external {
        address u = _user(seed);
        amount = bound(amount, 1, 1e18);
        if (MockWIRED(address(vault.WIRED())).balanceOf(u) < amount) return;
        vm.prank(u);
        vault.depositCollateral(amount);
        done["addCollateral"]++;
    }

    function removeCollateral(uint256 seed, uint256 amount) external {
        address u = _user(seed);
        uint256 have = vault.collateralOf(u);
        if (have == 0) return;
        vm.prank(u);
        try vault.withdrawCollateral(bound(amount, 1, have), u) {
            done["removeCollateral"]++;
            _assertWithinMaxLtv(u);
        } catch {}
    }

    function borrow(uint256 seed, uint256 amount) external {
        address u = _user(seed);
        uint256 max = vault.maxBorrow(u);
        if (max == 0) return;
        amount = bound(amount, Math.min(vault.MIN_DEBT(), max), max);
        vm.prank(u);
        vault.borrow(amount);
        _assertWithinMaxLtv(u);
        assertLe(pool.totalDebt(), vault.globalDebtCap(), "borrow broke the global cap");
        done["borrow"]++;
    }

    function repay(uint256 seed, uint256 payer, uint256 amount) external {
        address u = _user(seed);
        if (pool.debtOf(u) == 0) return;
        address p = _user(payer);
        amount = bound(amount, 1 gwei, 1 ether);
        vm.deal(p, p.balance + amount);
        vm.prank(p);
        pool.repayFor{value: amount}(u);
        done["repay"]++;
    }

    function liquidate(uint256 seed, uint256 saleBps) external {
        address u = _user(seed);
        if (!vault.isLiquidatable(u)) return;
        (uint256 px,) = oracle.liquidationPrice();
        liquidator.setRate(px * bound(saleBps, 7_001, 10_000) / 10_000 + 1);
        vm.prank(address(0xBEEF));
        try vault.liquidate(u, 0) {
            assertEq(pool.debtOf(u), 0);
            assertEq(vault.collateralOf(u), 0);
            done["liquidate"]++;
        } catch {}
    }

    function liquidatePartial(uint256 seed, uint256 saleBps) external {
        address u = _user(seed);
        if (!vault.isLiquidatable(u)) return;
        (uint256 px,) = oracle.liquidationPrice();
        liquidator.setRate(px * bound(saleBps, 4_001, 10_000) / 10_000 + 1);
        uint256 collBefore = vault.collateralOf(u);
        uint256 debtBefore = pool.debtOf(u);
        vm.prank(address(0xBEEF));
        try vault.liquidatePartial(u, 0) {
            assertLt(vault.collateralOf(u), collBefore, "partial sold nothing");
            assertLe(pool.debtOf(u), debtBefore, "partial raised the debt");
            done["liquidatePartial"]++;
        } catch {}
    }

    function movePrice(uint256 px) external {
        oracle.set(bound(px, 0.3e18, 5e18), true);
    }

    function pass(uint256 dt) external {
        vm.warp(block.timestamp + bound(dt, 1, 30 days));
    }
}

/// @notice The books must balance after any sequence of actions.
contract InvariantTest is BaseTest {
    Handler handler;
    address[] users;

    function setUp() public override {
        super.setUp();
        users.push(alice);
        users.push(bob);
        users.push(carol);
        lend(10 ether);
        handler = new Handler(pool, vault, oracle, liquidator, users);
        targetContract(address(handler));
    }

    /// The WETH and WIRED really held match the books exactly.
    function invariant_balancesMatchBooks() public view {
        assertEq(weth.balanceOf(address(pool)), pool.heldWeth());
        assertEq(address(pool).balance, 0);
        assertEq(wired.balanceOf(address(vault)), vault.totalCollateral());
        assertEq(weth.balanceOf(address(vault)), 0);
        assertEq(address(vault).balance, 0);
    }

    function invariant_sumsMatchTotals() public view {
        uint256 shares = pool.sharesOf(lender);
        uint256 debt;
        uint256 coll;
        for (uint256 i; i < users.length; i++) {
            shares += pool.sharesOf(users[i]);
            debt += pool.debtOf(users[i]);
            coll += vault.collateralOf(users[i]);
        }
        assertEq(shares, pool.totalShares());
        assertEq(coll, vault.totalCollateral());
        assertApproxEqAbs(debt, pool.totalDebt(), users.length); // each debt rounds up by at most 1 wei
    }

    /// Guards against a handler that silently does nothing.
    function test_handlerReachesEveryAction() public {
        handler.addCollateral(0, 1e18);
        oracle.set(PRICE, true);
        handler.borrow(0, 0.7 ether);
        handler.repay(0, 1, 0.01 ether);
        handler.lend(1, 1 ether);
        handler.leave(1, 1e18);
        handler.removeCollateral(0, 1);
        handler.movePrice(0.3e18);
        handler.liquidatePartial(0, 9_000);
        handler.liquidate(0, 9_000);
        bytes32[8] memory names = [
            bytes32("addCollateral"),
            "borrow",
            "repay",
            "lend",
            "leave",
            "removeCollateral",
            "liquidate",
            "liquidatePartial"
        ];
        for (uint256 i; i < names.length; i++) {
            assertEq(handler.done(names[i]), 1, string(abi.encodePacked(names[i])));
        }
    }

    /// Nobody can redeem more than the pool owns.
    function invariant_sharesAreBacked() public view {
        assertLe(pool.convertToAssets(pool.totalShares()), pool.totalAssets());
    }
}
