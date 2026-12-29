// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {BaseTest} from "./Base.t.sol";
import {InkVaultPool} from "../src/InkVaultPool.sol";
import {InkVaultCollateral} from "../src/InkVaultCollateral.sol";
import {IInkVaultCollateral} from "../src/interfaces/IInkVaultCollateral.sol";
import {EthRejecter, MockLiquidator, MockOracle} from "./mocks/Mocks.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";

contract InkVaultCollateralTest is BaseTest {
    function setUp() public override {
        super.setUp();
        lend(20 ether);
    }

    // ---------------------------------------------------------------- setup

    function test_defaults() public view {
        assertEq(vault.maxLtvBps(), 3_500);
        assertEq(vault.liquidationLtvBps(), 5_000);
        assertEq(vault.liquidationRewardBps(), 500);
        assertEq(vault.globalDebtCap(), 5 ether);
        assertEq(vault.walletDebtCap(), 0.7 ether);
        assertTrue(vault.whitelistEnabled());
        assertFalse(vault.borrowPaused());
        assertEq(address(vault.pool()), address(pool));
        assertEq(address(vault.oracle()), address(oracle));
        assertEq(address(vault.liquidator()), address(liquidator));
        assertEq(vault.owner(), owner);
        assertTrue(wired.skipNFT(address(vault)));
    }

    // ---------------------------------------------------------------- collateral

    function test_depositAndWithdrawCollateral() public {
        vm.prank(alice);
        vm.expectEmit(address(vault));
        emit IInkVaultCollateral.CollateralDeposited(alice, 2e18);
        vault.depositCollateral(2e18);
        assertEq(vault.collateralOf(alice), 2e18);
        assertEq(vault.totalCollateral(), 2e18);
        assertEq(vault.collateralValue(alice), 4.8 ether);

        vm.prank(alice);
        vault.withdrawCollateral(0.5e18, bob);
        assertEq(wired.balanceOf(bob), 100e18 + 0.5e18);
        assertEq(vault.collateralOf(alice), 1.5e18);
    }

    function test_withdrawCollateral_noDebt_worksWhenOracleUnsafe() public {
        vm.prank(alice);
        vault.depositCollateral(2e18);
        oracle.set(PRICE, false);
        vm.prank(owner);
        vault.setBorrowPaused(true);
        vm.prank(alice);
        vault.withdrawCollateral(2e18, alice);
        assertEq(vault.collateralOf(alice), 0);
    }

    function test_withdrawCollateral_withDebt_needsSafeOracle() public {
        depositAndBorrow(alice, 2e18, 0.5 ether);
        oracle.set(PRICE, false);
        vm.prank(alice);
        vm.expectRevert(InkVaultCollateral.OracleUnsafe.selector);
        vault.withdrawCollateral(0.1e18, alice);
    }

    function test_withdrawCollateral_ltvLimit() public {
        // 0.7 ETH debt at 35% LTV needs 2 ETH of collateral = 0.8333 WIRED.
        depositAndBorrow(alice, 2e18, 0.7 ether);
        vm.startPrank(alice);
        vm.expectRevert(InkVaultCollateral.ExceedsMaxLtv.selector);
        vault.withdrawCollateral(1.17e18, alice);
        vault.withdrawCollateral(1.16e18, alice);
        vm.expectRevert(InkVaultCollateral.InsufficientCollateral.selector);
        vault.withdrawCollateral(1e18, alice);
        vm.stopPrank();
    }

    function test_withdrawCollateral_allowedWhilePaused() public {
        depositAndBorrow(alice, 2e18, 0.1 ether);
        vm.prank(owner);
        vault.setBorrowPaused(true);
        vm.prank(alice);
        vault.withdrawCollateral(1e18, alice);
        assertEq(vault.collateralOf(alice), 1e18);
    }

    // ---------------------------------------------------------------- borrow limits

    function test_borrow_happyPath() public {
        uint256 balBefore = alice.balance;
        vm.prank(alice);
        vault.depositCollateral(2e18);
        assertEq(vault.maxBorrow(alice), 0.7 ether); // wallet cap binds (LTV allows 1.68)
        vm.expectEmit(address(vault));
        emit IInkVaultCollateral.Borrowed(alice, 0.7 ether);
        vm.prank(alice);
        vault.borrow(0.7 ether);
        assertEq(alice.balance, balBefore + 0.7 ether);
        assertEq(pool.debtOf(alice), 0.7 ether);
        assertEq(vault.ltvOf(alice), 1459); // 0.7 / 4.8 = 14.58% rounded up
        assertEq(vault.maxBorrow(alice), 0);
        assertGt(oracle.pokes(), 0);
    }

    function test_borrow_maxLtv() public {
        vm.prank(owner);
        vault.setWalletDebtCap(5 ether);
        vm.startPrank(alice);
        vault.depositCollateral(0.5e18); // 1.2 ETH value → 0.42 ETH max
        assertEq(vault.maxBorrow(alice), 0.42 ether);
        vm.expectRevert(InkVaultCollateral.ExceedsMaxLtv.selector);
        vault.borrow(0.42 ether + 1);
        vault.borrow(0.42 ether);
        vm.stopPrank();
    }

    /// The protocol's earnings pay for a loss before the lenders do.
    function test_writeOff_cutsReservesToo() public {
        lend(1 ether);
        uint256 extra = pool.convertToShares(pool.cash() - 1 ether);
        vm.prank(lender);
        pool.withdraw(extra, payable(lender));
        vm.prank(owner);
        vault.setWalletDebtCap(1 ether);
        depositAndBorrow(alice, 2e18, 0.999 ether); // almost everything is lent out
        skip(90 days);
        pool.accrue();
        assertGt(pool.reserves(), 0.02 ether);
        oracle.set(0.001 ether, true);
        liquidator.setRate(0.001 ether);
        vm.prank(makeAddr("liquidation caller"));
        vault.liquidate(alice, 0);
        assertLe(pool.reserves(), weth.balanceOf(address(pool)), "reserves are real ETH");

        address next = makeAddr("next lender");
        vm.deal(next, 1 ether);
        vm.startPrank(next);
        uint256 shares = pool.deposit{value: 1 ether}();
        assertGe(pool.convertToAssets(shares), 0.999 ether, "a new lender does not pay for the past");
        vm.stopPrank();
    }

    function test_partsForAnotherTokenAreRefused() public {
        address other = address(new MockOracle(PRICE, address(weth)));
        address otherImpl = address(new InkVaultCollateral(address(weth), address(weth)));
        vm.startPrank(owner);
        vm.expectRevert(InkVaultCollateral.WrongToken.selector);
        vault.setOracle(other);
        vm.expectRevert(InkVaultCollateral.WrongToken.selector);
        vault.setLiquidator(other);
        vm.expectRevert(InkVaultCollateral.WrongToken.selector);
        vault.upgradeToAndCall(otherImpl, "");
        vm.stopPrank();
    }

    function test_borrow_minimumDebt() public {
        lend(10 ether);
        uint256 min = vault.MIN_DEBT();
        vm.startPrank(alice);
        vault.depositCollateral(1e18);
        vm.expectRevert(InkVaultCollateral.DebtTooSmall.selector);
        vault.borrow(min - 1);
        vault.borrow(min);
        vault.borrow(1); // small top-ups of a real loan are fine
        vm.stopPrank();

        // Collateral worth less than the minimum loan: the view must not offer it.
        vm.startPrank(bob);
        vault.depositCollateral(0.005e18);
        assertEq(vault.maxBorrow(bob), 0);
        vm.stopPrank();
    }

    function test_repay_dustThatReducesNothingReverts() public {
        lend(10 ether);
        depositAndBorrow(alice, 1e18, 0.5 ether);
        skip(30 days);
        uint256 held = weth.balanceOf(address(pool));
        vm.prank(alice);
        vm.expectRevert(InkVaultPool.ZeroAmount.selector);
        pool.repayFor{value: 1}(alice);
        assertEq(weth.balanceOf(address(pool)), held);

        weth.approve(address(pool), 1);
        vm.expectRevert(InkVaultPool.ZeroAmount.selector);
        pool.repayWithWETH(alice, 1);
        assertEq(weth.balanceOf(address(pool)), held);
    }

    function test_collateralPaused_onlyBlocksWalletsWithoutDebt() public {
        lend(10 ether);
        depositAndBorrow(alice, 1e18, 0.5 ether);
        vm.prank(owner);
        vault.setCollateralPaused(true);

        vm.prank(bob);
        vm.expectRevert(InkVaultCollateral.CollateralPaused.selector);
        vault.depositCollateral(1e18);

        vm.startPrank(alice);
        vault.depositCollateral(1e18); // protecting a loan
        pool.repayFor{value: 1 ether}(alice);
        vault.withdrawCollateral(2e18, alice); // leaving is never paused
        vm.stopPrank();

        vm.prank(alice);
        vm.expectRevert(InkVaultCollateral.NotGuardianOrOwner.selector);
        vault.setCollateralPaused(false);
    }

    function test_setVault_onlyWithoutDebt() public {
        lend(10 ether);
        depositAndBorrow(alice, 1e18, 0.5 ether);
        vm.startPrank(owner);
        vm.expectRevert(InkVaultPool.InvalidParameter.selector);
        pool.setVault(address(0xBEEF));
        vm.stopPrank();

        vm.prank(alice);
        pool.repayFor{value: 0.6 ether}(alice);
        vm.prank(owner);
        pool.setVault(address(0xBEEF));
        assertEq(pool.vault(), address(0xBEEF));
    }

    function test_borrow_walletCap() public {
        vm.startPrank(alice);
        vault.depositCollateral(10e18);
        vault.borrow(0.5 ether);
        vm.expectRevert(InkVaultCollateral.ExceedsWalletCap.selector);
        vault.borrow(0.2 ether + 1);
        vault.borrow(0.2 ether);
        vm.stopPrank();
    }

    function test_borrow_walletCap_includesInterest() public {
        depositAndBorrow(alice, 10e18, 0.7 ether);
        vm.prank(alice);
        vm.expectRevert(InkVaultCollateral.ExceedsWalletCap.selector);
        vault.borrow(1);
        vm.prank(alice);
        pool.repayFor{value: 0.1 ether}(alice);
        vm.warp(block.timestamp + 30 days);
        vm.prank(alice);
        vm.expectRevert(InkVaultCollateral.ExceedsWalletCap.selector);
        vault.borrow(0.1 ether);
    }

    function test_borrow_globalCap() public {
        vm.startPrank(owner);
        vault.setGlobalDebtCap(1.2 ether);
        vm.stopPrank();
        depositAndBorrow(alice, 10e18, 0.7 ether);
        vm.prank(bob);
        vault.depositCollateral(10e18);
        assertEq(vault.maxBorrow(bob), 0.5 ether);
        vm.prank(bob);
        vm.expectRevert(InkVaultCollateral.ExceedsGlobalCap.selector);
        vault.borrow(0.5 ether + 1);
        vm.prank(bob);
        vault.borrow(0.5 ether);
        assertEq(vault.maxBorrow(carol), 0);
    }

    /// Scaled debt rounds up in the pool, so once the borrow index is above 1 the
    /// booked debt can land a wei over `debt + amount`. The caps must hold for the
    /// booked debt, not just for the amount requested.
    function test_borrow_capHoldsForBookedDebt() public {
        depositAndBorrow(alice, 10e18, 0.1 ether);
        vm.warp(block.timestamp + 180 days);
        pool.accrue();
        assertGt(pool.borrowIndex(), 1e18);
        uint256 debt = pool.debtOf(alice);
        uint256 amount = 0.1 ether;

        vm.prank(owner);
        vault.setWalletDebtCap(debt + amount);
        vm.prank(alice);
        vm.expectRevert(InkVaultCollateral.ExceedsWalletCap.selector);
        vault.borrow(amount);
        assertEq(pool.debtOf(alice), debt);

        // With a couple of wei of headroom the same borrow fits under the cap.
        vm.prank(owner);
        vault.setWalletDebtCap(debt + amount + 2);
        vm.prank(alice);
        vault.borrow(amount);
        assertLe(pool.debtOf(alice), debt + amount + 2);
        assertGt(pool.debtOf(alice), debt + amount);
    }

    function test_borrow_whitelist() public {
        address dave = makeAddr("dave");
        wired.mint(dave, 10e18);
        vm.startPrank(dave);
        wired.approve(address(vault), type(uint256).max);
        vault.depositCollateral(10e18);
        assertEq(vault.maxBorrow(dave), 0);
        vm.expectRevert(InkVaultCollateral.NotWhitelisted.selector);
        vault.borrow(0.1 ether);
        vm.stopPrank();

        vm.prank(owner);
        vault.setWhitelistEnabled(false);
        vm.prank(dave);
        vault.borrow(0.1 ether);

        address[] memory list = new address[](1);
        list[0] = alice;
        vm.startPrank(owner);
        vault.setWhitelistEnabled(true);
        vault.setWhitelisted(list, false);
        vm.stopPrank();
        assertFalse(vault.isWhitelisted(alice));
        vm.startPrank(alice);
        vault.depositCollateral(1e18);
        vm.expectRevert(InkVaultCollateral.NotWhitelisted.selector);
        vault.borrow(0.1 ether);
        vm.stopPrank();
    }

    function test_borrow_paused() public {
        vm.prank(alice);
        vault.depositCollateral(2e18);
        vm.prank(owner);
        vault.setBorrowPaused(true);
        assertEq(vault.maxBorrow(alice), 0);
        vm.prank(alice);
        vm.expectRevert(InkVaultCollateral.BorrowPaused.selector);
        vault.borrow(0.1 ether);
        vm.prank(owner);
        vault.setBorrowPaused(false);
        vm.prank(alice);
        vault.borrow(0.1 ether);
    }

    function test_borrow_unsafeOracle() public {
        vm.prank(alice);
        vault.depositCollateral(2e18);
        oracle.set(PRICE, false);
        assertEq(vault.maxBorrow(alice), 0);
        vm.prank(alice);
        vm.expectRevert(InkVaultCollateral.OracleUnsafe.selector);
        vault.borrow(0.1 ether);
    }

    function test_borrow_zeroPriceReverts() public {
        vm.prank(alice);
        vault.depositCollateral(2e18);
        oracle.set(0, true);
        vm.prank(alice);
        vm.expectRevert(InkVaultCollateral.OracleZeroPrice.selector);
        vault.borrow(0.1 ether);
    }

    function test_borrow_pokeRevertIsIgnored() public {
        oracle.setPokeReverts(true);
        depositAndBorrow(alice, 2e18, 0.1 ether);
        assertEq(pool.debtOf(alice), 0.1 ether);
    }

    function test_borrow_limitedByPoolCash() public {
        vm.prank(owner);
        vault.setGlobalDebtCap(100 ether);
        vm.prank(owner);
        vault.setWalletDebtCap(100 ether);
        vm.prank(alice);
        vault.depositCollateral(100e18);
        assertEq(vault.maxBorrow(alice), 20 ether);
        vm.prank(alice);
        vm.expectRevert(InkVaultPool.InsufficientCash.selector);
        vault.borrow(20 ether + 1);
    }

    // ---------------------------------------------------------------- repay / pause

    function test_repay_byThirdParty() public {
        depositAndBorrow(alice, 2e18, 0.5 ether);
        vm.warp(block.timestamp + 7 days);
        uint256 debt = pool.debtOf(alice);
        vm.prank(bob);
        pool.repayFor{value: 1 ether}(alice);
        assertEq(pool.debtOf(alice), 0);
        assertEq(bob.balance, 10 ether - debt);
        vm.prank(alice);
        vault.withdrawCollateral(2e18, alice);
    }

    function test_repayAndLenderWithdraw_whilePausedAndUnsafe() public {
        depositAndBorrow(alice, 2e18, 0.5 ether);
        vm.prank(owner);
        vault.setBorrowPaused(true);
        oracle.set(PRICE, false);

        vm.prank(alice);
        pool.repayFor{value: 0.5 ether}(alice);
        assertEq(pool.debtOf(alice), 0);

        uint256 shares = pool.sharesOf(lender);
        vm.prank(lender);
        uint256 out = pool.withdraw(shares, payable(lender));
        assertApproxEqAbs(out, 20 ether, 1);
    }

    // ---------------------------------------------------------------- liquidation

    function _setupUnderwater() internal returns (uint256 debt) {
        depositAndBorrow(alice, 2e18, 0.7 ether);
        assertFalse(vault.isLiquidatable(alice));
        vm.expectRevert(InkVaultCollateral.NotLiquidatable.selector);
        vault.liquidate(alice, 0);
        // 2 WIRED at 0.6 = 1.2 ETH, LTV 58%.
        oracle.set(0.6e18, true);
        assertTrue(vault.isLiquidatable(alice));
        debt = pool.debtOf(alice);
    }

    function test_liquidate_withSurplus() public {
        uint256 debt = _setupUnderwater();
        liquidator.setRate(0.6e18); // proceeds 1.2 ETH
        uint256 reward = debt * 500 / 10_000;
        uint256 surplus = 1.2 ether - debt - reward;
        uint256 aliceBefore = alice.balance;
        uint256 keeperBefore = keeper.balance;
        uint256 assetsBefore = pool.totalAssets();

        vm.expectEmit(address(vault));
        emit IInkVaultCollateral.Liquidated(alice, keeper, 2e18, 1.2 ether, debt, reward, 0);
        vm.prank(keeper);
        vault.liquidate(alice, 1.2 ether);

        assertEq(vault.collateralOf(alice), 0);
        assertEq(vault.totalCollateral(), 0);
        assertEq(pool.debtOf(alice), 0);
        assertEq(keeper.balance, keeperBefore + reward);
        assertEq(alice.balance, aliceBefore + surplus);
        assertEq(weth.balanceOf(address(vault)), 0);
        assertEq(address(vault).balance, 0);
        assertEq(pool.totalAssets(), assetsBefore);
    }

    function test_liquidate_exactCover() public {
        vm.prank(owner);
        vault.setMinSaleBps(0); // outcomes below the sale floor
        uint256 debt = _setupUnderwater();
        uint256 reward = debt * 500 / 10_000;
        liquidator.setFixedOut(debt + reward);
        uint256 aliceBefore = alice.balance;

        vm.prank(keeper);
        vault.liquidate(alice, 0);

        assertEq(pool.debtOf(alice), 0);
        assertEq(keeper.balance, reward);
        assertEq(alice.balance, aliceBefore);
        assertEq(weth.balanceOf(address(vault)), 0);
    }

    /// Proceeds exactly cover the debt: lenders are made whole and the keeper
    /// earns nothing, instead of the reward being carved out of the repayment.
    function test_liquidate_proceedsEqualDebt_lendersWhole() public {
        vm.prank(owner);
        vault.setMinSaleBps(0); // outcomes below the sale floor
        uint256 debt = _setupUnderwater();
        liquidator.setFixedOut(debt);
        uint256 assetsBefore = pool.totalAssets();
        vm.prank(keeper);
        vault.liquidate(alice, 0);
        assertEq(keeper.balance, 0);
        assertEq(pool.debtOf(alice), 0);
        assertGe(pool.totalAssets(), assetsBefore);
    }

    /// Proceeds cover the debt but not the full reward: lenders are made whole
    /// and the keeper only gets what is left over.
    function test_liquidate_proceedsBetweenDebtAndFullReward() public {
        vm.prank(owner);
        vault.setMinSaleBps(0); // outcomes below the sale floor
        uint256 debt = _setupUnderwater();
        uint256 fullReward = debt * 500 / 10_000;
        uint256 proceeds = debt + fullReward / 2;
        liquidator.setFixedOut(proceeds);
        uint256 assetsBefore = pool.totalAssets();
        uint256 aliceBefore = alice.balance;
        vm.prank(keeper);
        vault.liquidate(alice, 0);
        assertEq(keeper.balance, proceeds - debt);
        assertEq(alice.balance, aliceBefore);
        assertEq(pool.debtOf(alice), 0);
        assertGe(pool.totalAssets(), assetsBefore);
        assertEq(weth.balanceOf(address(vault)), 0);
    }

    function test_liquidate_withBadDebt() public {
        vm.prank(owner);
        vault.setMinSaleBps(0); // outcomes below the sale floor
        uint256 debt = _setupUnderwater();
        liquidator.setRate(0.3e18); // proceeds 0.6 ETH < debt
        uint256 proceeds = 0.6 ether;
        // Shortfall: every wei of proceeds repays lenders, the reward is zero.
        uint256 repaid = proceeds;
        uint256 reward = 0;
        uint256 badDebt = debt - repaid;
        uint256 aliceBefore = alice.balance;
        uint256 assetsBefore = pool.totalAssets();

        vm.expectEmit(address(vault));
        emit IInkVaultCollateral.Liquidated(alice, keeper, 2e18, proceeds, repaid, reward, badDebt);
        vm.prank(keeper);
        vault.liquidate(alice, 0);

        assertEq(pool.debtOf(alice), 0);
        assertEq(pool.totalDebt(), 0);
        assertEq(keeper.balance, reward);
        assertEq(alice.balance, aliceBefore);
        // Lenders absorb the bad debt, and only the bad debt.
        assertEq(pool.totalAssets(), assetsBefore - badDebt);
    }

    function test_liquidate_worksWhenOracleUnsafe() public {
        _setupUnderwater();
        oracle.set(0.6e18, false);
        liquidator.setRate(0.6e18);
        vm.prank(keeper);
        vault.liquidate(alice, 0);
        assertEq(pool.debtOf(alice), 0);
    }

    function test_liquidate_slippage() public {
        _setupUnderwater();
        liquidator.setRate(0.6e18);
        vm.prank(keeper);
        vm.expectRevert("slippage");
        vault.liquidate(alice, 1.2 ether + 1);
    }

    function test_liquidate_noCollateralReverts() public {
        vm.expectRevert(InkVaultCollateral.NoCollateral.selector);
        vault.liquidate(bob, 0);
    }

    function test_liquidate_surplusAsWethWhenBorrowerRejectsEth() public {
        EthRejecter rej = new EthRejecter();
        address r = address(rej);
        address[] memory list = new address[](1);
        list[0] = r;
        vm.prank(owner);
        vault.setWhitelisted(list, true);
        wired.mint(r, 2e18);
        rej.call(address(wired), abi.encodeCall(wired.approve, (address(vault), type(uint256).max)));
        rej.call(address(vault), abi.encodeCall(vault.depositCollateral, (2e18)));
        // Borrowing sends ETH to the borrower, which this contract rejects.
        vm.expectRevert("call failed");
        rej.call(address(vault), abi.encodeCall(vault.borrow, (0.7 ether)));

        // Open debt by temporarily letting the contract accept ETH.
        vm.etch(r, address(new AcceptAll()).code);
        AcceptAll(payable(r)).call(address(vault), abi.encodeCall(vault.borrow, (0.7 ether)));
        vm.etch(r, address(new EthRejecter()).code);

        oracle.set(0.6e18, true);
        liquidator.setRate(0.6e18);
        uint256 debt = pool.debtOf(r);
        vm.prank(keeper);
        vault.liquidate(r, 0);
        assertEq(weth.balanceOf(r), 1.2 ether - debt - debt * 500 / 10_000);
    }

    function test_liquidate_afterInterestPushesOverThreshold() public {
        depositAndBorrow(alice, 2e18, 0.7 ether);
        oracle.set(0.7e18, true); // LTV exactly 50%: not liquidatable
        assertFalse(vault.isLiquidatable(alice));
        vm.warp(block.timestamp + 1 days);
        assertTrue(vault.isLiquidatable(alice));
        liquidator.setRate(0.7e18);
        vm.prank(keeper);
        vault.liquidate(alice, 0);
        assertEq(pool.debtOf(alice), 0);
    }

    function test_liquidate_needsLiquidationPriceBelowThreshold() public {
        _setupUnderwater();
        // Lending price (spot) crashed, but the TWAP still says the position is fine.
        oracle.setLiquidation(PRICE, true);
        assertFalse(vault.isLiquidatable(alice));
        vm.expectRevert(InkVaultCollateral.NotLiquidatable.selector);
        vault.liquidate(alice, 0);
    }

    function test_liquidate_needsReadyOracle() public {
        _setupUnderwater();
        oracle.setLiquidation(0, false);
        assertFalse(vault.isLiquidatable(alice));
        vm.expectRevert(InkVaultCollateral.OracleUnsafe.selector);
        vault.liquidate(alice, 0);
    }

    function test_liquidate_saleFloor() public {
        uint256 debt = _setupUnderwater();
        uint256 floor = 1.2 ether * 7_000 / 10_000;
        liquidator.setFixedOut(floor - 1);
        vm.expectRevert("slippage");
        vault.liquidate(alice, 0);
        liquidator.setFixedOut(floor);
        vm.prank(keeper);
        vault.liquidate(alice, 0);
        assertEq(pool.debtOf(alice), 0);
        assertEq(keeper.balance, debt * 500 / 10_000);
    }

    function test_setMinSaleBps() public {
        assertEq(vault.minSaleBps(), 7_000);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(this)));
        vault.setMinSaleBps(0);
        vm.startPrank(owner);
        vm.expectRevert(InkVaultCollateral.InvalidParameter.selector);
        vault.setMinSaleBps(9_001);
        vault.setMinSaleBps(8_000);
        assertEq(vault.minSaleBps(), 8_000);
    }

    // ---- Zero amounts, zero addresses and unexpected ETH ----

    function test_zeroInputsRevert() public {
        vm.startPrank(alice);
        vm.expectRevert(InkVaultCollateral.ZeroAmount.selector);
        vault.depositCollateral(0);
        vm.expectRevert(InkVaultCollateral.ZeroAmount.selector);
        vault.withdrawCollateral(0, alice);
        vm.expectRevert(InkVaultCollateral.ZeroAddress.selector);
        vault.withdrawCollateral(1, address(0));
        vm.expectRevert(InkVaultCollateral.InsufficientCollateral.selector);
        vault.withdrawCollateral(1, alice);
        vm.expectRevert(InkVaultCollateral.ZeroAmount.selector);
        vault.borrow(0);
        (bool ok,) = address(vault).call{value: 1}("");
        assertFalse(ok, "direct ETH rejected");
    }

    /// A liquidator that reports more than it paid is caught by the vault's own balance check.
    function test_liquidate_lyingLiquidatorReverts() public {
        _setupUnderwater();
        LyingLiquidator bad = new LyingLiquidator(address(wired));
        vm.prank(owner);
        vault.setLiquidator(address(bad));
        vm.expectRevert(InkVaultCollateral.LiquidatorShortfall.selector);
        vault.liquidate(alice, 0);
    }

    /// A caller contract that refuses the ETH reward cannot liquidate, and the position is untouched.
    function test_liquidate_rewardRejectedReverts() public {
        _setupUnderwater();
        liquidator.setRate(0.6e18);
        EthRejecter rej = new EthRejecter();
        vm.expectRevert("call failed");
        rej.call(address(vault), abi.encodeCall(vault.liquidate, (alice, 0)));
        assertEq(vault.collateralOf(alice), 2e18);
    }

    // ---------------------------------------------------------------- admin

    function test_adminSetters_onlyOwner() public {
        address[] memory list = new address[](0);
        bytes memory err = abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice);
        vm.startPrank(alice);
        vm.expectRevert(err);
        vault.setLtvParams(3000, 4000);
        vm.expectRevert(err);
        vault.setLiquidationReward(100);
        vm.expectRevert(err);
        vault.setGlobalDebtCap(1);
        vm.expectRevert(err);
        vault.setWalletDebtCap(1);
        vm.expectRevert(err);
        vault.setWhitelistEnabled(false);
        vm.expectRevert(err);
        vault.setWhitelisted(list, true);
        // Pause setters also accept the guardian, so they revert with their own error.
        vm.expectRevert(InkVaultCollateral.NotGuardianOrOwner.selector);
        vault.setBorrowPaused(true);
        vm.expectRevert(err);
        vault.setOracle(alice);
        vm.expectRevert(err);
        vault.setLiquidator(alice);
        vm.stopPrank();
    }

    function test_adminSetters_emitAndValidate() public {
        vm.startPrank(owner);
        vm.expectRevert(InkVaultCollateral.InvalidParameter.selector);
        vault.setLtvParams(5000, 5000);
        vm.expectRevert(InkVaultCollateral.InvalidParameter.selector);
        vault.setLtvParams(3000, 10_000);
        vm.expectRevert(InkVaultCollateral.InvalidParameter.selector);
        vault.setLiquidationReward(2_001);
        vm.expectRevert(InkVaultCollateral.ZeroAddress.selector);
        vault.setOracle(address(0));
        vm.expectRevert(InkVaultCollateral.ZeroAddress.selector);
        vault.setLiquidator(address(0));

        vm.expectEmit(address(vault));
        emit InkVaultCollateral.LtvParamsSet(3000, 4500);
        vault.setLtvParams(3000, 4500);
        vm.expectEmit(address(vault));
        emit InkVaultCollateral.LiquidationRewardSet(700);
        vault.setLiquidationReward(700);
        vm.expectEmit(address(vault));
        emit InkVaultCollateral.GlobalDebtCapSet(9 ether);
        vault.setGlobalDebtCap(9 ether);
        vm.expectEmit(address(vault));
        emit InkVaultCollateral.WalletDebtCapSet(1 ether);
        vault.setWalletDebtCap(1 ether);
        vm.expectEmit(address(vault));
        emit InkVaultCollateral.WhitelistEnabledSet(false);
        vault.setWhitelistEnabled(false);
        vm.expectEmit(address(vault));
        emit InkVaultCollateral.BorrowPausedSet(true);
        vault.setBorrowPaused(true);
        address newOracle = address(new MockOracle(PRICE, address(wired)));
        vm.expectEmit(address(vault));
        emit InkVaultCollateral.OracleSet(newOracle);
        vault.setOracle(newOracle);
        address newLiquidator = address(new MockLiquidator(address(wired), address(weth)));
        vm.expectEmit(address(vault));
        emit InkVaultCollateral.LiquidatorSet(newLiquidator);
        vault.setLiquidator(newLiquidator);
        address[] memory list = new address[](1);
        list[0] = bob;
        vm.expectEmit(address(vault));
        emit InkVaultCollateral.WhitelistSet(bob, false);
        vault.setWhitelisted(list, false);
        vm.stopPrank();
    }

    // ---------------------------------------------------------------- upgrades / ownership

    function test_upgrade_onlyOwner() public {
        InkVaultCollateral newVaultImpl = new InkVaultCollateral(address(wired), address(weth));
        InkVaultPool newPoolImpl = new InkVaultPool(address(weth));

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vault.upgradeToAndCall(address(newVaultImpl), "");
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        pool.upgradeToAndCall(address(newPoolImpl), "");

        depositAndBorrow(alice, 2e18, 0.5 ether);
        vm.startPrank(owner);
        vault.upgradeToAndCall(address(newVaultImpl), "");
        pool.upgradeToAndCall(address(newPoolImpl), "");
        vm.stopPrank();
        bytes32 implSlot = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;
        assertEq(address(uint160(uint256(vm.load(address(vault), implSlot)))), address(newVaultImpl));
        assertEq(address(uint160(uint256(vm.load(address(pool), implSlot)))), address(newPoolImpl));
        // State survives.
        assertEq(vault.collateralOf(alice), 2e18);
        assertEq(pool.debtOf(alice), 0.5 ether);
    }

    function test_initialize_onlyOnce() public {
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        vault.initialize(alice, address(pool), address(oracle), address(liquidator));
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        pool.initialize(alice, alice);

        InkVaultCollateral impl = new InkVaultCollateral(address(wired), address(weth));
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        impl.initialize(alice, address(pool), address(oracle), address(liquidator));
        InkVaultPool pimpl = new InkVaultPool(address(weth));
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        pimpl.initialize(alice, alice);
    }

    function test_ownership_twoStep() public {
        vm.prank(owner);
        vault.transferOwnership(bob);
        assertEq(vault.owner(), owner);
        assertEq(vault.pendingOwner(), bob);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vault.acceptOwnership();
        vm.prank(bob);
        vault.acceptOwnership();
        assertEq(vault.owner(), bob);
    }

    // ---------------------------------------------------------------- fuzz

    function testFuzz_borrow_respectsLimits(uint256 coll, uint256 px, uint256 amount) public {
        coll = bound(coll, 1e15, 100e18);
        px = bound(px, 1e15, 10e18);
        amount = bound(amount, vault.MIN_DEBT(), 2 ether);
        oracle.set(px, true);
        vm.prank(alice);
        vault.depositCollateral(coll);
        uint256 maxB = vault.maxBorrow(alice);
        vm.prank(alice);
        if (amount <= maxB) {
            vault.borrow(amount);
            assertLe(vault.ltvOf(alice), 3_500);
            assertLe(pool.debtOf(alice), 0.7 ether);
        } else {
            vm.expectRevert();
            vault.borrow(amount);
        }
    }

    function testFuzz_liquidation_accounting(uint256 rate, uint256 dt) public {
        rate = bound(rate, 0.01e18, 2e18);
        dt = bound(dt, 0, 365 days);
        depositAndBorrow(alice, 2e18, 0.7 ether);
        vm.warp(block.timestamp + dt);
        oracle.set(0.6e18, true);
        liquidator.setRate(rate);
        vm.prank(owner);
        vault.setMinSaleBps(0); // cover every sale outcome, bad debt included
        uint256 debt = pool.debtOf(alice);
        uint256 proceeds = 2e18 * rate / 1e18;
        uint256 assetsBefore = pool.totalAssets();
        uint256 reservesBefore = pool.reserves();
        uint256 aliceBefore = alice.balance;

        vm.prank(keeper);
        vault.liquidate(alice, 0);

        uint256 reward = keeper.balance;
        uint256 surplus = alice.balance - aliceBefore;
        // Scaled-debt rounding (debt rounds up, burned scaled debt rounds down) can leave the
        // written-off bad debt 1 wei above debt minus repaid, taken from reserves, so lenders
        // can gain 1 wei instead of losing. Allow that dust; anything larger is a real break.
        uint256 assetsAfter = pool.totalAssets();
        assertLe(assetsAfter, assetsBefore + 1);
        uint256 lossToLenders = assetsBefore > assetsAfter ? assetsBefore - assetsAfter : 0;
        uint256 lossToReserves = reservesBefore - pool.reserves();
        // Every wei of proceeds is accounted for, up to the same 1 wei of rounding dust.
        assertApproxEqAbs(reward + surplus + (debt - lossToLenders - lossToReserves), proceeds, 1);
        // Lenders only lose once the protocol's earnings are gone.
        if (lossToLenders > 0) assertEq(pool.reserves(), 0);
        assertEq(pool.debtOf(alice), 0);
        assertLe(reward, debt * 500 / 10_000);
        assertEq(weth.balanceOf(address(vault)), 0);
        assertEq(address(vault).balance, 0);
        if (surplus > 0) assertEq(lossToLenders, 0);
        // The reward is subordinated: lenders never fund it. Once proceeds cover
        // the debt nobody loses; below that the keeper earns nothing at all.
        if (proceeds >= debt) {
            assertEq(lossToLenders, 0);
            assertEq(lossToReserves, 0);
        } else {
            assertEq(reward, 0);
        }
    }

    /// @dev Regression for a fuzz counterexample: at this sale rate and loan age, scaled-debt
    /// rounding moves 1 wei from reserves to lenders, which used to underflow the accounting
    /// above. Pre-existing on main; unrelated to any single market.
    function test_liquidation_accounting_roundingDust() public {
        testFuzz_liquidation_accounting(375_235_319_392_510_550, 28_015_199);
    }
}

contract AcceptAll {
    receive() external payable {}

    function call(address target, bytes calldata data) external payable returns (bytes memory) {
        (bool ok, bytes memory ret) = target.call{value: msg.value}(data);
        require(ok, "call failed");
        return ret;
    }
}

contract LyingLiquidator {
    address public immutable collateralToken;

    constructor(address token) {
        collateralToken = token;
    }

    function sellCollateral(uint256, uint256, address) external pure returns (uint256) {
        return 100 ether;
    }
}
