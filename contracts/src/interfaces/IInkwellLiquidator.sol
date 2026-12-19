// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title Inkwell liquidator (Session B)
/// @notice Sells WIRED for WETH on the WIRED/WETH Uniswap v4 pool. The pool hook only accepts
/// exact-input swaps and charges 3% on the WETH side. The liquidator holds no funds between calls
/// and has called WIRED.setSkipNFT(true) on itself.
interface IInkwellLiquidator {
    event Sold(uint256 wiredIn, uint256 wethOut, address indexed recipient);

    /// @notice Sell `amountIn` WIRED that the vault has already transferred to this contract.
    /// Sends the WETH proceeds to `recipient`. Reverts if proceeds < minWethOut. Only the vault.
    function sellCollateral(uint256 amountIn, uint256 minWethOut, address recipient)
        external
        returns (uint256 wethOut);

    /// @notice Expected WETH out for selling `amountIn` now (constant-product estimate, after the hook fee).
    function quoteSell(uint256 amountIn) external view returns (uint256 wethOut);
}
