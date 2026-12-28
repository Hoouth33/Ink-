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
import {SiphonPools} from "../libraries/SiphonPools.sol";

/// @title SiphonLiquidator
/// @notice Sells SIPHON for ETH on behalf of the vault, crossing both Hookit pools in one unlock:
/// SIPHON -> HKT, then the HKT actually received -> ETH. Pays the vault in WETH.
/// @dev Each hop's hook takes its fee from the quote side, so each swap delta is already net of it
/// (3% on the HKT received, then 1% on the ETH received; verified by router quotes on 2026-12-28).
/// The second hop sells exactly what the first paid, so no HKT is left behind. The contract holds no
/// funds between calls.
///
/// The HKT pool's hook runs an anti-MEV module (one swap per block, per Hookit's docs), so a
/// liquidation that lands in a block where that pool already swapped can revert; the caller retries in
/// the next block. Nothing here can or should try to route around that.
contract SiphonLiquidator is IInkVaultLiquidator, IMarketPart, IUnlockCallback, Ownable2Step {
    using SafeERC20 for IERC20;

    IERC20 public constant SIPHON = IERC20(SiphonPools.SIPHON);
    IERC20 public constant HKT = IERC20(SiphonPools.HKT);
    IWETH public constant WETH = IWETH(A.WETH);

    /// @notice The only caller allowed to sell.
    address public vault;

    event VaultUpdated(address indexed vault);
    event Swept(address indexed token, address indexed to, uint256 amount);
    /// @notice Both hops of one sale, for keeper accounting.
    event SoldTwoHop(uint256 siphonIn, uint256 hktReceived, uint256 ethOut);

    error NotVault();
    error NotPoolManager();
    error ZeroAddress();
    error ZeroAmount();
    error InsufficientSiphon(uint256 balance, uint256 amountIn);
    error BadDelta();
    error Slippage(uint256 wethOut, uint256 minWethOut);

    struct SellData {
        uint256 amountIn;
        uint256 minWethOut;
    }

    constructor(address vault_, address initialOwner) Ownable(initialOwner) {
        if (vault_ == address(0)) revert ZeroAddress();
        vault = vault_;
        emit VaultUpdated(vault_);
    }

    /// @dev Native ETH only arrives from the pool manager.
    receive() external payable {
        if (msg.sender != address(SiphonPools.PM)) revert NotPoolManager();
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
        uint256 bal = SIPHON.balanceOf(address(this));
        if (bal < amountIn) revert InsufficientSiphon(bal, amountIn);

        wethOut = abi.decode(SiphonPools.PM.unlock(abi.encode(SellData(amountIn, minWethOut))), (uint256));
        WETH.deposit{value: wethOut}();
        IERC20(address(WETH)).safeTransfer(recipient, wethOut);
        emit Sold(amountIn, wethOut, recipient);
    }

    /// @dev Only the pool manager, and only during an unlock this contract opened.
    function unlockCallback(bytes calldata data) external override returns (bytes memory) {
        if (msg.sender != address(SiphonPools.PM)) revert NotPoolManager();
        SellData memory s = abi.decode(data, (SellData));

        // Hop 1: SIPHON is currency1, HKT is currency0: selling SIPHON is oneForZero.
        int256 delta1 = SiphonPools.PM
            .swap(SiphonPools.siphonKey(), SwapParams(false, -int256(s.amountIn), V4Lib.MAX_SQRT_PRICE - 1), "");
        int128 owedSiphon = V4Lib.amount1(delta1);
        int128 gotHkt = V4Lib.amount0(delta1);
        // Whole input consumed, positive HKT out (already net of the 3% hook fee).
        if (owedSiphon >= 0 || uint256(uint128(-owedSiphon)) != s.amountIn || gotHkt <= 0) revert BadDelta();
        uint256 hktReceived = uint256(uint128(gotHkt));

        // Hop 2: HKT is currency1, ETH is currency0: selling HKT is oneForZero.
        int256 delta2 = SiphonPools.PM
            .swap(SiphonPools.hktKey(), SwapParams(false, -int256(hktReceived), V4Lib.MAX_SQRT_PRICE - 1), "");
        int128 owedHkt = V4Lib.amount1(delta2);
        int128 gotEth = V4Lib.amount0(delta2);
        if (owedHkt >= 0 || uint256(uint128(-owedHkt)) != hktReceived || gotEth <= 0) revert BadDelta();
        uint256 ethOut = uint256(uint128(gotEth));
        if (ethOut < s.minWethOut) revert Slippage(ethOut, s.minWethOut);

        // Settle the SIPHON owed. The HKT legs cancel exactly (received in hop 1, owed in hop 2),
        // so only the ETH is taken.
        SiphonPools.PM.sync(SiphonPools.SIPHON);
        SIPHON.safeTransfer(address(SiphonPools.PM), s.amountIn);
        SiphonPools.PM.settle();
        SiphonPools.PM.take(address(0), address(this), ethOut);
        emit SoldTwoHop(s.amountIn, hktReceived, ethOut);
        return abi.encode(ethOut);
    }

    /// @inheritdoc IInkVaultLiquidator
    function quoteSell(uint256 amountIn) external view override returns (uint256 wethOut) {
        return SiphonPools.quoteSell(amountIn);
    }

    /// @notice HKT a sale of `amountIn` SIPHON would receive from the first hop alone.
    function quoteSellFirstHop(uint256 amountIn) external view returns (uint256 hktOut) {
        return SiphonPools.quoteSellSiphon(amountIn);
    }

    function collateralToken() external pure returns (address) {
        return SiphonPools.SIPHON;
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
