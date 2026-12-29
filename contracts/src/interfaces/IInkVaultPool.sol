// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title InkVault lending pool (Session A)
/// @notice Holds lenders' ETH (as WETH internally) and tracks every borrower's debt with interest.
/// Only the collateral vault can open debt or write it off. Anyone can repay on a borrower's behalf.
/// All amounts are in wei (18 decimals). Rates are per second, scaled by 1e18.
interface IInkVaultPool {
    event Deposit(address indexed lender, uint256 assets, uint256 shares);
    event Withdraw(address indexed lender, address indexed to, uint256 assets, uint256 shares);
    event Borrow(address indexed borrower, address indexed to, uint256 amount);
    event Repay(address indexed payer, address indexed borrower, uint256 amount);
    event WriteOff(address indexed borrower, uint256 amount);
    event Accrue(uint256 interest, uint256 toReserve, uint256 borrowIndex);

    // ---- Lenders ----

    /// @notice Deposit native ETH, receive pool shares. Reverts if totalAssets would exceed depositCap.
    function deposit() external payable returns (uint256 shares);

    /// @notice Burn shares and receive native ETH. MUST stay possible while the vault is paused,
    /// limited only by available cash.
    function withdraw(uint256 shares, address payable to) external returns (uint256 assets);

    function sharesOf(address lender) external view returns (uint256);
    function totalShares() external view returns (uint256);
    function convertToAssets(uint256 shares) external view returns (uint256);
    function convertToShares(uint256 assets) external view returns (uint256);

    // ---- Borrowing (vault only) ----

    /// @notice Open `amount` of debt for `borrower` and send native ETH to `to`. Only the vault.
    function borrowFor(address borrower, uint256 amount, address payable to) external;

    /// @notice Repay a borrower's debt with native ETH. Anyone can call. Excess is refunded to msg.sender.
    /// @return repaid amount applied to the debt.
    function repayFor(address borrower) external payable returns (uint256 repaid);

    /// @notice Repay with WETH already approved to the pool (used by the vault after a liquidation sale).
    function repayWithWETH(address borrower, uint256 amount) external returns (uint256 repaid);

    /// @notice Remove unrecoverable debt after a liquidation; the loss is shared by lenders. Only the vault.
    function writeOff(address borrower, uint256 amount) external;

    // ---- Views ----

    /// @notice Most ETH the pool accepts in total, interest included. Withdrawals are never capped.
    function depositCap() external view returns (uint256); // default 10 ether

    /// @notice Current debt including interest accrued up to now.
    function debtOf(address borrower) external view returns (uint256);
    function totalDebt() external view returns (uint256);
    /// @notice WETH held by the pool and available to lend or withdraw (excludes the reserve).
    function cash() external view returns (uint256);
    /// @notice Protocol revenue (reserve factor share of interest), owned by the admin.
    function reserves() external view returns (uint256);
    /// @notice cash + totalDebt - reserves.
    function totalAssets() external view returns (uint256);
    /// @notice totalDebt / (cash + totalDebt), 1e18 = 100%.
    function utilization() external view returns (uint256);
    /// @notice Scaled-debt index as of the last accrual (1e18 at launch, only grows).
    function borrowIndex() external view returns (uint256);
    function borrowRatePerSecond() external view returns (uint256);
    function supplyRatePerSecond() external view returns (uint256);

    /// @notice Bring interest up to date. Called by every state-changing function.
    function accrue() external;
}
