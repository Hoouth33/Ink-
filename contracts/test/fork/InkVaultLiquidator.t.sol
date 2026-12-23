// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {RiskForkBase} from "./RiskForkBase.sol";
import {InkVaultLiquidator} from "../../src/InkVaultLiquidator.sol";
import {InkVaultOracle} from "../../src/InkVaultOracle.sol";
import {IInkVaultLiquidator} from "../../src/interfaces/IInkVaultLiquidator.sol";

contract InkVaultLiquidatorForkTest is RiskForkBase {
    InkVaultLiquidator liq;
    address owner = makeAddr("owner");
    address vault = makeAddr("vault");
    address recipient = makeAddr("recipient");

    function setUp() public {
        _fork();
        liq = new InkVaultLiquidator(vault, owner);
    }

    /// @dev Move `amount` of HOLDER's real WIRED into the liquidator, as the vault would.
    function _fund(uint256 amount) internal {
        vm.prank(HOLDER);
        WIRED.transfer(address(liq), amount);
    }

    function _sell(uint256 amountIn, uint256 minOut) internal returns (uint256) {
        vm.prank(vault);
        return liq.sellCollateral(amountIn, minOut, recipient);
    }

    function _assertEmpty() internal view {
        assertEq(WIRED.balanceOf(address(liq)), 0, "no WIRED left");
        assertEq(WETH.balanceOf(address(liq)), 0, "no WETH left");
        assertEq(address(liq).balance, 0, "no ETH left");
    }

    function test_constructor() public view {
        assertTrue(WIRED.skipNFT(address(liq)));
        assertEq(liq.vault(), vault);
        assertEq(liq.owner(), owner);
    }

    /// @notice 1, 3 and 6 WIRED from the same starting state; quote within 1% and price impact logged.
    function test_sellSizesMatchQuote() public {
        uint256[3] memory sizes = [uint256(1e18), 3e18, 6e18];
        uint256 spotGross = _grossSpot();
        console2.log("gross spot (wei per WIRED)", spotGross);
        for (uint256 i = 0; i < sizes.length; i++) {
            uint256 snap = vm.snapshotState();
            uint256 amountIn = sizes[i];
            uint256 quote = liq.quoteSell(amountIn);
            _fund(amountIn);
            uint256 before = WETH.balanceOf(recipient);
            uint256 out = _sell(amountIn, quote * 99 / 100);
            assertEq(WETH.balanceOf(recipient) - before, out, "recipient got the proceeds");
            _assertEmpty();

            uint256 diffBps = _bpsDiff(out, quote);
            uint256 lossBps = 10_000 - out * 10_000 * 1e18 / (spotGross * amountIn);
            console2.log("WIRED sold", amountIn / 1e18);
            console2.log("  WETH out", out);
            console2.log("  quote   ", quote);
            console2.log("  quote error (bps)", diffBps);
            console2.log("  loss vs gross spot incl. 3% fee (bps)", lossBps);
            assertLe(diffBps, 100, "quote within 1%");
            vm.revertToState(snap);
        }
    }

    function test_quoteIsExactWhenNoProtocolFee() public {
        uint256 quote = liq.quoteSell(2.5e18);
        _fund(2.5e18);
        assertEq(_sell(2.5e18, 0), quote);
    }

    function test_quoteZero() public view {
        assertEq(liq.quoteSell(0), 0);
    }

    function test_emitsSold() public {
        uint256 quote = liq.quoteSell(1e18);
        _fund(1e18);
        vm.expectEmit(address(liq));
        emit IInkVaultLiquidator.Sold(1e18, quote, recipient);
        _sell(1e18, 0);
    }

    function test_revertsBelowMinWethOut() public {
        uint256 quote = liq.quoteSell(1e18);
        _fund(1e18);
        vm.expectRevert(abi.encodeWithSelector(InkVaultLiquidator.Slippage.selector, quote, quote + 1));
        _sell(1e18, quote + 1);
        // Nothing moved: the WIRED is still there for a retry.
        assertEq(WIRED.balanceOf(address(liq)), 1e18);
        assertEq(_sell(1e18, quote), quote);
        _assertEmpty();
    }

    function test_rejectsNonVault() public {
        _fund(1e18);
        vm.expectRevert(InkVaultLiquidator.NotVault.selector);
        liq.sellCollateral(1e18, 0, recipient);
        vm.prank(owner);
        vm.expectRevert(InkVaultLiquidator.NotVault.selector);
        liq.sellCollateral(1e18, 0, recipient);
    }

    function test_rejectsDirectCallback() public {
        vm.expectRevert(InkVaultLiquidator.NotPoolManager.selector);
        liq.unlockCallback(abi.encode(InkVaultLiquidator.SellData(1e18, 0, address(this))));
    }

    function test_revertsWithoutCollateral() public {
        _fund(1e18);
        vm.expectRevert(abi.encodeWithSelector(InkVaultLiquidator.InsufficientWired.selector, 1e18, 2e18));
        _sell(2e18, 0);
        vm.expectRevert(InkVaultLiquidator.ZeroAmount.selector);
        _sell(0, 0);
    }

    function test_sellsOnlyAmountInAndOwnerSweepsRest() public {
        _fund(2e18);
        _sell(1e18, 0);
        assertEq(WIRED.balanceOf(address(liq)), 1e18);
        vm.prank(owner);
        liq.sweep(address(WIRED), owner, 1e18);
        _assertEmpty();
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(this)));
        liq.sweep(address(WIRED), owner, 0);
    }

    function test_setVault() public {
        address newVault = makeAddr("newVault");
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(this)));
        liq.setVault(newVault);
        vm.prank(owner);
        liq.setVault(newVault);
        _fund(1e18);
        vm.prank(vault);
        vm.expectRevert(InkVaultLiquidator.NotVault.selector);
        liq.sellCollateral(1e18, 0, recipient);
        vm.prank(newVault);
        liq.sellCollateral(1e18, 0, recipient);
        _assertEmpty();
    }

    function test_quoteTracksMovedPool() public {
        _pushUp(10 ether);
        uint256 q = liq.quoteSell(3e18);
        _fund(3e18);
        uint256 out = _sell(3e18, 0);
        assertLe(_bpsDiff(out, q), 100);
        _pushDown(5e18);
        q = liq.quoteSell(3e18);
        deal(address(WIRED), address(liq), 3e18);
        out = _sell(3e18, 0);
        assertLe(_bpsDiff(out, q), 100);
    }

    // ---- Crash scenario ----

    /// @notice Push spot down ~30% with real sells, then liquidate 6 WIRED.
    function test_crashThenSixWiredStillClears() public {
        InkVaultOracle oracle = new InkVaultOracle(owner);
        for (uint256 i = 0; i < 7; i++) {
            vm.warp(block.timestamp + 5 minutes);
            oracle.poke();
        }
        (uint256 priceBefore, bool safeBefore) = oracle.price();
        assertTrue(safeBefore);
        uint256 spotBefore = _grossSpot();

        // Panic sellers dump WIRED in a few chunks.
        uint256 dumped;
        while (_grossSpot() * 10_000 > spotBefore * 7_000) {
            _pushDown(0.5e18);
            dumped += 0.5e18;
        }
        uint256 spotAfter = _grossSpot();
        uint256 dropBps = 10_000 - spotAfter * 10_000 / spotBefore;
        (uint256 priceAfter, bool safeAfter) = oracle.price();
        console2.log("WIRED dumped to crash the pool", dumped);
        console2.log("gross spot before / after", spotBefore, spotAfter);
        console2.log("spot drop (bps)", dropBps);
        console2.log("oracle price before / after (net)", priceBefore, priceAfter);
        console2.log("oracle safe after crash", safeAfter);
        assertGe(dropBps, 3_000);
        assertFalse(safeAfter, "breaker trips");
        assertEq(priceAfter, oracle.spotPrice(), "lending price follows the crashed spot");

        // Liquidation of 6 WIRED still clears.
        uint256 quote = liq.quoteSell(6e18);
        deal(address(WIRED), address(liq), 6e18);
        uint256 out = _sell(6e18, quote * 99 / 100);
        _assertEmpty();
        console2.log("6 WIRED proceeds after crash", out);
        console2.log("  quote", quote);
        console2.log("  per WIRED", out / 6);
        console2.log("  loss vs crashed gross spot (bps)", 10_000 - out * 10_000 / (spotAfter * 6));
        // Debt that 6 WIRED could back at the 50% liquidation LTV, valued at the crashed oracle price.
        uint256 debtAtLiq = priceAfter * 6 / 2;
        console2.log("  debt at 50% LTV of crashed collateral", debtAtLiq);
        assertLe(_bpsDiff(out, quote), 100);
        assertGt(out, debtAtLiq, "proceeds cover a debt at the liquidation threshold");
        // DESIGN.md sizing: the whole 5 ETH book backed by ~6 WIRED at 35% LTV before the crash.
        uint256 bookDebt = priceBefore * 6 * 3_500 / 10_000;
        console2.log("  debt of 6 WIRED borrowed at 35% LTV pre-crash", bookDebt);
        console2.log("  surplus (wei, negative = bad debt)", out > bookDebt ? out - bookDebt : 0);
        assertGt(out, bookDebt, "full sale covers debt taken at max LTV before the crash");
    }
}
