// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/Test.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {RiskForkBase} from "./RiskForkBase.sol";
import {DeployAll} from "../../script/DeployAll.s.sol";
import {InkVaultCollateral} from "../../src/InkVaultCollateral.sol";
import {InkVaultLiquidator} from "../../src/InkVaultLiquidator.sol";
import {InkAddresses as A} from "../../src/libraries/InkAddresses.sol";

interface IHookFees {
    struct Rates {
        uint16 nft;
        uint16 lp;
        uint16[] custom;
    }

    function updateFees(bytes32 id, Rates calldata rates) external;
}

/// @notice Regression tests for the 2026-12 review finding: pushing the spot down, liquidating healthy
/// borrowers in the same transaction and buying back cheaper used to be profitable.
contract LiquidationAttackTest is RiskForkBase {
    address constant SAFE = address(0x5AFE);
    address constant LENDER = address(0x1E4D);
    uint256 constant VICTIMS = 7;
    uint256 constant COLLATERAL = 0.87e18;

    DeployAll.Deployed d;
    address[] victims;

    function setUp() public {
        _fork();
        for (uint256 i; i < VICTIMS; i++) {
            victims.push(address(uint160(0xA11CE000 + i)));
        }
        DeployAll script = new DeployAll();
        d = script.deployAll(address(script), SAFE, victims);

        vm.startPrank(SAFE);
        d.pool.acceptOwnership();
        d.vault.acceptOwnership();
        d.pool.setDepositCap(10 ether);
        d.vault.setCollateralPaused(false);
        d.vault.setBorrowPaused(false);
        vm.stopPrank();

        vm.deal(LENDER, 10 ether);
        vm.prank(LENDER);
        d.pool.deposit{value: 10 ether}();

        for (uint256 i; i < 31; i++) {
            vm.warp(block.timestamp + 60);
            d.oracle.poke();
        }

        for (uint256 i; i < VICTIMS; i++) {
            vm.prank(HOLDER);
            WIRED.transfer(victims[i], COLLATERAL);
            vm.startPrank(victims[i]);
            WIRED.approve(address(d.vault), COLLATERAL);
            d.vault.depositCollateral(COLLATERAL);
            d.vault.borrow(0.7 ether);
            vm.stopPrank();
        }
    }

    function _anyLiquidatable() internal view returns (bool) {
        for (uint256 i; i < VICTIMS; i++) {
            if (d.vault.isLiquidatable(victims[i])) return true;
        }
        return false;
    }

    function _keeper(uint256 minutes_) internal {
        for (uint256 i; i < minutes_; i++) {
            vm.warp(block.timestamp + 60);
            d.oracle.poke();
        }
    }

    /// @dev Dump, try to liquidate everybody, buy back: all in one block.
    function _atomicAttack(uint256 inventory) internal {
        uint256 lenderBefore = d.pool.totalAssets();
        uint256 held = WIRED.balanceOf(address(trader)) + inventory;
        uint256 proceeds = _pushDown(inventory);
        for (uint256 i; i < VICTIMS; i++) {
            assertFalse(d.vault.isLiquidatable(victims[i]));
            vm.expectRevert(InkVaultCollateral.NotLiquidatable.selector);
            d.vault.liquidate(victims[i], 0);
        }
        trader.buyWired(proceeds);
        assertLt(WIRED.balanceOf(address(trader)), held, "attacker only loses fees");
        assertGe(d.pool.totalAssets(), lenderBefore);
    }

    /// Before the fix: 1.85 WIRED + 0.245 ETH of profit.
    function test_atomicDump7() public {
        _atomicAttack(7e18);
    }

    /// Before the fix: 3.26 WIRED of profit and 0.69 ETH of bad debt for lenders.
    function test_atomicDump20() public {
        _atomicAttack(20e18);
    }

    function testFuzz_atomicDump(uint256 inventory) public {
        _atomicAttack(bound(inventory, 0.01e18, 500e18));
    }

    /// The attacker records the crashed spot, unwinds, and the keeper is down so it stays the newest.
    function test_poisonedObservationWithKeeperDown() public {
        vm.warp(block.timestamp + 60);
        uint256 proceeds = _pushDown(20e18);
        d.oracle.poke();
        trader.buyWired(proceeds);
        vm.warp(block.timestamp + 9 minutes); // still fresh, so only the price protects the borrowers
        _atomicAttack(20e18);
    }

    // ---- Keeper outage (second review finding) ----
    // The attacker records -10% four times, a minute apart, waits for that to fill the TWAP window, then dumps,
    // liquidates and buys back. It paid when one poke after a long gap made the TWAP look trustworthy.

    /// @dev Buys until the trader holds `inventory` WIRED again. Returns the WETH spent.
    function _buyBackTo(uint256 inventory) internal returns (uint256 spent) {
        uint256 hi = 30 ether;
        uint256 lo;
        deal(A.WETH, address(trader), hi);
        for (uint256 i; i < 30; i++) {
            uint256 mid = (lo + hi) / 2;
            uint256 snap = vm.snapshotState();
            trader.buyWired(mid);
            bool enough = WIRED.balanceOf(address(trader)) >= inventory;
            vm.revertToState(snap);
            if (enough) hi = mid;
            else lo = mid;
        }
        trader.buyWired(hi);
        return hi;
    }

    /// @dev One dump + poke + buy back. Returns what it cost.
    function _recordLow(uint256 dump) internal returns (uint256) {
        uint256 inventory = WIRED.balanceOf(address(trader));
        uint256 proceeds = trader.sellWired(dump);
        d.oracle.poke();
        return _buyBackTo(inventory) - proceeds;
    }

    function _recordFourLows() internal returns (uint256 cost) {
        deal(A.WIRED, address(trader), 30e18);
        uint256[4] memory dumps = [uint256(1.7e18), 3.4e18, 5.2e18, 7.2e18];
        for (uint256 i; i < dumps.length; i++) {
            vm.warp(block.timestamp + 60);
            cost += _recordLow(dumps[i]);
        }
    }

    /// @dev Final dump, liquidate all, buy back. Returns liquidations and the profit net of `cost`.
    function _cashOut(uint256 dump, uint256 cost) internal returns (uint256 liquidated, int256 profit) {
        uint256 inventory = WIRED.balanceOf(address(trader));
        uint256 ethBefore = address(this).balance;
        uint256 proceeds = dump == 0 ? 0 : trader.sellWired(dump);
        for (uint256 i; i < VICTIMS; i++) {
            try d.vault.liquidate(victims[i], 0) {
                liquidated++;
            } catch {}
        }
        uint256 spent = dump == 0 ? 0 : _buyBackTo(inventory);
        profit = int256(proceeds + address(this).balance - ethBefore) - int256(spent + cost);
    }

    /// Before the fix: 7 healthy borrowers liquidated and 1.45 ETH of profit.
    function test_outageAttack() public {
        uint256 cost = _recordFourLows();
        vm.warp(block.timestamp + 30 minutes);
        (uint256 liquidated, int256 profit) = _cashOut(7.2e18, cost);
        assertEq(liquidated, 0);
        assertLt(profit, 0);
    }

    /// The attacker also pays to keep the observations going, so there is no gap. It must not pay off.
    function test_outageAttackWithoutGaps() public {
        uint256 cost = _recordFourLows();
        for (uint256 i; i < 3; i++) {
            vm.warp(block.timestamp + 10 minutes);
            cost += _recordLow(7.2e18);
        }
        // The last dump is optional: try no dump, small ones and a deep one.
        uint256[6] memory dumps = [uint256(0), 3e18, 5e18, 7.2e18, 9e18, 11e18];
        for (uint256 i; i < dumps.length; i++) {
            uint256 snap = vm.snapshotState();
            (uint256 liquidated, int256 profit) = _cashOut(dumps[i], cost);
            console2.log("last dump, liquidated", dumps[i], liquidated);
            console2.log("  attacker profit (wei)", profit);
            assertLt(profit, 0);
            vm.revertToState(snap);
        }
    }

    function test_noBorrowOrLiquidationRightAfterAnOutage() public {
        vm.warp(block.timestamp + 10 minutes + 1);
        vm.prank(victims[0]);
        vm.expectRevert(InkVaultCollateral.OracleUnsafe.selector);
        d.vault.borrow(0.01 ether);
        vm.expectRevert(InkVaultCollateral.OracleUnsafe.selector);
        d.vault.liquidate(victims[0], 0);
        _keeper(31);
        (, bool safe) = d.oracle.price();
        assertTrue(safe);
    }

    // ---- Pump (external review finding): with max(spot, twap) a borrower could buy WIRED to hide from liquidation ----

    function test_pumpDoesNotBlockLiquidation() public {
        _pushDown(7e18);
        _keeper(31);
        assertTrue(d.vault.isLiquidatable(victims[0]));
        uint256 lenderBefore = d.pool.totalAssets();

        uint256[3] memory pumps = [uint256(2 ether), 5 ether, 15 ether];
        for (uint256 i; i < pumps.length; i++) {
            uint256 snap = vm.snapshotState();
            _pushUp(pumps[i]);
            assertTrue(d.vault.isLiquidatable(victims[0]));
            d.vault.liquidate(victims[0], 0);
            assertEq(d.pool.debtOf(victims[0]), 0);
            assertGe(d.pool.totalAssets(), lenderBefore);
            vm.revertToState(snap);
        }
    }

    /// The pool's creator can raise the hook fee from 3% to 10% at any time.
    function test_hookFeeJumpLiquidatesNobody() public {
        _pushDown(4.9e18);
        _keeper(35);
        (uint256 before,) = d.oracle.liquidationPrice();
        (uint256 lendingBefore,) = d.oracle.price();
        vm.prank(0xA9b425E86652Fef1300bf6767F8291Cd3b11d39B);
        IHookFees(A.WIRED_POOL_HOOKS).updateFees(A.WIRED_POOL_ID, IHookFees.Rates(900, 0, new uint16[](0)));
        (uint256 afterwards,) = d.oracle.liquidationPrice();
        (uint256 lendingAfter,) = d.oracle.price();
        assertEq(afterwards, before);
        assertLt(lendingAfter, lendingBefore, "new loans do see the higher fee");
        assertFalse(_anyLiquidatable());
    }

    /// Holding the price down for real is the only way left. Record how long it takes.
    function test_sustainedCrashStillLiquidates() public {
        _pushDown(7e18);
        uint256 minutes_;
        while (!_anyLiquidatable()) {
            _keeper(1);
            minutes_++;
            assertLt(minutes_, 60);
        }
        console2.log("minutes until liquidatable after a 7 WIRED dump", minutes_);
        assertGt(minutes_, 15);

        uint256 lenderBefore = d.pool.totalAssets();
        for (uint256 i; i < VICTIMS; i++) {
            if (!d.vault.isLiquidatable(victims[i])) continue;
            uint256 minOut = d.liquidator.quoteSell(COLLATERAL) * 99 / 100;
            d.vault.liquidate(victims[i], minOut);
            assertEq(d.pool.debtOf(victims[i]), 0);
        }
        assertGe(d.pool.totalAssets(), lenderBefore, "lenders whole");
    }

    /// The slow side of the design: in a deep crash the sale floor holds liquidations back until the TWAP
    /// is close to the spot. They must still go through without any admin action.
    function test_deepCrashEventuallyLiquidates() public {
        _pushDown(20e18);
        uint256 lenderBefore = d.pool.totalAssets();
        uint256 minutes_;
        uint256 liquidated;
        while (liquidated < VICTIMS && minutes_ < 120) {
            _keeper(1);
            minutes_++;
            for (uint256 i; i < VICTIMS; i++) {
                if (!d.vault.isLiquidatable(victims[i])) continue;
                try d.vault.liquidate(victims[i], 0) {
                    if (liquidated++ == 0) console2.log("first liquidation after minutes", minutes_);
                } catch {}
            }
        }
        console2.log("all liquidated after minutes", minutes_);
        console2.log("spot after (net)", d.oracle.spotPrice());
        console2.log("lenders' loss (wei)", lenderBefore - Math.min(lenderBefore, d.pool.totalAssets()));
        assertEq(liquidated, VICTIMS);
    }

    /// A caller cannot dump the pool around a legitimate liquidation: the sale floor reverts it.
    function test_sandwichHitsSaleFloor() public {
        _pushDown(7e18);
        _keeper(31);
        assertTrue(d.vault.isLiquidatable(victims[0]));
        _pushDown(10e18);
        vm.expectPartialRevert(InkVaultLiquidator.Slippage.selector);
        d.vault.liquidate(victims[0], 0);
    }

    receive() external payable {}
}
