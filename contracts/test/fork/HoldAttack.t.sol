// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/Test.sol";
import {RiskForkBase} from "./RiskForkBase.sol";
import {DeployAll} from "../../script/DeployAll.s.sol";
import {InkAddresses as A} from "../../src/libraries/InkAddresses.sol";

/// @notice The attack that sets the launch debt cap: dump WIRED, let the honest keeper record the low price for
/// about 30 minutes, liquidate everybody into the bottom of the pool, buy the WIRED back cheaper.
/// It pays when the loans are worth more than the fees, so it is measured here with nobody buying the dip.
contract HoldAttackTest is RiskForkBase {
    address constant SAFE = address(0x5AFE);
    address constant LENDER = address(0x1E4D);

    DeployAll.Deployed d;
    uint256 loans;
    uint256 attackMinutes;
    uint256 liquidated;
    mapping(uint256 => bool) gone;

    function _borrower(uint256 i) internal pure returns (address) {
        return address(uint160(0xB0B000 + i));
    }

    function _keeper(uint256 minutes_) internal {
        for (uint256 i; i < minutes_; i++) {
            vm.warp(block.timestamp + 60);
            d.oracle.poke();
        }
    }

    /// @dev `count` loans of `each`, opened at the maximum LTV.
    function _open(uint256 count, uint256 each) internal {
        _fork();
        DeployAll script = new DeployAll();
        d = script.deployAll(address(script), SAFE, new address[](0));
        vm.startPrank(SAFE);
        d.pool.acceptOwnership();
        d.vault.acceptOwnership();
        d.pool.setDepositCap(10 ether);
        d.vault.setWhitelistEnabled(false);
        d.vault.setCollateralPaused(false);
        d.vault.setBorrowPaused(false);
        vm.stopPrank();
        vm.deal(LENDER, 10 ether);
        vm.prank(LENDER);
        d.pool.deposit{value: 10 ether}();
        _keeper(31);

        loans = count;
        (uint256 price,) = d.oracle.price();
        uint256 collateral = each * 1e18 * 10_000 / (price * 3500) * 1003 / 1000;
        for (uint256 i; i < count; i++) {
            vm.prank(HOLDER);
            WIRED.transfer(_borrower(i), collateral);
            vm.startPrank(_borrower(i));
            WIRED.approve(address(d.vault), collateral);
            d.vault.depositCollateral(collateral);
            d.vault.borrow(each);
            vm.stopPrank();
        }
    }

    /// @dev Cheapest way to get `want` WIRED back.
    function _buyBack(uint256 want) internal returns (uint256 spent) {
        uint256 held = WIRED.balanceOf(address(trader));
        uint256 lo;
        spent = 200 ether;
        deal(A.WETH, address(trader), spent);
        for (uint256 i; i < 34; i++) {
            uint256 mid = (lo + spent) / 2;
            uint256 snap = vm.snapshotState();
            trader.buyWired(mid);
            bool enough = WIRED.balanceOf(address(trader)) - held >= want;
            vm.revertToState(snap);
            if (enough) spent = mid;
            else lo = mid;
        }
        trader.buyWired(spent);
    }

    function _liquidateAll() internal {
        for (uint256 i; i < loans; i++) {
            if (gone[i] || !d.vault.isLiquidatable(_borrower(i))) continue;
            try d.vault.liquidate(_borrower(i), 0) {
                gone[i] = true;
                liquidated++;
            } catch {}
        }
    }

    function _attack(uint256 dump) internal returns (int256 profit) {
        uint256 lenders = d.pool.totalAssets();
        uint256 before = address(this).balance;
        uint256 proceeds = _pushDown(dump);
        while (liquidated < loans && attackMinutes < 60) {
            _keeper(1);
            attackMinutes++;
            _liquidateAll();
        }
        profit = int256(proceeds + address(this).balance - before) - int256(_buyBack(dump));
        console2.log("WIRED dumped (milli), minutes, liquidated", dump / 1e15, attackMinutes, liquidated);
        console2.log("  attacker profit (wei)", profit);
        console2.log("  lenders' change (wei)", int256(d.pool.totalAssets()) - int256(lenders));
    }

    /// @dev Best result over dumps from 1 to 24 WIRED.
    function _best() internal returns (int256 best) {
        uint256[8] memory dumps = [uint256(1e18), 2e18, 3e18, 5e18, 8e18, 12e18, 18e18, 24e18];
        best = type(int256).min;
        for (uint256 i; i < dumps.length; i++) {
            uint256 snap = vm.snapshotState();
            int256 profit = _attack(dumps[i]);
            if (profit > best) best = profit;
            vm.revertToState(snap);
        }
    }

    function test_launchCapDoesNotPay_oneLoan() public {
        _open(1, new DeployAll().LAUNCH_DEBT_CAP());
        assertLt(_best(), 0);
    }

    function test_launchCapDoesNotPay_manyLoans() public {
        _open(7, new DeployAll().LAUNCH_DEBT_CAP() / 7);
        assertLt(_best(), 0);
    }

    /// The price has already fallen by itself, so the loans sit close to the liquidation limit.
    function test_launchCap_afterNaturalDrop() public {
        _open(1, new DeployAll().LAUNCH_DEBT_CAP());
        _pushDown(4e18);
        _keeper(40);
        console2.log("LTV before the attack (bps)", d.vault.ltvOf(_borrower(0)));
        assertFalse(d.vault.isLiquidatable(_borrower(0)));
        console2.log("best attacker profit (wei)", _best());
    }

    receive() external payable {}
}
