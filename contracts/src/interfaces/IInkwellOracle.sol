// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title Inkwell price oracle for WIRED (Session B)
/// @notice The WIRED/WETH Uniswap v4 pool has no built-in TWAP and is the only liquid market,
/// so the oracle records its own observations of the pool's spot price and computes a TWAP.
/// Prices are WETH wei per 1e18 WIRED, already net of the pool hook's 3% fee on WETH output.
interface IInkwellOracle {
    event Observed(uint256 timestamp, uint256 spot);
    event CircuitBreaker(bool tripped, uint256 spot, uint256 twap);

    /// @notice Conservative price for lending: min(spot, twap), net of the hook fee.
    /// @return wethPerUnit price of 1e18 WIRED in wei.
    /// @return safe false when the circuit breaker is tripped (spot and twap diverge by more than the
    /// allowed deviation) or observations are stale. The vault blocks new borrows and collateral
    /// withdrawals when not safe, but still allows liquidations at this price.
    function price() external view returns (uint256 wethPerUnit, bool safe);

    /// @notice Spot price now, net of the hook fee.
    function spotPrice() external view returns (uint256 wethPerUnit);

    /// @notice Time-weighted average of recorded observations over the TWAP window, net of the hook fee.
    function twapPrice() external view returns (uint256 wethPerUnit);

    /// @notice Record an observation. Permissionless; no-op if called again within the minimum interval.
    /// Called by the keeper bot and opportunistically by the vault.
    function poke() external;

    function lastObservation() external view returns (uint256 timestamp);
    function twapWindow() external view returns (uint256 secondsWindow); // default 30 minutes
    function maxDeviationBps() external view returns (uint256); // default 1500
    function maxStaleness() external view returns (uint256); // default 1 hour
}
