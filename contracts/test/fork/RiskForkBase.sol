// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {InkAddresses as A} from "../../src/libraries/InkAddresses.sol";
import {WiredPool} from "../../src/libraries/WiredPool.sol";
import {IChimeraToken404, IWETH} from "../../src/interfaces/external/IChimeraToken404.sol";
import {IPoolManager, IUnlockCallback, SwapParams, V4Lib} from "../../src/interfaces/external/IUniswapV4.sol";

/// @dev Test-only trader that moves the real pool in either direction (exact input, as the hook requires).
contract PoolTrader is IUnlockCallback {
    IPoolManager constant PM = IPoolManager(A.POOL_MANAGER);

    constructor() {
        IChimeraToken404(A.WIRED).setSkipNFT(true);
    }

    /// @notice Sell WIRED held by this contract for WETH (pushes the WETH-per-WIRED price down).
    function sellWired(uint256 amountIn) external returns (uint256 wethOut) {
        (, uint256 out) = abi.decode(PM.unlock(abi.encode(false, amountIn)), (uint256, uint256));
        return out;
    }

    /// @notice Buy WIRED with WETH held by this contract (pushes the WETH-per-WIRED price up).
    function buyWired(uint256 wethIn) external returns (uint256 wiredOut) {
        (, uint256 out) = abi.decode(PM.unlock(abi.encode(true, wethIn)), (uint256, uint256));
        return out;
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == address(PM), "PM");
        (bool zeroForOne, uint256 amountIn) = abi.decode(data, (bool, uint256));
        uint160 limit = zeroForOne ? V4Lib.MIN_SQRT_PRICE + 1 : V4Lib.MAX_SQRT_PRICE - 1;
        int256 delta = PM.swap(WiredPool.key(), SwapParams(zeroForOne, -int256(amountIn), limit), "");
        (address tokenIn, address tokenOut) = zeroForOne ? (A.WETH, A.WIRED) : (A.WIRED, A.WETH);
        int128 dIn = zeroForOne ? V4Lib.amount0(delta) : V4Lib.amount1(delta);
        int128 dOut = zeroForOne ? V4Lib.amount1(delta) : V4Lib.amount0(delta);
        require(dIn < 0 && dOut > 0, "DELTA");
        PM.sync(tokenIn);
        IWETH(tokenIn).transfer(address(PM), uint256(uint128(-dIn)));
        PM.settle();
        PM.take(tokenOut, address(this), uint256(uint128(dOut)));
        return abi.encode(uint256(uint128(-dIn)), uint256(uint128(dOut)));
    }
}

abstract contract RiskForkBase is Test {
    uint256 constant FORK_BLOCK = 64222598;
    /// EOA with ~7 WIRED at the fork block (same as WiredSmoke.t.sol).
    address constant HOLDER = 0x0cC7CEdb0935ceaB0B4A6B38eE7dcfd403b19A7b;

    IChimeraToken404 constant WIRED = IChimeraToken404(A.WIRED);
    IWETH constant WETH = IWETH(A.WETH);

    PoolTrader trader;

    function _fork() internal {
        vm.createSelectFork(vm.envOr("INK_RPC_URL", string("https://rpc-gel.inkonchain.com")), FORK_BLOCK);
        trader = new PoolTrader();
    }

    function _grossSpot() internal view returns (uint256) {
        return WiredPool.grossSpot();
    }

    function _net(uint256 gross) internal pure returns (uint256) {
        return gross - gross * 300 / 10_000;
    }

    /// @dev Buy WIRED with `wethIn` fresh WETH (dealt).
    function _pushUp(uint256 wethIn) internal returns (uint256 wiredOut) {
        deal(A.WETH, address(trader), WETH.balanceOf(address(trader)) + wethIn);
        wiredOut = trader.buyWired(wethIn);
    }

    /// @dev Sell `wiredIn` fresh WIRED (dealt; the trader has skipNFT set, so no NFT bookkeeping).
    function _pushDown(uint256 wiredIn) internal returns (uint256 wethOut) {
        deal(A.WIRED, address(trader), WIRED.balanceOf(address(trader)) + wiredIn);
        wethOut = trader.sellWired(wiredIn);
    }

    function _bpsDiff(uint256 a, uint256 b) internal pure returns (uint256) {
        uint256 d = a > b ? a - b : b - a;
        return d * 10_000 / b;
    }
}
