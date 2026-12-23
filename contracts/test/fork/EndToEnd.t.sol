// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/Test.sol";
import {RiskForkBase} from "./RiskForkBase.sol";
import {DeployAll} from "../../script/DeployAll.s.sol";
import {InkAddresses as A} from "../../src/libraries/InkAddresses.sol";
import {InkVaultPool} from "../../src/InkVaultPool.sol";
import {InkVaultCollateral} from "../../src/InkVaultCollateral.sol";
import {InkVaultOracle} from "../../src/InkVaultOracle.sol";
import {InkVaultLiquidator} from "../../src/InkVaultLiquidator.sol";

/// @notice The whole protocol, deployed by the real deploy script, against real WIRED, WETH and the
/// real v4 pool at the pinned block. Covers: deploy + Safe handover, oracle warm-up, lend, borrow,
/// repay, withdraw, pause, a price crash, and a permissionless liquidation.
contract EndToEndTest is RiskForkBase {
    address constant SAFE = address(0x5AFE);
    address constant LENDER = address(0x1E4D);
    address constant KEEPER = address(0xBEEF);
    address constant STRANGER = address(0xCAFE);

    InkVaultPool pool;
    InkVaultCollateral vault;
    InkVaultOracle oracle;
    InkVaultLiquidator liquidator;

    function setUp() public {
        _fork();
        DeployAll script = new DeployAll();
        address[] memory wl = new address[](1);
        wl[0] = HOLDER;
        DeployAll.Deployed memory d = script.deployAll(address(script), SAFE, wl);
        (pool, vault, oracle, liquidator) = (d.pool, d.vault, d.oracle, d.liquidator);

        // Nothing works until the Safe takes over and opens it.
        assertEq(pool.depositCap(), 0);
        assertTrue(vault.borrowPaused());
        assertTrue(vault.collateralPaused());
        vm.startPrank(HOLDER);
        WIRED.approve(address(vault), 1e18);
        vm.expectRevert(InkVaultCollateral.CollateralPaused.selector);
        vault.depositCollateral(1e18);
        vm.expectRevert(InkVaultCollateral.BorrowPaused.selector);
        vault.borrow(0.1 ether);
        vm.stopPrank();
        vm.deal(LENDER, 1 ether);
        vm.prank(LENDER);
        vm.expectRevert(InkVaultPool.ExceedsDepositCap.selector);
        pool.deposit{value: 1 ether}();

        vm.startPrank(SAFE);
        pool.acceptOwnership();
        vault.acceptOwnership();
        oracle.acceptOwnership();
        liquidator.acceptOwnership();
        pool.setDepositCap(10 ether);
        vault.setCollateralPaused(false);
        vault.setBorrowPaused(false);
        vm.stopPrank();

        vm.deal(LENDER, 20 ether);
        vm.prank(LENDER);
        pool.deposit{value: 10 ether}();
    }

    /// Keeper pokes once a minute for `minutes_` minutes.
    function _warmOracle(uint256 minutes_) internal {
        for (uint256 i; i < minutes_; i++) {
            vm.warp(block.timestamp + 60);
            vm.roll(block.number + 30);
            oracle.poke();
        }
    }

    function _openPosition(uint256 collateral, uint256 borrowAmount) internal {
        vm.startPrank(HOLDER);
        WIRED.approve(address(vault), collateral);
        vault.depositCollateral(collateral);
        vault.borrow(borrowAmount);
        vm.stopPrank();
    }

    function test_handoverAndWiring() public view {
        assertEq(pool.owner(), SAFE);
        assertEq(vault.owner(), SAFE);
        assertEq(oracle.owner(), SAFE);
        assertEq(liquidator.owner(), SAFE);
        assertEq(liquidator.vault(), address(vault));
        assertTrue(WIRED.skipNFT(address(vault)));
        assertTrue(WIRED.skipNFT(address(liquidator)));
        assertTrue(vault.isWhitelisted(HOLDER));
        assertFalse(vault.isWhitelisted(STRANGER));
    }

    function test_borrowBlockedUntilOracleWarm() public {
        vm.startPrank(HOLDER);
        WIRED.approve(address(vault), 2e18);
        vault.depositCollateral(2e18);
        vm.expectRevert(InkVaultCollateral.OracleUnsafe.selector);
        vault.borrow(0.1 ether);
        vm.stopPrank();

        _warmOracle(31);
        (, bool safe) = oracle.price();
        assertTrue(safe);
        vm.prank(HOLDER);
        vault.borrow(0.1 ether);
    }

    function test_fullCycle_lendBorrowRepayWithdraw() public {
        _warmOracle(31);
        uint256 wiredBefore = WIRED.balanceOf(HOLDER);
        uint256 ethBefore = HOLDER.balance;

        _openPosition(2e18, 0.7 ether);
        assertEq(HOLDER.balance, ethBefore + 0.7 ether);
        assertEq(pool.debtOf(HOLDER), 0.7 ether);
        console2.log("LTV after borrow (bps)", vault.ltvOf(HOLDER));

        // Wallet cap holds.
        vm.prank(HOLDER);
        vm.expectRevert(InkVaultCollateral.ExceedsWalletCap.selector);
        vault.borrow(0.01 ether);

        // Strangers cannot borrow.
        vm.prank(STRANGER);
        vm.expectRevert(InkVaultCollateral.NotWhitelisted.selector);
        vault.borrow(0.01 ether);

        // A month passes; interest accrues.
        vm.warp(block.timestamp + 30 days);
        _warmOracle(31);
        uint256 debt = pool.debtOf(HOLDER);
        assertGt(debt, 0.7 ether);
        console2.log("debt after 30 days", debt);

        // A third party repays half, the borrower repays the rest with a buffer and gets the excess back.
        vm.deal(STRANGER, 1 ether);
        vm.prank(STRANGER);
        pool.repayFor{value: 0.35 ether}(HOLDER);
        vm.deal(HOLDER, HOLDER.balance + 1 ether);
        vm.prank(HOLDER);
        pool.repayFor{value: 1 ether}(HOLDER);
        assertEq(pool.debtOf(HOLDER), 0);

        vm.prank(HOLDER);
        vault.withdrawCollateral(2e18, HOLDER);
        assertEq(WIRED.balanceOf(HOLDER), wiredBefore);

        // Lender earned interest and can leave.
        uint256 shares = pool.sharesOf(LENDER);
        uint256 lenderEthBefore = LENDER.balance;
        vm.prank(LENDER);
        uint256 out = pool.withdraw(shares, payable(LENDER));
        assertGt(out, 10 ether);
        assertEq(LENDER.balance, lenderEthBefore + out);
        console2.log("lender got back", out);
    }

    function test_pauseStillAllowsRepayAndWithdraw() public {
        _warmOracle(31);
        _openPosition(2e18, 0.5 ether);

        vm.prank(SAFE);
        vault.setBorrowPaused(true);

        vm.prank(HOLDER);
        vm.expectRevert(InkVaultCollateral.BorrowPaused.selector);
        vault.borrow(0.1 ether);

        vm.deal(HOLDER, HOLDER.balance + 1 ether);
        vm.prank(HOLDER);
        pool.repayFor{value: 0.6 ether}(HOLDER);
        vm.prank(HOLDER);
        vault.withdrawCollateral(2e18, HOLDER);

        uint256 shares = pool.sharesOf(LENDER);
        vm.prank(LENDER);
        pool.withdraw(shares, payable(LENDER));
        assertEq(pool.sharesOf(LENDER), 0);
    }

    function test_crashThenLiquidation() public {
        _warmOracle(31);
        // Let this borrower go to the max LTV.
        vm.prank(SAFE);
        vault.setWalletDebtCap(5 ether);
        uint256 maxB = vault.maxBorrow(HOLDER);
        assertEq(maxB, 0); // no collateral yet

        vm.startPrank(HOLDER);
        WIRED.approve(address(vault), 3e18);
        vault.depositCollateral(3e18);
        maxB = vault.maxBorrow(HOLDER);
        vault.borrow(maxB);
        vm.stopPrank();
        uint256 debt = pool.debtOf(HOLDER);
        console2.log("borrowed at max LTV", debt);
        assertFalse(vault.isLiquidatable(HOLDER));

        // Crash: someone dumps 8 WIRED into the pool, then the keeper keeps poking.
        uint256 spotBefore = _grossSpot();
        _pushDown(8e18);
        console2.log("spot drop (bps)", _bpsDiff(_grossSpot(), spotBefore));
        _warmOracle(5);
        assertFalse(vault.isLiquidatable(HOLDER), "a 5 minute dip is not enough");
        _warmOracle(31);
        assertTrue(vault.isLiquidatable(HOLDER), "liquidatable once the TWAP confirms the crash");

        // Borrowing is frozen while the oracle is unsafe, but liquidation runs.
        uint256 quote = liquidator.quoteSell(3e18);
        uint256 keeperBefore = KEEPER.balance + WETH.balanceOf(KEEPER);
        uint256 holderEthBefore = HOLDER.balance + WETH.balanceOf(HOLDER);
        uint256 assetsBefore = pool.totalAssets();

        vm.prank(KEEPER);
        vault.liquidate(HOLDER, quote * 99 / 100);

        uint256 keeperGain = KEEPER.balance + WETH.balanceOf(KEEPER) - keeperBefore;
        uint256 holderSurplus = HOLDER.balance + WETH.balanceOf(HOLDER) - holderEthBefore;
        console2.log("sale proceeds (quote)", quote);
        console2.log("keeper reward", keeperGain);
        console2.log("borrower surplus", holderSurplus);

        assertEq(pool.debtOf(HOLDER), 0);
        assertEq(vault.collateralOf(HOLDER), 0);
        assertGt(keeperGain, 0);
        assertGe(pool.totalAssets(), assetsBefore, "lenders must not lose on a covered liquidation");
        assertEq(WIRED.balanceOf(address(vault)), 0);
        assertEq(WIRED.balanceOf(address(liquidator)), 0);
        assertEq(WETH.balanceOf(address(liquidator)), 0);
    }

    function test_healthyPositionCannotBeLiquidated() public {
        _warmOracle(31);
        _openPosition(2e18, 0.5 ether);
        vm.prank(KEEPER);
        vm.expectRevert(InkVaultCollateral.NotLiquidatable.selector);
        vault.liquidate(HOLDER, 0);
    }
}
