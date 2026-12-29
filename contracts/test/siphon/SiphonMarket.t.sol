// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/Test.sol";
import {SiphonBase} from "./SiphonBase.sol";
import {DeploySiphon} from "../../script/DeploySiphon.s.sol";
import {InkVaultCollateral} from "../../src/InkVaultCollateral.sol";
import {InkVaultLiquidator} from "../../src/InkVaultLiquidator.sol";
import {InkVaultOracle} from "../../src/InkVaultOracle.sol";
import {InkAddresses as A} from "../../src/libraries/InkAddresses.sol";
import {SiphonPools} from "../../src/libraries/SiphonPools.sol";
import {PoolKey} from "../../src/interfaces/external/IUniswapV4.sol";

interface IHookitFactory {
    function tokenLaunchId(address token) external view returns (uint256);
    function poolKeyOfMarket(uint256 launchId, uint256 marketIndex) external view returns (PoolKey memory);
}

/// @notice The whole SIPHON market against the real token and the real two-hop route, at the block
/// where the facts in docs/SIPHON.md were verified.
contract SiphonMarketTest is SiphonBase {
    address constant ALICE = address(0xA11CE77);
    address constant BOB = address(0xB0B77);

    function setUp() public {
        _fork();
    }

    // ---- Verified facts ----

    function test_poolKeysMatchTheRealPools() public view {
        assertEq(keccak256(abi.encode(SiphonPools.siphonKey())), SiphonPools.SIPHON_POOL_ID);
        assertEq(keccak256(abi.encode(SiphonPools.hktKey())), SiphonPools.HKT_POOL_ID);

        IHookitFactory siphonFactory = IHookitFactory(SiphonPools.SIPHON_FACTORY);
        assertEq(siphonFactory.tokenLaunchId(SiphonPools.SIPHON), 111);
        PoolKey memory k1 = siphonFactory.poolKeyOfMarket(111, 0);
        assertEq(k1.currency0, SiphonPools.HKT);
        assertEq(k1.currency1, SiphonPools.SIPHON);
        assertEq(k1.fee, 0);
        assertEq(k1.tickSpacing, 60);
        assertEq(k1.hooks, SiphonPools.SIPHON_POOL_HOOKS);

        IHookitFactory hktFactory = IHookitFactory(SiphonPools.HKT_FACTORY);
        assertEq(hktFactory.tokenLaunchId(SiphonPools.HKT), 2);
        PoolKey memory k2 = hktFactory.poolKeyOfMarket(2, 0);
        assertEq(k2.currency0, address(0));
        assertEq(k2.currency1, SiphonPools.HKT);
        assertEq(k2.fee, 0);
        assertEq(k2.tickSpacing, 60);
        assertEq(k2.hooks, SiphonPools.HKT_POOL_HOOKS);

        assertGt(SiphonPools.poolLiquidity(SiphonPools.SIPHON_POOL_ID), 0);
        assertGt(SiphonPools.poolLiquidity(SiphonPools.HKT_POOL_ID), 0);
        assertEq(SiphonPools.sellFeePips(SiphonPools.SIPHON_POOL_ID), 0);
        assertEq(SiphonPools.sellFeePips(SiphonPools.HKT_POOL_ID), 0);
        console2.log("HKT per SIPHON (wei)", SiphonPools.hktPerSiphon());
        console2.log("ETH wei per HKT", SiphonPools.ethPerHkt());
        console2.log("gross spot, wei per SIPHON", SiphonPools.grossSpot());
        console2.log("depths (wei)", SiphonPools.siphonPoolEthDepth(), SiphonPools.hktPoolEthDepth());
    }

    function test_tokenFacts() public view {
        assertEq(S.decimals(), 18);
        assertEq(H.decimals(), 18);
        // 9,517.28 SIPHON existed at the verification block; conversions burn, so supply only falls.
        assertApproxEqRel(S.totalSupply(), 9517e18, 0.01e18);
        assertGt(H.totalSupply(), 900_000_000e18);
        // The pool manager holds the SIPHON pool's coin side: about 1,074 SIPHON at verification.
        assertApproxEqRel(S.balanceOf(address(SiphonPools.PM)), 1074e18, 0.05e18);
    }

    function test_quoteMatchesRealSales() public {
        uint256[4] memory amounts = [uint256(0.1e18), 1e18, 10e18, 50e18];
        for (uint256 i; i < amounts.length; i++) {
            uint256 snap = vm.snapshotState();
            uint256 quoteHkt = SiphonPools.quoteSellSiphon(amounts[i]);
            uint256 quoteEth = SiphonPools.quoteSell(amounts[i]);
            _give(address(trader), amounts[i]);
            uint256 hktOut = trader.sellSiphon(amounts[i]);
            assertApproxEqRel(hktOut, quoteHkt, 0.0001e18, "hop 1 quote");
            _nextBlock();
            uint256 ethOut = trader.sellHkt(hktOut);
            console2.log("sold SIPHON (milli), ETH out", amounts[i] / 1e15, ethOut);
            assertApproxEqRel(ethOut, quoteEth, 0.0005e18, "two-hop quote");
            vm.revertToState(snap);
        }
    }

    function test_hookFeesAreWhatTheOracleNets() public {
        // At the verification block: 1 SIPHON sold for 9,882.56 HKT against a 10,197.69 spot, and
        // 10,000 HKT sold for 0.053199 ETH against a 0.053764 spot. The oracle nets 3.97% combined.
        assertEq(d.oracle.hookFeeBps(), 397);
        uint256 gross = SiphonPools.grossSpot();
        _keeper(61);
        (uint256 px, bool safe) = d.oracle.price();
        assertTrue(safe);
        assertApproxEqRel(px, gross * (10_000 - 397) / 10_000, 0.001e18);
        (uint256 liqPx, bool ready) = d.oracle.liquidationPrice();
        assertTrue(ready);
        assertApproxEqRel(liqPx, px, 0.001e18, "liquidation price nets both fees too");
    }

    // ---- Deploy state and parameters ----

    function test_deployStateIsClosedWithConservativeParams() public view {
        assertTrue(d.vault.borrowPaused());
        assertTrue(d.vault.collateralPaused());
        assertEq(d.pool.depositCap(), 0);
        assertEq(d.vault.globalDebtCap(), 0.35 ether);
        assertEq(d.vault.walletDebtCap(), 0.1 ether);
        assertEq(d.vault.maxLtvBps(), 2_500);
        assertEq(d.vault.liquidationLtvBps(), 4_000);
        assertEq(d.vault.liquidationRewardBps(), 800);
        assertEq(d.vault.minSaleBps(), 6_000);
        assertEq(d.vault.partialCloseBps(), 5_000);
        assertEq(d.vault.partialMinSaleBps(), 3_500);
        assertEq(d.vault.partialCooldown(), 30 minutes);
        assertEq(d.vault.collateralCapPerWallet(), 50e18);
        assertEq(d.oracle.twapWindow(), 1 hours);
        assertEq(d.oracle.maxDeviationBps(), 1_000);
        assertEq(d.oracle.maxStaleness(), 10 minutes);
        assertApproxEqRel(d.oracle.minLiquidity(), SiphonPools.ethDepth() * 3 / 4, 0.001e18);
        // Ownership is pending with the Safe on every part; nothing is live.
        assertEq(d.vault.pendingOwner(), SAFE);
        assertEq(d.pool.pendingOwner(), SAFE);
        assertEq(d.oracle.pendingOwner(), SAFE);
        assertEq(d.liquidator.pendingOwner(), SAFE);
        assertEq(d.vault.collateralToken(), SiphonPools.SIPHON);
        assertEq(d.oracle.collateralToken(), SiphonPools.SIPHON);
        assertEq(d.liquidator.collateralToken(), SiphonPools.SIPHON);
    }

    // ---- Full cycle ----

    function test_fullCycle() public {
        _open(1 ether);
        _borrow(ALICE, 8e18, 0.1 ether);
        assertEq(ALICE.balance, 0.1 ether);
        assertEq(S.balanceOf(address(d.vault)), 8e18);
        assertEq(d.vault.collateralOf(ALICE), 8e18);
        assertGt(d.vault.ltvOf(ALICE), 2_000);
        assertLe(d.vault.ltvOf(ALICE), 2_500);

        vm.warp(block.timestamp + 1 days);
        d.oracle.poke();
        uint256 debt = d.pool.debtOf(ALICE);
        assertGt(debt, 0.1 ether, "interest accrues");

        // A third party can repay; excess is refunded.
        vm.deal(BOB, 1 ether);
        vm.prank(BOB);
        uint256 repaid = d.pool.repayFor{value: 1 ether}(ALICE);
        assertApproxEqRel(repaid, debt, 0.001e18);
        assertEq(d.pool.debtOf(ALICE), 0);

        _keeper(61);
        vm.prank(ALICE);
        d.vault.withdrawCollateral(8e18, ALICE);
        assertEq(S.balanceOf(ALICE), 8e18);

        uint256 shares = d.pool.sharesOf(LENDER);
        vm.prank(LENDER);
        d.pool.withdraw(shares, payable(LENDER));
        assertGe(LENDER.balance, 1 ether);
    }

    function test_partialRepayAndWithdraw() public {
        _open(1 ether);
        _borrow(ALICE, 8e18, 0.1 ether);
        vm.deal(ALICE, 1 ether);
        vm.prank(ALICE);
        d.pool.repayFor{value: 0.05 ether}(ALICE);
        assertApproxEqRel(d.pool.debtOf(ALICE), 0.05 ether, 0.01e18);
        // With half the debt gone, half the collateral can leave.
        vm.prank(ALICE);
        d.vault.withdrawCollateral(4e18, ALICE);
        assertEq(d.vault.collateralOf(ALICE), 4e18);
        // But not all of it.
        vm.prank(ALICE);
        vm.expectRevert(InkVaultCollateral.ExceedsMaxLtv.selector);
        d.vault.withdrawCollateral(4e18, ALICE);
    }

    // ---- Caps and LTV ----

    function test_maxLtvAndWalletCap() public {
        _open(1 ether);
        _give(ALICE, 40e18);
        vm.startPrank(ALICE);
        S.approve(address(d.vault), 40e18);
        d.vault.depositCollateral(40e18);
        // 40 SIPHON is worth about 2.1 ETH; 25% is far above the 0.1 ETH wallet cap.
        vm.expectRevert(InkVaultCollateral.ExceedsWalletCap.selector);
        d.vault.borrow(0.1001 ether);
        d.vault.borrow(0.1 ether);
        vm.stopPrank();

        // A small position hits max LTV first.
        _give(BOB, 1e18);
        vm.startPrank(BOB);
        S.approve(address(d.vault), 1e18);
        d.vault.depositCollateral(1e18);
        vm.expectRevert(InkVaultCollateral.ExceedsMaxLtv.selector);
        d.vault.borrow(0.02 ether); // about 38% LTV
        d.vault.borrow(0.013 ether); // about 24.7% LTV
        vm.stopPrank();
    }

    function test_globalDebtCap() public {
        _open(1 ether);
        _borrow(ALICE, 8e18, 0.1 ether);
        _borrow(BOB, 8e18, 0.1 ether);
        address carol = address(0xCA401);
        _borrow(carol, 8e18, 0.1 ether);
        address dan = address(0xDA4);
        _give(dan, 8e18);
        vm.startPrank(dan);
        S.approve(address(d.vault), 8e18);
        d.vault.depositCollateral(8e18);
        // 0.3 ETH is out; the global cap is 0.35, so 0.06 more is refused but 0.05 fits.
        vm.expectRevert(InkVaultCollateral.ExceedsGlobalCap.selector);
        d.vault.borrow(0.06 ether);
        d.vault.borrow(0.05 ether);
        vm.stopPrank();
        assertApproxEqRel(d.pool.totalDebt(), 0.35 ether, 0.001e18);
    }

    function test_depositCap() public {
        _open(1 ether);
        vm.deal(BOB, 1 ether);
        vm.prank(BOB);
        vm.expectRevert();
        d.pool.deposit{value: 0.1 ether}();
    }

    function test_maxBorrowView() public {
        _open(1 ether);
        _give(ALICE, 8e18);
        vm.startPrank(ALICE);
        S.approve(address(d.vault), 8e18);
        d.vault.depositCollateral(8e18);
        vm.stopPrank();
        uint256 maxB = d.vault.maxBorrow(ALICE);
        assertGt(maxB, 0.09 ether);
        assertLe(maxB, 0.1 ether, "wallet cap binds");
        vm.prank(ALICE);
        d.vault.borrow(maxB);
        assertEq(d.vault.maxBorrow(ALICE), 0);
    }

    // ---- Pause ----

    function test_pauseBehavior() public {
        _open(1 ether);
        _borrow(ALICE, 8e18, 0.1 ether);
        vm.startPrank(SAFE);
        d.vault.setBorrowPaused(true);
        d.vault.setCollateralPaused(true);
        vm.stopPrank();

        // New collateral from a wallet without debt is blocked; a borrower can still top up.
        _give(BOB, 1e18);
        vm.startPrank(BOB);
        S.approve(address(d.vault), 1e18);
        vm.expectRevert(InkVaultCollateral.CollateralPaused.selector);
        d.vault.depositCollateral(1e18);
        vm.stopPrank();
        _give(ALICE, 1e18);
        vm.startPrank(ALICE);
        S.approve(address(d.vault), 1e18);
        d.vault.depositCollateral(1e18);
        vm.expectRevert(InkVaultCollateral.BorrowPaused.selector);
        d.vault.borrow(0.01 ether);
        vm.stopPrank();

        // Repaying is never paused, and a debt-free withdrawal needs no oracle.
        vm.deal(ALICE, 1 ether);
        vm.startPrank(ALICE);
        d.pool.repayFor{value: 1 ether}(ALICE);
        d.vault.withdrawCollateral(9e18, ALICE);
        vm.stopPrank();
        assertEq(S.balanceOf(ALICE), 9e18);
    }

    // ---- Oracle protections ----

    function test_deviationTripsTheBreaker() public {
        _open(1 ether);
        _borrow(ALICE, 8e18, 0.1 ether);
        // Dump enough SIPHON to move the spot more than the 10% deviation bound.
        _dumpSiphon(150e18);
        (uint256 px, bool safe) = d.oracle.price();
        console2.log("price after dump", px);
        assertFalse(safe, "spot and TWAP diverge");
        vm.prank(ALICE);
        vm.expectRevert(InkVaultCollateral.OracleUnsafe.selector);
        d.vault.borrow(0.01 ether);
        // The TWAP has not moved, so nobody is liquidatable on a one-block dump.
        assertFalse(d.vault.isLiquidatable(ALICE));
        vm.expectRevert(InkVaultCollateral.NotLiquidatable.selector);
        d.vault.liquidate(ALICE, 0);
    }

    function test_pumpDoesNotEnableBorrowing() public {
        _open(1 ether);
        (uint256 before,) = d.oracle.price();
        _pumpSiphon(3_000_000e18);
        (uint256 after_, bool safe) = d.oracle.price();
        assertFalse(safe, "a pumped spot trips the breaker");
        assertLe(after_, before + 1e12, "lending price is min(spot, twap)");
        _give(ALICE, 8e18);
        vm.startPrank(ALICE);
        S.approve(address(d.vault), 8e18);
        d.vault.depositCollateral(8e18);
        vm.expectRevert(InkVaultCollateral.OracleUnsafe.selector);
        d.vault.borrow(0.1 ether);
        vm.stopPrank();
    }

    function test_stalenessAndGapRestart() public {
        _open(1 ether);
        (, bool safe) = d.oracle.price();
        assertTrue(safe);
        // Nobody pokes for 11 minutes: stale.
        vm.warp(block.timestamp + 11 minutes);
        (, safe) = d.oracle.price();
        assertFalse(safe);
        (, bool ready) = d.oracle.liquidationPrice();
        assertFalse(ready);
        // One poke does not restore trust: the gap restarted the TWAP coverage.
        d.oracle.poke();
        (, safe) = d.oracle.price();
        assertFalse(safe, "gap restarts coverage");
        _keeper(61);
        (, safe) = d.oracle.price();
        assertTrue(safe, "a full window of fresh observations restores it");
    }

    // ---- Liquidations ----

    function _borrowAtMax() internal returns (uint256 collateral) {
        _open(1 ether);
        (uint256 px,) = d.oracle.price();
        // Collateral worth about 0.4016 ETH, so 0.1 ETH of debt sits just under the 25% max LTV.
        collateral = 0.4016 ether * 1e18 / px;
        _borrow(ALICE, collateral, 0.1 ether);
    }

    function _waitLiquidatable() internal returns (uint256 minutes_) {
        while (!d.vault.isLiquidatable(ALICE) && minutes_ < 240) {
            _keeper(1);
            minutes_++;
        }
        assertTrue(d.vault.isLiquidatable(ALICE), "never became liquidatable");
    }

    function test_siphonCrashLiquidates() public {
        uint256 collateral = _borrowAtMax();
        _dumpSiphon(300e18);
        uint256 minutes_ = _waitLiquidatable();
        console2.log("minutes until liquidatable (SIPHON crash)", minutes_);
        uint256 lendersBefore = d.pool.totalAssets();
        uint256 callerBefore = address(this).balance;
        uint256 aliceBefore = ALICE.balance;
        _nextBlock();
        d.vault.liquidate(ALICE, d.liquidator.quoteSell(collateral) * 99 / 100);
        assertEq(d.pool.debtOf(ALICE), 0);
        assertEq(d.vault.collateralOf(ALICE), 0);
        assertGt(address(this).balance, callerBefore, "caller reward");
        console2.log("caller reward", address(this).balance - callerBefore);
        console2.log("borrower surplus", ALICE.balance - aliceBefore);
        console2.log("lenders' change", int256(d.pool.totalAssets()) - int256(lendersBefore));
        assertGe(d.pool.totalAssets(), lendersBefore - 0.001 ether, "lenders are made whole");
    }

    function test_hktCrashLiquidates() public {
        uint256 collateral = _borrowAtMax();
        // The same crash through the second hop: dump HKT for ETH.
        _giveHkt(address(trader), 6_000_000e18);
        trader.sellHkt(6_000_000e18);
        uint256 minutes_ = _waitLiquidatable();
        console2.log("minutes until liquidatable (HKT crash)", minutes_);
        _nextBlock();
        d.vault.liquidate(ALICE, d.liquidator.quoteSell(collateral) * 99 / 100);
        assertEq(d.pool.debtOf(ALICE), 0);
        assertEq(d.vault.collateralOf(ALICE), 0);
    }

    function test_deepCrashWritesOffBadDebt() public {
        _borrowAtMax();
        _dumpSiphon(800e18);
        _giveHkt(address(trader), 15_000_000e18);
        trader.sellHkt(15_000_000e18);
        _waitLiquidatable();
        uint256 lendersBefore = d.pool.totalAssets();
        _nextBlock();
        // The sale floor may block while the spot is far below the TWAP; keep the keeper running
        // until the TWAP catches down and the sale can clear the floor.
        uint256 tries;
        while (true) {
            try d.vault.liquidate(ALICE, 0) {
                break;
            } catch {
                _keeper(5);
                _nextBlock();
                require(++tries < 60, "liquidation never cleared");
            }
        }
        assertEq(d.pool.debtOf(ALICE), 0, "bad debt is written off");
        console2.log("lenders' loss", lendersBefore - d.pool.totalAssets());
        assertLt(d.pool.totalAssets(), lendersBefore, "a deep two-hop crash can hurt lenders");
        assertGt(d.pool.totalAssets(), lendersBefore - 0.1 ether, "loss is bounded by the debt cap");
    }

    function test_liquidationSlippageProtection() public {
        uint256 collateral = _borrowAtMax();
        _dumpSiphon(300e18);
        _waitLiquidatable();
        _nextBlock();
        uint256 quote = d.liquidator.quoteSell(collateral);
        vm.expectRevert();
        d.vault.liquidate(ALICE, quote * 2);
        // And a sane floor still works afterwards.
        _nextBlock();
        d.vault.liquidate(ALICE, quote * 95 / 100);
        assertEq(d.pool.debtOf(ALICE), 0);
    }

    function test_healthyPositionCannotBeLiquidated() public {
        _open(1 ether);
        _borrow(ALICE, 8e18, 0.1 ether);
        assertFalse(d.vault.isLiquidatable(ALICE));
        vm.expectRevert(InkVaultCollateral.NotLiquidatable.selector);
        d.vault.liquidate(ALICE, 0);
        vm.expectRevert(InkVaultCollateral.NoCollateral.selector);
        d.vault.liquidate(BOB, 0);
    }

    // ---- Access control and wiring ----

    function test_liquidatorAccessControl() public {
        _open(1 ether);
        _give(address(d.liquidator), 1e18);
        vm.expectRevert();
        d.liquidator.sellCollateral(1e18, 0, address(this));
        vm.expectRevert();
        d.liquidator.setVault(address(this));
        vm.expectRevert();
        d.liquidator.sweep(SiphonPools.SIPHON, address(this), 1e18);
        vm.startPrank(SAFE);
        d.liquidator.sweep(SiphonPools.SIPHON, SAFE, 1e18);
        vm.expectRevert();
        d.liquidator.setVault(address(0));
        vm.stopPrank();
        assertEq(S.balanceOf(SAFE), 1e18);
        // Native ETH is only accepted from the pool manager.
        vm.deal(address(this), 1 ether);
        (bool ok,) = address(d.liquidator).call{value: 0.1 ether}("");
        assertFalse(ok);
    }

    function test_adminAccessControl() public {
        _open(1 ether);
        vm.expectRevert();
        d.vault.setGlobalDebtCap(100 ether);
        vm.expectRevert();
        d.vault.setLtvParams(9_000, 9_500);
        vm.expectRevert();
        d.oracle.setTwapWindow(5 minutes);
        vm.expectRevert();
        d.oracle.setMaxDeviationBps(10);
        vm.startPrank(SAFE);
        vm.expectRevert();
        d.oracle.setTwapWindow(5 minutes); // below the hard bound even for the owner
        vm.expectRevert();
        d.oracle.setMaxStaleness(30 minutes); // more than a third of the 1h window
        d.oracle.setMaxDeviationBps(1_500);
        assertEq(d.oracle.maxDeviationBps(), 1_500);
        vm.stopPrank();
    }

    function test_wrongTokenPartsAreRefused() public {
        _open(1 ether);
        InkVaultOracle wiredOracle = new InkVaultOracle(address(this));
        InkVaultLiquidator wiredLiquidator = new InkVaultLiquidator(address(d.vault), address(this));
        InkVaultCollateral wiredVault = new InkVaultCollateral(A.WIRED, A.WETH);
        vm.startPrank(SAFE);
        vm.expectRevert(InkVaultCollateral.WrongToken.selector);
        d.vault.setOracle(address(wiredOracle));
        vm.expectRevert(InkVaultCollateral.WrongToken.selector);
        d.vault.setLiquidator(address(wiredLiquidator));
        vm.expectRevert(InkVaultCollateral.WrongToken.selector);
        d.vault.upgradeToAndCall(address(wiredVault), "");
        vm.stopPrank();
    }

    function test_hktAntiMevOneSwapPerBlock() public {
        _giveHkt(address(trader), 20_000e18);
        trader.sellHkt(10_000e18);
        // A second HKT-pool swap in the same block is refused by the hook's anti-MEV module.
        vm.expectRevert();
        trader.sellHkt(10_000e18);
        _nextBlock();
        trader.sellHkt(10_000e18);
    }

    function test_hookMaxSwapAndCollateralCap() public {
        _open(1 ether);
        // The hook refuses a swap above 1% of supply (about 95.17 SIPHON at this block).
        _give(address(trader), 96e18);
        vm.expectRevert();
        trader.sellSiphon(96e18);
        _nextBlock();
        trader.sellSiphon(95e18);
        // So no position may hold more than the cap: a liquidation sells it all in one swap.
        _give(ALICE, 60e18);
        vm.startPrank(ALICE);
        S.approve(address(d.vault), 60e18);
        vm.expectRevert();
        d.vault.depositCollateral(50e18 + 1);
        d.vault.depositCollateral(50e18);
        vm.expectRevert();
        d.vault.depositCollateral(1);
        vm.stopPrank();
        // The owner can lower the cap but never raise it near the hook limit.
        vm.startPrank(SAFE);
        vm.expectRevert();
        d.vault.setCollateralCapPerWallet(91e18);
        d.vault.setCollateralCapPerWallet(40e18);
        vm.stopPrank();
        vm.expectRevert();
        d.vault.setCollateralCapPerWallet(40e18);
    }

    function test_borrowerCanTopUpDuringCrash() public {
        _borrowAtMax();
        _dumpSiphon(300e18);
        _waitLiquidatable();
        // Adding collateral is allowed while the breaker is tripped, and it saves the position.
        _give(ALICE, 20e18);
        vm.startPrank(ALICE);
        S.approve(address(d.vault), 20e18);
        d.vault.depositCollateral(20e18);
        vm.stopPrank();
        assertFalse(d.vault.isLiquidatable(ALICE));
        vm.expectRevert(InkVaultCollateral.NotLiquidatable.selector);
        d.vault.liquidate(ALICE, 0);
    }

    function test_combinedMoveLiquidates() public {
        uint256 collateral = _borrowAtMax();
        // A moderate fall in each hop compounds: SIPHON down against HKT and HKT down against ETH.
        _dumpSiphon(150e18);
        _giveHkt(address(trader), 3_000_000e18);
        trader.sellHkt(3_000_000e18);
        _waitLiquidatable();
        _nextBlock();
        d.vault.liquidate(ALICE, d.liquidator.quoteSell(collateral) * 95 / 100);
        assertEq(d.pool.debtOf(ALICE), 0);
    }

    function test_pokeIsPermissionlessAndRateLimited() public {
        _open(1 ether);
        uint256 last = d.oracle.lastObservation();
        uint256 count = d.oracle.observationCount();
        vm.prank(BOB);
        d.oracle.poke();
        assertEq(d.oracle.lastObservation(), last, "inside the minimum interval it is a no-op");
        assertEq(d.oracle.observationCount(), count);
        vm.warp(block.timestamp + 61);
        vm.prank(BOB);
        d.oracle.poke();
        assertGt(d.oracle.lastObservation(), last);
    }

    receive() external payable {}
}
