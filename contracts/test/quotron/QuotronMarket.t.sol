// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/Test.sol";
import {QuotronBase, IQuotronAdmin} from "./QuotronBase.sol";
import {InkVaultCollateral} from "../../src/InkVaultCollateral.sol";
import {InkVaultLiquidator} from "../../src/InkVaultLiquidator.sol";
import {InkVaultOracle} from "../../src/InkVaultOracle.sol";
import {InkAddresses as A} from "../../src/libraries/InkAddresses.sol";
import {QuotronCollateral} from "../../src/quotron/QuotronContracts.sol";
import {PoolKey} from "../../src/interfaces/external/IUniswapV4.sol";
import {QuotronPool} from "../../src/libraries/QuotronPool.sol";

interface ILiquidityManager {
    struct Change {
        PoolKey key;
        int24 tickLower;
        int24 tickUpper;
        int256 liquidityDelta;
        uint256 max0In;
        uint256 max1In;
        uint256 min0Out;
        uint256 min1Out;
    }

    function modifyLiquidity(Change calldata change) external payable returns (int256, int256);
    function positionLiquidity(PoolKey calldata key, int24 lower, int24 upper) external view returns (uint128);
    function owner() external view returns (address);
}

/// @notice The whole QUOTRON pool against the real token and the real market.
contract QuotronMarketTest is QuotronBase {
    address constant ALICE = address(0xA11CE77);

    function setUp() public {
        _fork();
    }

    function test_poolKeyMatchesTheRealPool() public view {
        assertEq(keccak256(abi.encode(QuotronPool.key())), QuotronPool.POOL_ID);
        assertGt(QuotronPool.liquidity(), 0);
        console2.log("spot, wei per QUOTRON", QuotronPool.grossSpot());
        console2.log("sell fee pips", QuotronPool.sellFeePips());
    }

    function test_quoteMatchesARealSale() public {
        uint256[4] memory amounts = [uint256(0.1e18), 1e18, 5e18, 15e18];
        for (uint256 i; i < amounts.length; i++) {
            uint256 snap = vm.snapshotState();
            uint256 quote = QuotronPool.quoteSell(amounts[i]);
            uint256 got = _dump(amounts[i]);
            console2.log("sold (milli), ETH out", amounts[i] / 1e15, got);
            assertApproxEqRel(got, quote, 0.0001e18);
            vm.revertToState(snap);
        }
    }

    function test_fullCycle() public {
        _open(2 ether);
        _borrow(ALICE, 1.5e18, 0.5 ether);
        assertEq(ALICE.balance, 0.5 ether);
        assertEq(IQuotronAdmin(address(Q)).darkBalanceOf(address(d.vault)), 0, "the vault holds no NFTs");
        vm.warp(block.timestamp + 5 minutes);
        vm.deal(ALICE, 1 ether);
        vm.startPrank(ALICE);
        d.pool.repayFor{value: 1 ether}(ALICE);
        d.vault.withdrawCollateral(1.5e18, ALICE);
        vm.stopPrank();
        assertEq(Q.balanceOf(ALICE), 1.5e18);
        assertEq(IQuotronAdmin(address(Q)).darkBalanceOf(ALICE), 1, "a new NFT for the whole token");
        uint256 shares = d.pool.sharesOf(LENDER);
        vm.prank(LENDER);
        d.pool.withdraw(shares, payable(LENDER));
        assertGe(LENDER.balance, 2 ether);
    }

    function test_crashLiquidates() public {
        _open(2 ether);
        (uint256 price,) = d.oracle.price();
        _borrow(ALICE, 0.6 ether * 1e18 * 10_000 / (price * 3490), 0.6 ether);
        _dump(8e18);
        uint256 minutes_;
        while (!d.vault.isLiquidatable(ALICE) && minutes_ < 60) {
            _keeper(1);
            minutes_++;
        }
        console2.log("minutes until liquidatable", minutes_);
        uint256 lenders = d.pool.totalAssets();
        uint256 before = address(this).balance;
        d.vault.liquidate(ALICE, d.liquidator.quoteSell(d.vault.collateralOf(ALICE)) * 99 / 100);
        assertEq(d.pool.debtOf(ALICE), 0);
        assertGt(address(this).balance, before, "reward");
        console2.log("lenders' change", int256(d.pool.totalAssets()) - int256(lenders));
    }

    function test_atomicDumpAndPumpDoNothing() public {
        _open(2 ether);
        (uint256 price,) = d.oracle.price();
        _borrow(ALICE, 0.6 ether * 1e18 * 10_000 / (price * 3490), 0.6 ether);
        _dump(30e18);
        vm.expectRevert(InkVaultCollateral.NotLiquidatable.selector);
        d.vault.liquidate(ALICE, 0);
        _pump(200 ether);
        assertLe(d.vault.maxBorrow(address(0xE71)), 0);
        (uint256 after_,) = d.oracle.price();
        assertLe(after_, price + 1e12);
    }

    /// What a pause does with loans open: new loans stop, repaying works, but the collateral is stuck until it ends.
    function test_pause() public {
        _open(2 ether);
        (uint256 price,) = d.oracle.price();
        _borrow(ALICE, 0.6 ether * 1e18 * 10_000 / (price * 3490), 0.5 ether);
        address owner = IQuotronAdmin(address(Q)).owner();
        vm.prank(owner);
        IQuotronAdmin(address(Q)).setPaused(true);

        (, bool safe) = d.oracle.price();
        assertFalse(safe);
        (, bool ready) = d.oracle.liquidationPrice();
        assertFalse(ready, "nothing can be sold");
        vm.prank(ALICE);
        vm.expectRevert(InkVaultCollateral.OracleUnsafe.selector);
        d.vault.borrow(0.05 ether);

        vm.deal(ALICE, 1 ether);
        vm.startPrank(ALICE);
        d.pool.repayFor{value: 1 ether}(ALICE);
        uint256 collateral = d.vault.collateralOf(ALICE);
        vm.expectRevert();
        d.vault.withdrawCollateral(collateral, ALICE);
        vm.stopPrank();

        vm.prank(owner);
        IQuotronAdmin(address(Q)).setPaused(false);
        vm.prank(ALICE);
        d.vault.withdrawCollateral(collateral, ALICE);
        assertEq(Q.balanceOf(ALICE), collateral);
    }

    /// The QUOTRON team can take all the liquidity out of the only market at any time. New loans stop, but open ones
    /// can no longer be liquidated, so lenders depend on borrowers repaying.
    function test_teamCanRemoveTheMarket() public {
        _open(2 ether);
        (uint256 price,) = d.oracle.price();
        _borrow(ALICE, 0.6 ether * 1e18 * 10_000 / (price * 3490), 0.6 ether);

        _dump(8e18); // the price falls and the loan becomes unsafe
        _keeper(40);
        assertTrue(d.vault.isLiquidatable(ALICE));

        ILiquidityManager manager = ILiquidityManager(0x2CE6D603E4374bB4F8FD5Bcd1CC8a1194877409f);
        PoolKey memory key = QuotronPool.key();
        int24 lower = -887220;
        int24 upper = 887220;
        uint128 position = manager.positionLiquidity(key, lower, upper);
        console2.log("team's full-range liquidity / all active", position, QuotronPool.liquidity());
        assertGt(position, 0);
        address team = manager.owner();
        uint256 before = team.balance;
        vm.prank(team);
        manager.modifyLiquidity(ILiquidityManager.Change(key, lower, upper, -int256(uint256(position)), 0, 0, 0, 0));
        console2.log("ETH taken out", team.balance - before);
        console2.log("liquidity left", QuotronPool.liquidity());

        (, bool safe) = d.oracle.price();
        assertFalse(safe, "no new loans");
        assertTrue(d.vault.isLiquidatable(ALICE));
        vm.expectRevert();
        d.vault.liquidate(ALICE, 0);
    }

    ILiquidityManager constant MANAGER = ILiquidityManager(0x2CE6D603E4374bB4F8FD5Bcd1CC8a1194877409f);

    function _changeLiquidity(int24 lower, int24 upper, int256 delta, uint256 maxEth, uint256 maxQuotron) internal {
        address team = MANAGER.owner();
        vm.deal(team, 1_000 ether);
        vm.prank(team);
        MANAGER.modifyLiquidity{value: maxEth}(
            ILiquidityManager.Change(QuotronPool.key(), lower, upper, delta, maxEth, maxQuotron, 0, 0)
        );
    }

    function test_lendingStopsWhenATenthOfTheLiquidityLeaves() public {
        _open(2 ether);
        uint256 full = QuotronPool.fullRangeLiquidity();
        assertEq(full, QuotronPool.liquidity(), "the position is the whole pool");
        _changeLiquidity(-887220, 887220, -int256(full * 9 / 100), 0, 0);
        (, bool safe) = d.oracle.price();
        assertTrue(safe, "9% gone");
        _changeLiquidity(-887220, 887220, -int256(full * 2 / 100), 0, 0);
        (, safe) = d.oracle.price();
        assertFalse(safe, "11% gone");
    }

    /// Moving the same money into a narrow range raises the active liquidity but leaves nothing below the range.
    function test_lendingStopsWhenLiquidityMovesToANarrowRange() public {
        _open(2 ether);
        uint256 full = QuotronPool.fullRangeLiquidity();
        address team = MANAGER.owner();
        vm.prank(team);
        Q.approve(address(MANAGER), type(uint256).max);
        _changeLiquidity(-887220, 887220, -int256(full), 0, 0);
        _give(team, 100e18);
        // about 25% to each side of the current price
        int24 tick = -7380;
        _changeLiquidity(tick - 2400, tick + 2400, int256(full * 5), 500 ether, 500e18);
        assertGt(QuotronPool.liquidity(), full, "active liquidity went up");
        (, bool safe) = d.oracle.price();
        assertFalse(safe);
    }

    function test_wiredPartsAreRefused() public {
        _open(2 ether);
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
        d.vault.upgradeToAndCall(address(new QuotronCollateral(A.WETH)), ""); // the right one still works
        vm.stopPrank();
    }

    function test_noLendingRightAfterAPause() public {
        _open(2 ether);
        address owner = IQuotronAdmin(address(Q)).owner();
        vm.prank(owner);
        IQuotronAdmin(address(Q)).setPaused(true);
        _keeper(60); // the keeper keeps recording the frozen price
        vm.prank(owner);
        IQuotronAdmin(address(Q)).setPaused(false);
        (, bool safe) = d.oracle.price();
        (, bool ready) = d.oracle.liquidationPrice();
        assertFalse(safe);
        assertFalse(ready);
        _keeper(31);
        (, safe) = d.oracle.price();
        assertTrue(safe, "after 30 minutes of real prices");
    }

    receive() external payable {}
}
