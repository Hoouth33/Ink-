// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IInkVaultOracle} from "./interfaces/IInkVaultOracle.sol";
import {IMarketPart} from "./interfaces/IMarketPart.sol";
import {InkAddresses as A} from "./libraries/InkAddresses.sol";
import {WiredPool} from "./libraries/WiredPool.sol";

/// @title InkVaultOracle
/// @notice Own TWAP of the WIRED/WETH Uniswap v4 pool spot price, with a circuit breaker.
/// @dev Observations are recorded by `poke()` into a ring buffer. Each observation stores the gross spot
/// (before the hook fee) and the running time-weighted sum of gross spot up to its timestamp, so the TWAP
/// over any window is a difference of two cumulatives found by binary search (O(log n) reads).
/// Between observations the price is a step function: each recorded spot holds until the next one, and the
/// newest holds until now. An observation recorded in the current block therefore has zero weight, so a
/// price pushed and poked within one block does not move the TWAP. Each recorded spot is also kept within
/// MAX_STEP_BPS of the previous one, which bounds how far a single pushed observation can move the TWAP.
/// A gap between observations longer than `maxStaleness` restarts the TWAP coverage: otherwise the single old
/// observation before the gap would stand for the whole window, and one poke would make it look trustworthy.
/// All public prices are net of the ChimeraHook404 fee on WETH output, read live from the hook.
contract InkVaultOracle is IInkVaultOracle, IMarketPart, Ownable2Step {
    // ---- Constants and hard bounds ----

    /// @notice Ring buffer size. CAPACITY * MIN_INTERVAL (256 min) covers the longest allowed window.
    uint256 public constant CAPACITY = 256;
    /// @notice Minimum seconds between observations; `poke()` is a no-op inside it.
    uint256 public constant MIN_INTERVAL = 60;

    uint256 public constant MIN_TWAP_WINDOW = 15 minutes;
    uint256 public constant MAX_TWAP_WINDOW = 4 hours;
    uint256 public constant MIN_DEVIATION_BPS = 100;
    uint256 public constant MAX_DEVIATION_BPS = 5000;
    uint256 public constant MIN_STALENESS = 5 minutes;
    uint256 public constant MAX_STALENESS = 30 minutes;

    /// @notice Largest move of one recorded observation from the previous one, in bps, either way.
    /// Up: bounds how far a pushed spot can lift the lending price. Down: bounds how far it can lower the
    /// liquidation price. Both hold even if the keeper stops and the pushed observation stays the newest.
    /// Real moves are tracked over a few pokes. Lending is safe meanwhile: price() also takes the live spot.
    uint256 public constant MAX_STEP_BPS = 1000;

    /// @notice Highest hook fee counted in the liquidation price: today's fee. The pool's creator can raise the
    /// real fee to 10% at any moment, and that alone must not make a position liquidatable.
    uint256 public constant MAX_LIQUIDATION_FEE_BPS = 300;

    uint256 private constant BPS = 10_000;

    struct Observation {
        uint40 timestamp;
        uint216 spot; // gross WETH wei per 1e18 WIRED
        uint256 cumulative; // sum of spot * seconds from the first observation up to `timestamp`
    }

    // ---- Storage ----

    Observation[CAPACITY] private _obs;
    /// @notice Number of stored observations (≤ CAPACITY).
    uint256 public observationCount;
    /// @dev Physical index of the newest observation.
    uint256 private _newest;
    /// @notice Start of the current run of observations without a gap longer than `maxStaleness`.
    uint256 public unbrokenSince;

    uint256 public override twapWindow;
    uint256 public override maxDeviationBps;
    uint256 public override maxStaleness;
    /// @notice Below this active pool liquidity the price is not safe to lend on: collateral could not be sold.
    uint256 public minLiquidity;

    /// @notice Last circuit-breaker state seen by `poke()` (true = not safe). Only drives the event.
    bool public tripped;

    // ---- Events and errors ----

    event TwapWindowUpdated(uint256 secondsWindow);
    event MaxDeviationUpdated(uint256 bps);
    event MaxStalenessUpdated(uint256 secondsStale);
    event MinLiquidityUpdated(uint256 liquidity);

    error OutOfBounds();

    constructor(address initialOwner) Ownable(initialOwner) {
        twapWindow = 30 minutes;
        maxDeviationBps = 1500;
        maxStaleness = 10 minutes;
        minLiquidity = _liquidity() / 2;
        if (minLiquidity == 0) revert OutOfBounds();
        _record();
    }

    // ---- Observations ----

    /// @inheritdoc IInkVaultOracle
    function poke() external override {
        if (block.timestamp < uint256(_obs[_newest].timestamp) + MIN_INTERVAL) return;
        _record();
    }

    function _record() private {
        uint256 spot = _grossSpot();
        if (spot > type(uint216).max) spot = type(uint216).max; // unreachable for a sane pool; keeps the cast safe
        uint256 count = observationCount;
        uint256 idx;
        uint256 cumulative;
        if (count == 0) {
            idx = 0;
            unbrokenSince = block.timestamp;
        } else {
            Observation memory last = _obs[_newest];
            if (block.timestamp - last.timestamp > maxStaleness) unbrokenSince = block.timestamp;
            cumulative = last.cumulative + uint256(last.spot) * (block.timestamp - last.timestamp);
            idx = (_newest + 1) % CAPACITY;
            uint256 high = uint256(last.spot) * (BPS + MAX_STEP_BPS) / BPS;
            uint256 low = uint256(last.spot) * (BPS - MAX_STEP_BPS) / BPS;
            if (last.spot != 0 && spot > high) spot = high; // a zero record must not pin the price at zero
            if (spot < low) spot = low;
        }
        _obs[idx] = Observation(uint40(block.timestamp), uint216(spot), cumulative);
        _newest = idx;
        if (count < CAPACITY) observationCount = count + 1;
        // A price frozen by a pause says nothing: the history starts again when trading does.
        if (!_tradable()) unbrokenSince = block.timestamp;

        uint256 feeBps = _hookFeeBps();
        emit Observed(block.timestamp, WiredPool.applyHookFee(spot, feeBps));

        (uint256 spotG, uint256 twapG, bool safe) = _state();
        if (tripped == safe) {
            tripped = !safe;
            emit CircuitBreaker(!safe, WiredPool.applyHookFee(spotG, feeBps), WiredPool.applyHookFee(twapG, feeBps));
        }
    }

    // ---- Views ----

    /// @inheritdoc IInkVaultOracle
    function price() external view override returns (uint256 wethPerUnit, bool safe) {
        uint256 spotG;
        uint256 twapG;
        (spotG, twapG, safe) = _state();
        uint256 feeBps = _hookFeeBps();
        uint256 low = spotG < twapG ? spotG : twapG;
        wethPerUnit = WiredPool.applyHookFee(low, feeBps);
    }

    /// @inheritdoc IInkVaultOracle
    function liquidationPrice() external view override returns (uint256 wethPerUnit, bool ready) {
        (uint256 twapG, bool covered) = _twapGross();
        ready = covered && _fresh() && _tradable();
        uint256 feeBps = _hookFeeBps();
        uint256 cap = _maxLiquidationFeeBps();
        if (feeBps > cap) feeBps = cap;
        wethPerUnit = WiredPool.applyHookFee(twapG, feeBps);
    }

    /// @inheritdoc IInkVaultOracle
    function spotPrice() external view override returns (uint256) {
        return WiredPool.applyHookFee(_grossSpot(), _hookFeeBps());
    }

    /// @inheritdoc IInkVaultOracle
    function twapPrice() external view override returns (uint256) {
        (uint256 twapG,) = _twapGross();
        return WiredPool.applyHookFee(twapG, _hookFeeBps());
    }

    /// @inheritdoc IInkVaultOracle
    function lastObservation() external view override returns (uint256) {
        return _obs[_newest].timestamp;
    }

    /// @notice Hook fee applied to every price, in bps (300 today).
    function hookFeeBps() external view returns (uint256) {
        return _hookFeeBps();
    }

    /// @notice Observation by age: 0 = newest, observationCount - 1 = oldest.
    function observation(uint256 age) external view returns (uint256 timestamp, uint256 grossSpot, uint256 cumulative) {
        require(age < observationCount, "AGE");
        Observation memory o = _obs[(_newest + CAPACITY - age) % CAPACITY];
        return (o.timestamp, o.spot, o.cumulative);
    }

    // ---- Market, overridden for other tokens ----

    function collateralToken() external view virtual returns (address) {
        return A.WIRED;
    }

    function _grossSpot() internal view virtual returns (uint256) {
        return WiredPool.grossSpot();
    }

    function _hookFeeBps() internal view virtual returns (uint256) {
        return WiredPool.hookFeeBps();
    }

    function _liquidity() internal view virtual returns (uint256) {
        return WiredPool.liquidity();
    }

    /// @dev False while the token cannot be moved or traded.
    function _tradable() internal view virtual returns (bool) {
        return true;
    }

    /// @dev Cap on the fee counted in the liquidation price. Markets whose sale crosses more than one
    /// fee (SIPHON pays two hook fees) override it with their own combined fee.
    function _maxLiquidationFeeBps() internal view virtual returns (uint256) {
        return MAX_LIQUIDATION_FEE_BPS;
    }

    /// @dev Gross spot, gross TWAP and the safe flag.
    function _state() private view returns (uint256 spotG, uint256 twapG, bool safe) {
        spotG = _grossSpot();
        bool covered;
        (twapG, covered) = _twapGross();
        safe = covered && spotG > 0 && twapG > 0 && _fresh() && _liquidity() >= minLiquidity && _tradable();
        if (safe) {
            uint256 diff = spotG > twapG ? spotG - twapG : twapG - spotG;
            // |spot - twap| / twap > maxDeviation  <=>  diff * BPS > maxDeviation * twap
            if (diff * BPS > maxDeviationBps * twapG) safe = false;
        }
    }

    function _fresh() private view returns (bool) {
        return block.timestamp - _obs[_newest].timestamp <= maxStaleness;
    }

    /// @dev Gross TWAP over [now - twapWindow, now]. If the oldest observation is newer than the window
    /// start, averages from the oldest observation instead. `covered` is false then, and also when the
    /// observations inside the window have a gap longer than maxStaleness.
    function _twapGross() private view returns (uint256 twapG, bool covered) {
        uint256 count = observationCount;
        if (count == 0) return (_grossSpot(), false);
        uint256 nowTs = block.timestamp;
        uint256 window = twapWindow;
        uint256 start = nowTs > window ? nowTs - window : 0;
        Observation memory oldest = _at(count - 1);
        bool full = oldest.timestamp <= start;
        covered = full && unbrokenSince <= start;
        uint256 from = full ? start : oldest.timestamp;
        if (from >= nowTs) return (_obs[_newest].spot, covered);
        twapG = (_cumulativeAt(nowTs) - _cumulativeAt(from)) / (nowTs - from);
    }

    /// @dev Observation by age (0 = newest).
    function _at(uint256 age) private view returns (Observation memory) {
        return _obs[(_newest + CAPACITY - age) % CAPACITY];
    }

    /// @dev Cumulative gross spot at time `t`, with oldest.timestamp ≤ t ≤ now.
    function _cumulativeAt(uint256 t) private view returns (uint256) {
        Observation memory o = _obs[_newest];
        if (t < o.timestamp) {
            // Binary search by age for the newest observation with timestamp ≤ t.
            // Invariant: _at(lo).timestamp ≤ t < _at(hi).timestamp, ages grow toward the past.
            uint256 hi = 0;
            uint256 lo = observationCount - 1;
            while (lo - hi > 1) {
                uint256 mid = (lo + hi) / 2;
                if (_at(mid).timestamp <= t) lo = mid;
                else hi = mid;
            }
            o = _at(lo);
        }
        return o.cumulative + uint256(o.spot) * (t - o.timestamp);
    }

    // ---- Admin ----

    /// @dev One missed observation must never fill most of the window: a price pushed for a moment would then count as
    /// the average. With a 30 minute window and 30 minute gaps, an outage let healthy loans be liquidated.
    function _requireManyObservations() internal view {
        if (maxStaleness * 3 > twapWindow) revert OutOfBounds();
    }

    /// @notice Raising it stops loans and liquidations until the longer window is covered.
    function setTwapWindow(uint256 secondsWindow) external onlyOwner {
        if (secondsWindow < MIN_TWAP_WINDOW || secondsWindow > MAX_TWAP_WINDOW) revert OutOfBounds();
        twapWindow = secondsWindow;
        _requireManyObservations();
        emit TwapWindowUpdated(secondsWindow);
    }

    function setMaxDeviationBps(uint256 bps) external onlyOwner {
        if (bps < MIN_DEVIATION_BPS || bps > MAX_DEVIATION_BPS) revert OutOfBounds();
        maxDeviationBps = bps;
        emit MaxDeviationUpdated(bps);
    }

    function setMaxStaleness(uint256 secondsStale) external onlyOwner {
        if (secondsStale < MIN_STALENESS || secondsStale > MAX_STALENESS) revert OutOfBounds();
        maxStaleness = secondsStale;
        _requireManyObservations();
        emit MaxStalenessUpdated(secondsStale);
    }

    function setMinLiquidity(uint256 liquidity) external onlyOwner {
        if (liquidity == 0) revert OutOfBounds();
        minLiquidity = liquidity;
        emit MinLiquidityUpdated(liquidity);
    }
}
