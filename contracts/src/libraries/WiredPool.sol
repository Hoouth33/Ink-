// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {InkAddresses as A} from "./InkAddresses.sol";
import {IPoolManager, PoolKey, V4Lib} from "../interfaces/external/IUniswapV4.sol";

/// @notice Fee view of ChimeraHook404 (verified source on explorer.inkonchain.com).
interface IChimeraHook404Fees {
    /// @notice Hook fee in bps for a pool; `exempt` is false for every caller that is not the Chimera router.
    function nominalBps(bytes32 id, bool exempt) external view returns (uint16);
}

/// @title WiredPool
/// @notice Read-only pricing helpers for the WIRED/WETH Uniswap v4 pool (WETH = currency0, WIRED = currency1).
/// @dev Prices are WETH wei per 1e18 WIRED. "Gross" means before the ChimeraHook404 fee on WETH output;
/// "net" means after it. All math uses 512-bit mulDiv, so no valid sqrtPrice can overflow it.
library WiredPool {
    IPoolManager internal constant PM = IPoolManager(A.POOL_MANAGER);
    bytes32 internal constant POOL_ID = A.WIRED_POOL_ID;

    /// @dev StateLibrary layout: Pool.State.liquidity sits 3 slots after slot0.
    uint256 internal constant LIQUIDITY_OFFSET = 3;
    /// @dev ChimeraHook404 caps the sum of its rates at 1000 bps (FEE_CAP). Used if the fee view fails.
    uint256 internal constant HOOK_FEE_CAP_BPS = 1000;
    uint256 internal constant BPS = 10_000;
    uint256 internal constant PIPS = 1_000_000;
    uint256 internal constant Q96 = 1 << 96;

    function key() internal pure returns (PoolKey memory) {
        return PoolKey(
            A.WIRED_POOL_CURRENCY0,
            A.WIRED_POOL_CURRENCY1,
            A.WIRED_POOL_FEE,
            A.WIRED_POOL_TICK_SPACING,
            A.WIRED_POOL_HOOKS
        );
    }

    function _stateSlot() private pure returns (bytes32) {
        return keccak256(abi.encodePacked(POOL_ID, V4Lib.POOLS_SLOT));
    }

    /// @notice Current sqrtPriceX96 of the pool (sqrt of WIRED per WETH, Q64.96).
    function sqrtPriceX96() internal view returns (uint160) {
        return V4Lib.sqrtPriceX96(PM, POOL_ID);
    }

    /// @notice Active liquidity. All of it is one launch position whose range ends at the launch price, far below
    /// any realistic price.
    function liquidity() internal view returns (uint128) {
        bytes32 slot = bytes32(uint256(_stateSlot()) + LIQUIDITY_OFFSET);
        return uint128(uint256(PM.extsload(slot)));
    }

    /// @notice PoolManager swap fee in pips for oneForZero swaps (selling WIRED): protocol fee plus LP fee.
    /// Both are zero on this pool today (key.fee == 0, no protocol fee), but read them anyway.
    function sellSwapFeePips() internal view returns (uint256) {
        uint256 word = uint256(PM.extsload(_stateSlot()));
        // slot0: sqrtPriceX96 (160) | tick (24) | protocolFee (24) | lpFee (24)
        uint256 protocolFee = (word >> 184) & 0xFFFFFF;
        uint256 lpFee = (word >> 208) & 0xFFFFFF;
        uint256 pf = protocolFee >> 12; // upper 12 bits: oneForZero
        // ProtocolFeeLibrary.calculateSwapFee
        return pf + lpFee - (pf * lpFee) / PIPS;
    }

    /// @notice Hook fee on WETH output, in bps. Falls back to the hook's hard cap if the view fails.
    function hookFeeBps() internal view returns (uint256 bps) {
        try IChimeraHook404Fees(A.WIRED_POOL_HOOKS).nominalBps(POOL_ID, false) returns (uint16 b) {
            bps = b > BPS ? BPS : b;
        } catch {
            bps = HOOK_FEE_CAP_BPS;
        }
    }

    function applyHookFee(uint256 grossWeth, uint256 feeBps) internal pure returns (uint256) {
        return grossWeth - Math.mulDiv(grossWeth, feeBps, BPS);
    }

    /// @notice WETH wei per 1e18 WIRED implied by a sqrtPriceX96, before any fee.
    /// price(currency1 per currency0) = sqrtP^2 / 2^192, so WETH per WIRED = 2^192 / sqrtP^2.
    function wethPerWired(uint160 sqrtP) internal pure returns (uint256) {
        if (sqrtP <= type(uint128).max) {
            // sqrtP^2 fits in 256 bits: exact single mulDiv.
            return Math.mulDiv(1e18, 1 << 192, uint256(sqrtP) * sqrtP);
        }
        // sqrtP^2 / 2^64 fits; the result is tiny here anyway (< 1e18 * 2^-64).
        return Math.mulDiv(1e18, 1 << 128, Math.mulDiv(sqrtP, sqrtP, 1 << 64));
    }

    /// @notice Gross spot price now (before the hook fee).
    function grossSpot() internal view returns (uint256) {
        return wethPerWired(sqrtPriceX96());
    }

    /// @notice WETH out (before the hook fee) for selling `amountIn` WIRED, using the same math as the
    /// v4 PoolManager for a single full-range liquidity band. This is the constant-product formula on the
    /// virtual reserves x = L/sqrtP (WETH) and y = L*sqrtP (WIRED): dx = x*dy/(y+dy).
    /// @dev The hook rejects swaps that end beyond the full-range ticks; reaching them would need ~1e38 WIRED
    /// per WETH, far beyond WIRED's 999-unit cap, so the quote ignores that bound.
    function quoteSellGross(uint256 amountIn) internal view returns (uint256) {
        uint256 l = liquidity();
        if (amountIn == 0 || l == 0) return 0;
        uint256 sqrtP = sqrtPriceX96();
        uint256 fee = sellSwapFeePips();
        uint256 amountLessFee = fee == 0 ? amountIn : Math.mulDiv(amountIn, PIPS - fee, PIPS);
        // SqrtPriceMath.getNextSqrtPriceFromAmount1RoundingDown (add = true)
        uint256 sqrtNext = sqrtP + Math.mulDiv(amountLessFee, Q96, l);
        // SqrtPriceMath.getAmount0Delta(sqrtP, sqrtNext, L, roundUp = false)
        return Math.mulDiv(l << 96, sqrtNext - sqrtP, sqrtNext) / sqrtP;
    }
}
