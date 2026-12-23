// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title InkVault collateral vault (Session A)
/// @notice Holds borrowers' WIRED (ERC20 side) as collateral, enforces LTV, caps, whitelist and pause,
/// and runs liquidations through the liquidator (Session B). Borrowing goes through the pool.
/// Collateral amounts are in WIRED base units (1e18 = 1 WIRED). Ratios are in basis points.
interface IInkVaultCollateral {
    event CollateralDeposited(address indexed borrower, uint256 amount);
    event CollateralWithdrawn(address indexed borrower, address indexed to, uint256 amount);
    event Borrowed(address indexed borrower, uint256 amount);
    event Liquidated(
        address indexed borrower,
        address indexed caller,
        uint256 collateralSold,
        uint256 wethReceived,
        uint256 debtRepaid,
        uint256 callerReward,
        uint256 badDebt
    );

    // ---- Borrowers ----

    /// @notice Pull `amount` WIRED from msg.sender (needs approve). Allowed while paused.
    function depositCollateral(uint256 amount) external;

    /// @notice Withdraw collateral if the position stays at or under max LTV. Allowed while paused.
    function withdrawCollateral(uint256 amount, address to) external;

    /// @notice Borrow native ETH against collateral. Reverts if paused, not whitelisted,
    /// oracle unsafe, over max LTV, over the per-wallet cap or over the global cap.
    function borrow(uint256 amount) external;

    // Repayment goes straight to IInkVaultPool.repayFor(borrower), never blocked by pause.

    // ---- Liquidation ----

    /// @notice Anyone can liquidate a position whose LTV is above the liquidation threshold at
    /// IInkVaultOracle.liquidationPrice(), i.e. at both the spot and the TWAP.
    /// The sale must also bring at least `minSaleBps` of the collateral's value at that price.
    /// Sells all of the borrower's collateral through the liquidator, repays the debt, pays the
    /// caller a reward, returns any surplus WETH-as-ETH to the borrower, writes off any shortfall.
    /// @param minWethOut the caller's own slippage protection; the stricter of the two limits applies.
    function liquidate(address borrower, uint256 minWethOut) external;

    // ---- Views ----

    function collateralOf(address borrower) external view returns (uint256);
    /// @notice Collateral value in wei at the oracle's conservative price.
    function collateralValue(address borrower) external view returns (uint256);
    /// @notice Current LTV in bps (debt / collateral value). type(uint256).max if no collateral and some debt.
    function ltvOf(address borrower) external view returns (uint256);
    /// @notice How much more ETH the borrower can take now, after LTV and both caps.
    function maxBorrow(address borrower) external view returns (uint256);
    function isLiquidatable(address borrower) external view returns (bool);

    // ---- Risk parameters (admin = multisig) ----

    function maxLtvBps() external view returns (uint256); // default 3500
    function liquidationLtvBps() external view returns (uint256); // default 5000
    function liquidationRewardBps() external view returns (uint256); // default 500, of debt repaid
    function minSaleBps() external view returns (uint256); // default 7000, of value at the liquidation price
    function globalDebtCap() external view returns (uint256); // default 5 ether
    function walletDebtCap() external view returns (uint256); // default 0.7 ether
    function whitelistEnabled() external view returns (bool); // default true
    function isWhitelisted(address who) external view returns (bool);
    function borrowPaused() external view returns (bool);
}
