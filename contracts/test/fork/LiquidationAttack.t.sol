// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/Test.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {RiskForkBase} from "./RiskForkBase.sol";
import {DeployAll} from "../../script/DeployAll.s.sol";
import {InkwellVault} from "../../src/InkwellVault.sol";
import {InkwellLiquidator} from "../../src/InkwellLiquidator.sol";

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
            vm.expectRevert(InkwellVault.NotLiquidatable.selector);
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
        vm.warp(block.timestamp + 50 minutes);
        _atomicAttack(20e18);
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
        vm.expectPartialRevert(InkwellLiquidator.Slippage.selector);
        d.vault.liquidate(victims[0], 0);
    }

    receive() external payable {}
}
