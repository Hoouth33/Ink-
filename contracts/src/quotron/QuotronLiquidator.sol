// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IInkVaultLiquidator} from "../interfaces/IInkVaultLiquidator.sol";
import {IMarketPart} from "../interfaces/IMarketPart.sol";
import {IWETH} from "../interfaces/external/IChimeraToken404.sol";
import {IUnlockCallback, SwapParams, V4Lib} from "../interfaces/external/IUniswapV4.sol";
import {InkAddresses as A} from "../libraries/InkAddresses.sol";
import {IQuotronToken, QuotronPool} from "../libraries/QuotronPool.sol";

/// @title QuotronLiquidator
/// @notice Sells QUOTRON for ETH on its canonical pool on behalf of the vault, and pays the vault in WETH.
/// @dev The hook reports the swap to the token before the tokens move, and the token only lets that exact amount
/// into the pool manager. The pool pays native ETH, already net of the 3% hook fee. Holds no funds between calls.
contract QuotronLiquidator is IInkVaultLiquidator, IMarketPart, IUnlockCallback, Ownable2Step {
    using SafeERC20 for IERC20;

    IERC20 public constant QUOTRON = IERC20(QuotronPool.QUOTRON);
    IWETH public constant WETH = IWETH(A.WETH);

    /// @notice The only caller allowed to sell.
    address public vault;

    event VaultUpdated(address indexed vault);
    event Swept(address indexed token, address indexed to, uint256 amount);

    error NotVault();
    error NotPoolManager();
    error ZeroAddress();
    error ZeroAmount();
    error BadDelta();
    error Slippage(uint256 wethOut, uint256 minWethOut);

    constructor(address vault_, address initialOwner) Ownable(initialOwner) {
        if (vault_ == address(0)) revert ZeroAddress();
        vault = vault_;
        emit VaultUpdated(vault_);
        IQuotronToken(QuotronPool.QUOTRON).setSelfExempt(true);
    }

    /// @dev Native ETH only arrives from the pool manager.
    receive() external payable {
        if (msg.sender != address(QuotronPool.PM)) revert NotPoolManager();
    }

    /// @inheritdoc IInkVaultLiquidator
    function sellCollateral(uint256 amountIn, uint256 minWethOut, address recipient)
        external
        override
        returns (uint256 wethOut)
    {
        if (msg.sender != vault) revert NotVault();
        if (amountIn == 0) revert ZeroAmount();
        if (recipient == address(0)) revert ZeroAddress();

        wethOut = abi.decode(QuotronPool.PM.unlock(abi.encode(amountIn)), (uint256));
        if (wethOut < minWethOut) revert Slippage(wethOut, minWethOut);

        WETH.deposit{value: wethOut}();
        IERC20(address(WETH)).safeTransfer(recipient, wethOut);
        emit Sold(amountIn, wethOut, recipient);
    }

    /// @dev Only the pool manager, and only during an unlock this contract opened.
    function unlockCallback(bytes calldata data) external override returns (bytes memory) {
        if (msg.sender != address(QuotronPool.PM)) revert NotPoolManager();
        uint256 amountIn = abi.decode(data, (uint256));

        // QUOTRON is currency1: selling it is oneForZero.
        int256 delta =
            QuotronPool.PM.swap(QuotronPool.key(), SwapParams(false, -int256(amountIn), V4Lib.MAX_SQRT_PRICE - 1), "");
        int128 owed = V4Lib.amount1(delta);
        int128 got = V4Lib.amount0(delta);
        // Whole input consumed, positive ETH out.
        if (owed >= 0 || uint256(uint128(-owed)) != amountIn || got <= 0) revert BadDelta();

        QuotronPool.PM.sync(address(QUOTRON));
        QUOTRON.safeTransfer(address(QuotronPool.PM), amountIn);
        QuotronPool.PM.settle();
        QuotronPool.PM.take(address(0), address(this), uint128(got));
        return abi.encode(uint256(uint128(got)));
    }

    /// @inheritdoc IInkVaultLiquidator
    function quoteSell(uint256 amountIn) external view override returns (uint256 wethOut) {
        return QuotronPool.quoteSell(amountIn);
    }

    function collateralToken() external pure returns (address) {
        return QuotronPool.QUOTRON;
    }

    function setVault(address vault_) external onlyOwner {
        if (vault_ == address(0)) revert ZeroAddress();
        vault = vault_;
        emit VaultUpdated(vault_);
    }

    /// @notice Recover tokens sent here by mistake.
    function sweep(address token, address to, uint256 amount) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        IERC20(token).safeTransfer(to, amount);
        emit Swept(token, to, amount);
    }
}
