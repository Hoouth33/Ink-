// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/Test.sol";
import {QuotronBase} from "./QuotronBase.sol";

/// @notice Finds how much total debt stays unprofitable to attack. Nobody else trades during the attacks, which is
/// the best case for the attacker.
contract QuotronAttacksTest is QuotronBase {
    uint256 attackMinutes;
    bool liquidated;
    address constant VICTIM = address(0xB0B000);

    function _loan(uint256 debt) internal {
        _fork();
        _open(10 ether);
        vm.startPrank(SAFE);
        d.vault.setWalletDebtCap(debt);
        d.vault.setGlobalDebtCap(debt);
        vm.stopPrank();
        (uint256 price,) = d.oracle.price();
        _borrow(VICTIM, debt * 1e18 * 10_000 / (price * 3500) * 1003 / 1000, debt);
    }

    /// @dev Cheapest way to get `want` QUOTRON back.
    function _buyBack(uint256 want) internal returns (uint256 spent) {
        uint256 lo;
        spent = 300 ether;
        for (uint256 i; i < 32; i++) {
            uint256 mid = (lo + spent) / 2;
            uint256 snap = vm.snapshotState();
            uint256 got = _pump(mid);
            vm.revertToState(snap);
            if (got >= want) spent = mid;
            else lo = mid;
        }
        _pump(spent);
    }

    /// @dev Sell, let the honest keeper record the low price, liquidate, buy back.
    function _hold(uint256 dump) internal returns (int256 profit, int256 lenders) {
        uint256 assets = d.pool.totalAssets();
        uint256 before = address(this).balance;
        uint256 proceeds = _dump(dump);
        while (!liquidated && attackMinutes < 60) {
            _keeper(1);
            attackMinutes++;
            if (d.vault.isLiquidatable(VICTIM)) {
                try d.vault.liquidate(VICTIM, 0) {
                    liquidated = true;
                } catch {}
            }
        }
        profit = int256(proceeds + address(this).balance - before) - int256(_buyBack(dump));
        lenders = int256(d.pool.totalAssets()) - int256(assets);
    }

    function _bestHold() internal returns (int256 best, int256 worstLenders) {
        uint256[9] memory dumps = [uint256(0.25e18), 1e18, 2.5e18, 5e18, 6.5e18, 8e18, 11e18, 17e18, 30e18];
        best = type(int256).min;
        for (uint256 i; i < dumps.length; i++) {
            uint256 snap = vm.snapshotState();
            (int256 profit, int256 lenders) = _hold(dumps[i]);
            if (profit > best) best = profit;
            if (lenders < worstLenders) worstLenders = lenders;
            vm.revertToState(snap);
        }
    }

    function _report(uint256 debt) internal returns (int256 best) {
        _loan(debt);
        int256 lenders;
        (best, lenders) = _bestHold();
        console2.log("total debt (milli ETH)", debt / 1e15);
        console2.log("   best attacker profit (milli ETH)", best / 1e15);
        console2.log("   lenders' worst change (milli ETH)", lenders / 1e15);
    }

    function test_hold_300() public {
        assertLt(_report(0.3 ether), 0);
    }

    function test_hold_500() public {
        assertLt(_report(0.5 ether), 0);
    }

    function test_hold_700() public {
        assertLt(_report(0.7 ether), 0);
    }

    /// From about 1 ETH of loans the attack starts to pay: do not raise the cap to it.
    function test_hold_1000() public {
        _report(1 ether);
    }

    function test_hold_2000() public {
        _report(2 ether);
    }

    /// The price has already fallen, so the loan sits close to the limit: the cheapest moment to attack.
    function _afterDrop(uint256 debt) internal {
        _loan(debt);
        uint256 step = 0.5e18;
        while (d.vault.ltvOf(VICTIM) < 4500) {
            _dump(step);
            _keeper(35);
        }
        console2.log("total debt (milli), LTV", debt / 1e15, d.vault.ltvOf(VICTIM));
        assertFalse(d.vault.isLiquidatable(VICTIM));
        (int256 best,) = _bestHold();
        console2.log("   after a drop, best profit (milli ETH)", best / 1e15);
        assertLt(best, 0);
    }

    function test_drop_300() public {
        _afterDrop(0.3 ether);
    }

    function test_drop_500() public {
        _afterDrop(0.5 ether);
    }

    function test_drop_700() public {
        _afterDrop(0.7 ether);
    }

    /// A loan already a hair under the limit can be tipped over with a tiny sale. It pays a little, from the borrower;
    /// what matters is that it stays little and lenders are whole.
    function test_nearTheLimitTheGainIsSmall() public {
        _loan(0.7 ether);
        while (d.vault.ltvOf(VICTIM) < 4500) {
            _dump(0.5e18);
            _keeper(35);
        }
        while (d.vault.ltvOf(VICTIM) < 4940) {
            _dump(0.05e18);
            _keeper(35);
        }
        assertFalse(d.vault.isLiquidatable(VICTIM));
        (int256 profit, int256 lenders) = _hold(0.25e18);
        console2.log("profit (milli ETH)", profit / 1e15);
        assertLt(profit, 0.035 ether);
        assertGe(lenders, 0);
    }

    /// Hold a pump for 45 minutes, borrow the whole cap against it, sell the rest and never repay.
    function test_pumpAndRun() public {
        _fork();
        _open(10 ether);
        uint256 cap = 0.7 ether;
        uint256[6] memory amounts = [uint256(10 ether), 25 ether, 50 ether, 80 ether, 120 ether, 200 ether];
        for (uint256 i; i < amounts.length; i++) {
            uint256 snap = vm.snapshotState();
            uint256 got = _pump(amounts[i]);
            _keeper(45);
            (uint256 price, bool safe) = d.oracle.price();
            uint256 used;
            if (safe) {
                used = cap * 1e18 * 10_000 / (price * 3500) * 1003 / 1000;
                vm.prank(address(trader));
                Q.transfer(VICTIM, used);
                vm.startPrank(VICTIM);
                Q.approve(address(d.vault), used);
                d.vault.depositCollateral(used);
                d.vault.borrow(cap);
                vm.stopPrank();
            }
            int256 profit = int256(trader.sell(got - used) + (safe ? cap : 0)) - int256(amounts[i]);
            console2.log("pump (ETH), borrowed", amounts[i] / 1e18, safe);
            console2.log("   attacker profit (milli ETH)", profit / 1e15);
            assertLt(profit, 0);
            vm.revertToState(snap);
        }
    }

    receive() external payable {}
}
