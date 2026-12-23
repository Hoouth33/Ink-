// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice Minimal Uniswap v4 types and PoolManager surface used by InkVault.
/// Kept local so the repo does not depend on v4-core.

struct PoolKey {
    address currency0;
    address currency1;
    uint24 fee;
    int24 tickSpacing;
    address hooks;
}

struct SwapParams {
    bool zeroForOne;
    /// Negative = exact input. The WIRED hook only accepts exact input.
    int256 amountSpecified;
    uint160 sqrtPriceLimitX96;
}

interface IUnlockCallback {
    function unlockCallback(bytes calldata data) external returns (bytes memory);
}

interface IPoolManager {
    function unlock(bytes calldata data) external returns (bytes memory);
    /// @return swapDelta packed BalanceDelta: amount0 in the upper 128 bits, amount1 in the lower 128 bits.
    function swap(PoolKey memory key, SwapParams memory params, bytes calldata hookData)
        external
        returns (int256 swapDelta);
    function sync(address currency) external;
    function settle() external payable returns (uint256 paid);
    function take(address currency, address to, uint256 amount) external;
    function extsload(bytes32 slot) external view returns (bytes32 value);
}

library V4Lib {
    uint160 internal constant MIN_SQRT_PRICE = 4295128739;
    uint160 internal constant MAX_SQRT_PRICE = 1461446703485210103287273052203988822378723970342;
    /// StateLibrary.POOLS_SLOT
    bytes32 internal constant POOLS_SLOT = bytes32(uint256(6));

    function amount0(int256 delta) internal pure returns (int128) {
        return int128(delta >> 128);
    }

    function amount1(int256 delta) internal pure returns (int128) {
        return int128(delta);
    }

    /// @notice Current sqrtPriceX96 of a pool, read from PoolManager storage.
    function sqrtPriceX96(IPoolManager pm, bytes32 poolId) internal view returns (uint160) {
        bytes32 stateSlot = keccak256(abi.encodePacked(poolId, POOLS_SLOT));
        return uint160(uint256(pm.extsload(stateSlot)));
    }
}
