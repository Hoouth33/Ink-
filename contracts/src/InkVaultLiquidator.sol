// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IInkVaultLiquidator} from "./interfaces/IInkVaultLiquidator.sol";
import {IMarketPart} from "./interfaces/IMarketPart.sol";
import {IChimeraToken404} from "./interfaces/external/IChimeraToken404.sol";
import {IPoolManager, IUnlockCallback, SwapParams, V4Lib} from "./interfaces/external/IUniswapV4.sol";
import {InkAddresses as A} from "./libraries/InkAddresses.sol";
import {WiredPool} from "./libraries/WiredPool.sol";

/// @title InkVaultLiquidator
/// @notice Sells WIRED for WETH on the WIRED/WETH Uniswap v4 pool on behalf of the vault.
/// @dev ChimeraHook404 rules respected here:
/// - exact input only (amountSpecified < 0);
/// - no partial fill: the price limit is the global v4 bound, so the swap never stops early, and the
///   hook (and this contract) check that the whole input was consumed;
/// - the executed price must stay inside the full-range ticks (enforced by the hook after the swap);
/// - the hook takes its fee from the WETH output, so the swap delta is already net of it.
/// The contract holds no funds between calls: WETH goes straight from the PoolManager to the recipient.
contract InkVaultLiquidator is IInkVaultLiquidator, IMarketPart, IUnlockCallback, Ownable2Step {
    using SafeERC20 for IERC20;

    IPoolManager public constant POOL_MANAGER = IPoolManager(A.POOL_MANAGER);
    IChimeraToken404 public constant WIRED = IChimeraToken404(A.WIRED);

    /// @notice The only caller allowed to sell.
    address public vault;

    event VaultUpdated(address indexed vault);
    event Swept(address indexed token, address indexed to, uint256 amount);

    error NotVault();
    error NotPoolManager();
    error ZeroAddress();
    error ZeroAmount();
    error InsufficientWired(uint256 balance, uint256 amountIn);
    error BadDelta();
    error Slippage(uint256 wethOut, uint256 minWethOut);

    struct SellData {
        uint256 amountIn;
        uint256 minWethOut;
        address recipient;
    }

    constructor(address vault_, address initialOwner) Ownable(initialOwner) {
        if (vault_ == address(0)) revert ZeroAddress();
        vault = vault_;
        emit VaultUpdated(vault_);
        // Holding WIRED must not mint dark NFTs on this contract.
        WIRED.setSkipNFT(true);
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
        uint256 bal = WIRED.balanceOf(address(this));
        if (bal < amountIn) revert InsufficientWired(bal, amountIn);

        wethOut = abi.decode(POOL_MANAGER.unlock(abi.encode(SellData(amountIn, minWethOut, recipient))), (uint256));
        emit Sold(amountIn, wethOut, recipient);
    }

    /// @dev Only the PoolManager, and only during an unlock this contract opened: the PoolManager calls
    /// back the address that called `unlock`, and only `sellCollateral` does that.
    function unlockCallback(bytes calldata data) external override returns (bytes memory) {
        if (msg.sender != address(POOL_MANAGER)) revert NotPoolManager();
        SellData memory s = abi.decode(data, (SellData));

        // WIRED is currency1, WETH is currency0: selling WIRED is oneForZero (price moves up).
        int256 delta =
            POOL_MANAGER.swap(WiredPool.key(), SwapParams(false, -int256(s.amountIn), V4Lib.MAX_SQRT_PRICE - 1), "");
        int128 owed1 = V4Lib.amount1(delta);
        int128 got0 = V4Lib.amount0(delta);
        // Whole input consumed, positive WETH out.
        if (owed1 >= 0 || uint256(uint128(-owed1)) != s.amountIn || got0 <= 0) revert BadDelta();
        uint256 wethOut = uint256(uint128(got0));
        if (wethOut < s.minWethOut) revert Slippage(wethOut, s.minWethOut);

        POOL_MANAGER.sync(A.WIRED);
        IERC20(A.WIRED).safeTransfer(address(POOL_MANAGER), s.amountIn);
        POOL_MANAGER.settle();
        POOL_MANAGER.take(A.WETH, s.recipient, wethOut);
        return abi.encode(wethOut);
    }

    /// @inheritdoc IInkVaultLiquidator
    function quoteSell(uint256 amountIn) external view override returns (uint256 wethOut) {
        return WiredPool.applyHookFee(WiredPool.quoteSellGross(amountIn), WiredPool.hookFeeBps());
    }

    function collateralToken() external pure returns (address) {
        return A.WIRED;
    }

    // ---- Admin ----

    function setVault(address vault_) external onlyOwner {
        if (vault_ == address(0)) revert ZeroAddress();
        vault = vault_;
        emit VaultUpdated(vault_);
    }

    /// @notice Recover tokens sent here by mistake (for example WIRED beyond `amountIn`). The contract
    /// keeps no balance in normal operation.
    function sweep(address token, address to, uint256 amount) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        IERC20(token).safeTransfer(to, amount);
        emit Swept(token, to, amount);
    }
}
