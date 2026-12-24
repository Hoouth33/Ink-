// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {StdStorage, stdStorage} from "forge-std/Test.sol";
import {console2} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {RiskForkBase} from "./RiskForkBase.sol";
import {InkVaultOracle} from "../../src/InkVaultOracle.sol";
import {InkAddresses as A} from "../../src/libraries/InkAddresses.sol";
import {WiredPool} from "../../src/libraries/WiredPool.sol";
import {IInkVaultOracle} from "../../src/interfaces/IInkVaultOracle.sol";

contract InkVaultOracleForkTest is RiskForkBase {
    using stdStorage for StdStorage;

    InkVaultOracle oracle;
    address owner = makeAddr("owner");

    function setUp() public {
        _fork();
        oracle = new InkVaultOracle(owner);
    }

    /// @dev Poke every 5 minutes for `minutes_` minutes (the keeper's cadence).
    function _keeper(uint256 minutes_) internal {
        for (uint256 i = 0; i < minutes_ / 5; i++) {
            vm.warp(block.timestamp + 5 minutes);
            vm.roll(block.number + 150);
            oracle.poke();
        }
    }

    // ---- Basics ----

    function test_defaults() public view {
        assertEq(oracle.twapWindow(), 30 minutes);
        assertEq(oracle.maxDeviationBps(), 1500);
        assertEq(oracle.maxStaleness(), 10 minutes);
        assertEq(oracle.hookFeeBps(), 300);
        assertEq(oracle.owner(), owner);
        assertEq(oracle.observationCount(), 1);
        assertEq(oracle.lastObservation(), block.timestamp);
    }

    function test_spotIsNetOfHookFee() public view {
        uint256 gross = _grossSpot();
        assertEq(oracle.spotPrice(), _net(gross));
        console2.log("gross spot (wei per WIRED)", gross);
        console2.log("net spot   (wei per WIRED)", oracle.spotPrice());
        assertApproxEqRel(gross, 2.4228e18, 0.0001e18); // DESIGN.md: 2.4228 ETH
    }

    function test_pokeRespectsMinInterval() public {
        vm.warp(block.timestamp + 59);
        oracle.poke();
        assertEq(oracle.observationCount(), 1);
        vm.warp(block.timestamp + 1);
        oracle.poke();
        assertEq(oracle.observationCount(), 2);
        // Many pokes in one block: still one observation.
        for (uint256 i = 0; i < 20; i++) {
            oracle.poke();
        }
        assertEq(oracle.observationCount(), 2);
    }

    function test_ringBufferWraps() public {
        uint256 cap = oracle.CAPACITY();
        for (uint256 i = 0; i < cap + 10; i++) {
            vm.warp(block.timestamp + 60);
            oracle.poke();
        }
        assertEq(oracle.observationCount(), cap);
        (uint256 newestTs,,) = oracle.observation(0);
        (uint256 oldestTs,,) = oracle.observation(cap - 1);
        assertEq(newestTs, block.timestamp);
        assertEq(newestTs - oldestTs, (cap - 1) * 60);
        (uint256 p, bool safe) = oracle.price();
        assertTrue(safe);
        assertEq(p, oracle.spotPrice());
    }

    // ---- Coverage and staleness ----

    function test_notEnoughObservations() public {
        (uint256 p, bool safe) = oracle.price();
        assertFalse(safe, "fresh deploy covers no window");
        assertEq(p, oracle.spotPrice(), "price still usable for liquidations");

        _keeper(25);
        (, safe) = oracle.price();
        assertFalse(safe, "25 minutes < 30 minute window");

        _keeper(5);
        (, safe) = oracle.price();
        assertTrue(safe, "30 minutes covered");
    }

    function test_staleness() public {
        _keeper(30);
        (, bool safe) = oracle.price();
        assertTrue(safe);

        vm.warp(block.timestamp + 10 minutes);
        (, safe) = oracle.price();
        assertTrue(safe, "exactly maxStaleness is still fresh");

        vm.warp(block.timestamp + 1);
        (, safe) = oracle.price();
        assertFalse(safe, "stale");

        oracle.poke();
        (, safe) = oracle.price();
        assertFalse(safe, "one observation after a gap does not cover the window");
        (, bool ready) = oracle.liquidationPrice();
        assertFalse(ready);

        _keeper(25);
        (, safe) = oracle.price();
        assertFalse(safe, "25 minutes since the gap");
        _keeper(5);
        (, safe) = oracle.price();
        assertTrue(safe, "a full window without gaps");
        (, ready) = oracle.liquidationPrice();
        assertTrue(ready);
    }

    // ---- TWAP math with real price moves ----

    /// @dev Settings the owner cannot reach, to keep the arithmetic below short.
    function _force(string memory getter, uint256 value) internal {
        stdstore.target(address(oracle)).sig(getter).checked_write(value);
    }

    function test_twapMath() public {
        _force("maxStaleness()", 20 minutes); // this test pokes every 10 minutes and then waits 15
        uint256 t0 = block.timestamp;
        uint256 s0 = _grossSpot();

        vm.warp(t0 + 10 minutes);
        _pushUp(3 ether);
        uint256 s1 = _grossSpot();
        oracle.poke();

        vm.warp(t0 + 20 minutes);
        _pushDown(2e18);
        oracle.poke();
        // The fall is larger than MAX_STEP_BPS, so the record is clamped to -10%.
        (, uint256 s2,) = oracle.observation(0);
        assertEq(s2, s1 * 9_000 / 10_000);
        assertLt(_grossSpot(), s2);

        vm.warp(t0 + 35 minutes);
        // window [t0+5m, t0+35m]: s0 for 5m, s1 for 10m, s2 for 15m
        uint256 expected = (s0 * 300 + s1 * 600 + s2 * 900) / 1800;
        assertEq(oracle.twapPrice(), _net(expected));
        assertGt(s1, s0);
        assertLt(s2, s1);

        (uint256 p, bool safe) = oracle.price();
        uint256 spotNet = oracle.spotPrice();
        assertEq(p, spotNet < _net(expected) ? spotNet : _net(expected), "price = min(spot, twap)");
        assertTrue(safe);

        // Window shorter than history: [t0+25m, t0+35m] is all s2.
        _force("twapWindow()", 10 minutes);
        assertEq(oracle.twapPrice(), _net(s2));

        // Start inside the first segment exercises the binary search: [t0+5m, t0+35m] again with a 30m window
        // but queried 1 second later.
        _force("twapWindow()", 30 minutes);
        vm.warp(t0 + 35 minutes + 1);
        expected = (s0 * 299 + s1 * 600 + s2 * 901) / 1800;
        assertEq(oracle.twapPrice(), _net(expected));
    }

    function test_twapWithoutCoverageAveragesAvailableHistory() public {
        uint256 t0 = block.timestamp;
        uint256 s0 = _grossSpot();
        vm.warp(t0 + 4 minutes);
        _pushUp(2 ether);
        uint256 s1 = _grossSpot();
        oracle.poke();
        vm.warp(t0 + 10 minutes);
        uint256 expected = (s0 * 240 + s1 * 360) / 600;
        assertEq(oracle.twapPrice(), _net(expected));
        (, bool safe) = oracle.price();
        assertFalse(safe);
    }

    // ---- Circuit breaker on large real swaps ----

    function test_circuitBreakerOnLargeBuy() public {
        _keeper(30);
        uint256 twapBefore = oracle.twapPrice();

        uint256 spent = 15 ether;
        uint256 got = _pushUp(spent);
        uint256 spotAfter = oracle.spotPrice();
        console2.log("buy WETH in", spent, "WIRED out", got);
        console2.log("spot move bps (up)", _bpsDiff(spotAfter, twapBefore));
        assertGt(spotAfter * 10_000, twapBefore * 11_500, "moved more than 15%");

        (uint256 p, bool safe) = oracle.price();
        assertFalse(safe, "breaker trips");
        assertEq(p, oracle.twapPrice(), "price stays at the lower twap");
        assertEq(p, twapBefore, "twap unchanged within the block");

        vm.warp(block.timestamp + 5 minutes);
        vm.expectEmit(address(oracle));
        emit IInkVaultOracle.CircuitBreaker(true, oracle.spotPrice(), oracle.twapPrice());
        oracle.poke();
        assertTrue(oracle.tripped());
    }

    function test_circuitBreakerOnLargeSell() public {
        _keeper(30);
        uint256 twapBefore = oracle.twapPrice();

        _pushDown(4e18);
        uint256 spotAfter = oracle.spotPrice();
        console2.log("spot move bps (down)", _bpsDiff(spotAfter, twapBefore));
        assertLt(spotAfter * 10_000, twapBefore * 8_500, "moved more than 15%");

        (uint256 p, bool safe) = oracle.price();
        assertFalse(safe);
        assertEq(p, spotAfter, "price follows the lower spot at once");

        // The breaker clears once the twap catches up (spot stays put, keeper keeps poking).
        _keeper(30);
        (, safe) = oracle.price();
        assertTrue(safe);
        assertFalse(oracle.tripped());
    }

    function test_smallMoveStaysSafe() public {
        _keeper(30);
        _pushUp(1 ether);
        (, bool safe) = oracle.price();
        assertTrue(safe);
    }

    // ---- Manipulation ----

    /// @notice Push the price up hard, poke, unwind, all in one block: price() does not go up, then or later.
    function test_oneBlockPushDoesNotRaisePrice() public {
        _keeper(30);
        vm.warp(block.timestamp + 2 minutes); // past MIN_INTERVAL, so the attacker's poke records
        (uint256 before,) = oracle.price();

        uint256 wired = _pushUp(20 ether);
        console2.log("pushed spot to (net)", oracle.spotPrice());
        uint256 count = oracle.observationCount();
        oracle.poke(); // attacker records the inflated spot
        assertEq(oracle.observationCount(), count + 1, "inflated observation recorded");
        (uint256 during,) = oracle.price();
        assertLe(during, before, "inflated observation has zero weight in its own block");

        trader.sellWired(wired); // unwind in the same block
        (uint256 afterUnwind,) = oracle.price();
        assertLe(afterUnwind, before);

        // Later blocks: the inflated observation now has weight in the twap, but price() = min(spot, twap)
        // and spot is back near its old level.
        // The unwind leaves spot a few wei above where it was (v4 rounds in the pool's favour), so allow 1e-6.
        for (uint256 i = 1; i <= 6; i++) {
            vm.warp(block.timestamp + 5 minutes);
            (uint256 later, bool safe) = oracle.price();
            console2.log("minutes after attack", i * 5);
            console2.log("  twap (net)", oracle.twapPrice());
            console2.log("  price, safe", later, safe);
            assertLe(later, before + before / 1e6);
        }
        // With nobody poking, the inflated observation stays the newest and holds, but it was recorded at
        // most MAX_STEP_BPS above the previous one, so the twap can drift up by 10% at most (not +63%).
        uint256 twapEnd = oracle.twapPrice();
        assertLe(twapEnd, before * (10_000 + oracle.MAX_STEP_BPS()) / 10_000 + 1);
        // One honest keeper poke restores a correct newest observation; the twap then decays back.
        oracle.poke();
        _keeper(30);
        (uint256 healed, bool safeHealed) = oracle.price();
        assertTrue(safeHealed);
        assertLe(healed, before + before / 1e6);
    }

    /// @notice Push and hold for one block (no unwind) while poking: price() still does not go up.
    function test_pushAndHoldDoesNotRaisePriceWithinBlock() public {
        _keeper(30);
        vm.warp(block.timestamp + 2 minutes);
        (uint256 before,) = oracle.price();
        _pushUp(20 ether);
        uint256 count = oracle.observationCount();
        oracle.poke();
        assertEq(oracle.observationCount(), count + 1);
        (uint256 p, bool safe) = oracle.price();
        assertEq(p, before);
        assertFalse(safe);
    }

    /// @notice The up-step clamp: a pushed observation is capped, and a real sustained rise is still tracked.
    function test_upStepClampTracksRealRise() public {
        _keeper(30);
        uint256 s0 = _grossSpot();
        _pushUp(15 ether); // ~+46%, and it stays there (a real repricing)
        uint256 s1 = _grossSpot();
        vm.warp(block.timestamp + 5 minutes);
        oracle.poke();
        (, uint256 recorded,) = oracle.observation(0);
        assertEq(recorded, s0 * 11_000 / 10_000, "first observation after the jump is clamped to +10%");

        // Keeper keeps poking: the recorded spot climbs 10% per poke until it reaches the real spot.
        uint256 pokes;
        while (recorded < s1) {
            vm.warp(block.timestamp + 5 minutes);
            oracle.poke();
            (, recorded,) = oracle.observation(0);
            pokes++;
        }
        assertEq(recorded, s1);
        console2.log("extra pokes to track a +46% rise", pokes);
        _keeper(30);
        (uint256 p, bool safe) = oracle.price();
        assertTrue(safe);
        assertEq(p, _net(s1));
    }

    // ---- Liquidity ----

    function test_lowLiquidityIsNotSafeToLendOn() public {
        _keeper(30);
        uint256 min = oracle.minLiquidity();
        assertEq(min, uint256(WiredPool.liquidity()) / 2);
        (, bool safe) = oracle.price();
        assertTrue(safe);

        uint256 poolSlot = uint256(keccak256(abi.encode(A.WIRED_POOL_ID, uint256(6)))); // v4 PoolManager._pools
        uint256[2] memory low = [min - 1, 0];
        for (uint256 i; i < low.length; i++) {
            vm.store(A.POOL_MANAGER, bytes32(poolSlot + 3), bytes32(low[i]));
            assertEq(WiredPool.liquidity(), low[i]);
            (, safe) = oracle.price();
            assertFalse(safe);
            (, bool ready) = oracle.liquidationPrice();
            assertTrue(ready, "liquidations are still allowed");
        }
    }

    function test_cannotDeployWithoutLiquidity() public {
        uint256 poolSlot = uint256(keccak256(abi.encode(A.WIRED_POOL_ID, uint256(6))));
        vm.store(A.POOL_MANAGER, bytes32(poolSlot + 3), 0);
        vm.expectRevert(InkVaultOracle.OutOfBounds.selector);
        new InkVaultOracle(owner);
    }

    function test_setMinLiquidity_onlyOwner() public {
        vm.prank(owner);
        vm.expectRevert(InkVaultOracle.OutOfBounds.selector);
        oracle.setMinLiquidity(0);
        vm.prank(owner);
        oracle.setMinLiquidity(1);
        assertEq(oracle.minLiquidity(), 1);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(this)));
        oracle.setMinLiquidity(2);
    }

    // ---- Admin bounds ----

    function test_adminBounds() public {
        vm.startPrank(owner);
        vm.expectRevert(InkVaultOracle.OutOfBounds.selector);
        oracle.setTwapWindow(4 minutes);
        vm.expectRevert(InkVaultOracle.OutOfBounds.selector);
        oracle.setTwapWindow(4 hours + 1);
        vm.expectRevert(InkVaultOracle.OutOfBounds.selector);
        oracle.setMaxDeviationBps(99);
        vm.expectRevert(InkVaultOracle.OutOfBounds.selector);
        oracle.setMaxDeviationBps(5001);
        vm.expectRevert(InkVaultOracle.OutOfBounds.selector);
        oracle.setMaxStaleness(4 minutes);
        vm.expectRevert(InkVaultOracle.OutOfBounds.selector);
        oracle.setMaxStaleness(30 minutes + 1);

        // Gaps may be at most a third of the window, whichever of the two is changed.
        vm.expectRevert(InkVaultOracle.OutOfBounds.selector);
        oracle.setMaxStaleness(10 minutes + 1);
        vm.expectRevert(InkVaultOracle.OutOfBounds.selector);
        oracle.setTwapWindow(30 minutes - 1);

        oracle.setTwapWindow(1 hours);
        oracle.setMaxDeviationBps(1000);
        oracle.setMaxStaleness(20 minutes);
        vm.stopPrank();
        assertEq(oracle.twapWindow(), 1 hours);
        assertEq(oracle.maxDeviationBps(), 1000);
        assertEq(oracle.maxStaleness(), 20 minutes);

        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(this)));
        oracle.setTwapWindow(1 hours);
    }

    function test_capacityCoversMaxWindow() public view {
        assertGe(oracle.CAPACITY() * oracle.MIN_INTERVAL(), oracle.MAX_TWAP_WINDOW());
    }
}
