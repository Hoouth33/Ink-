// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IPoolManager, PoolKey, V4Lib} from "../interfaces/external/IUniswapV4.sol";
import {WiredPool} from "./WiredPool.sol";

interface ISiphonToken {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
    function decimals() external view returns (uint8);
    function totalSupply() external view returns (uint256);
}

/// @title SiphonPools
/// @notice Read-only pricing helpers for the two Uniswap v4 pools a SIPHON sale must cross:
/// SIPHON -> HKT -> ETH. Both pools live on the same PoolManager as the WIRED pool, have a 0 LP fee and
/// tick spacing 60, and carry a Hookit MasterLaunchHook that takes its fee from the quote side of a swap.
/// @dev Verified on Ink mainnet on 2026-12-28 (block 64952255) by reading the factories'
/// `poolKeyOfMarket` and hashing the keys back to the pool ids, and by quoting the Hookit router:
/// selling 1 SIPHON returned 9,882.6 HKT against a 10,197.7 HKT spot (a 3% quote-side fee plus impact),
/// and selling 10,000 HKT returned 0.053199 ETH against a 0.053764 ETH spot (a 1% quote-side fee plus
/// impact). The hook fees are frozen at launch, but they are constants here, not read live, because the
/// hook exposes no fee view we could verify; see docs/SIPHON.md.
/// Prices are wei per 1e18 of the token. "Gross" means before the hook fees; "net" means after both.
library SiphonPools {
    /// @notice The fungible SIPHON coin. Only this is collateral: converting a whole coin into its creature
    /// NFT is a separate contract, and converting back burns 5%, so the NFT is never taken here.
    address internal constant SIPHON = 0xECFEF29306BFC7b8d4cE714A289a54f251e06338;
    /// @notice HOOKIT, the quote token of the SIPHON pool and itself a hooked token paired with ETH.
    address internal constant HKT = 0xcf010BA185Fd6ee6027b141e2C32614D673f8258;

    IPoolManager internal constant PM = IPoolManager(0x360E68faCcca8cA495c1B759Fd9EEe466db9FB32);

    // Hop 1: currency0 = HKT, currency1 = SIPHON. Hook: MasterLaunchHookV3 (URC-5 404).
    bytes32 internal constant SIPHON_POOL_ID = 0x3127063f493c97df552b55525dbeff328ea5b4e0229a423e508fb22720f5f22d;
    address internal constant SIPHON_POOL_HOOKS = 0xE6486Ee5C2004D070443b29B5Cf4672133523FFf;
    /// @dev Hookit factory that launched SIPHON (launch id 111); `poolKeyOfMarket(111, 0)` returns this key.
    address internal constant SIPHON_FACTORY = 0xa770FDc230ac498563279D00d0519Ece7b04f109;

    // Hop 2: currency0 = native ETH, currency1 = HKT. Hook: MasterLaunchHook.
    bytes32 internal constant HKT_POOL_ID = 0xdc2f8c6d0a436fd2fb35c1003caf4acb25da7b58bd1475c7039917a30cb3ad59;
    address internal constant HKT_POOL_HOOKS = 0xBD7E7815C640a67cAbD9a93A15D1f250AAeeaAc8;
    /// @dev Hookit factory that launched HKT (launch id 2); `poolKeyOfMarket(2, 0)` returns this key.
    address internal constant HKT_FACTORY = 0xAB6eaE3092AE574BEF0A16505FDf137072DCafdd;

    /// @notice Hook fee on the HKT a SIPHON sale receives: the 1% Hookit base fee plus a 2% hook tax.
    uint256 internal constant SIPHON_HOP_FEE_BPS = 300;
    /// @notice Hook fee on the ETH an HKT sale receives: the 1% Hookit base fee, no extra tax observed.
    uint256 internal constant HKT_HOP_FEE_BPS = 100;
    /// @notice Both hops together: 1 - (1 - 3%) * (1 - 1%) = 3.97%.
    uint256 internal constant COMBINED_FEE_BPS = 397;

    uint256 private constant BPS = 10_000;
    uint256 private constant PIPS = 1_000_000;
    uint256 private constant Q96 = 1 << 96;

    function siphonKey() internal pure returns (PoolKey memory) {
        return PoolKey(HKT, SIPHON, 0, 60, SIPHON_POOL_HOOKS);
    }

    function hktKey() internal pure returns (PoolKey memory) {
        return PoolKey(address(0), HKT, 0, 60, HKT_POOL_HOOKS);
    }

    // ---- Prices ----

    /// @notice HKT wei per 1e18 SIPHON at the first pool's spot, before any fee.
    function hktPerSiphon() internal view returns (uint256) {
        // currency1/currency0 is SIPHON per HKT, so its inverse is HKT per SIPHON: same shape as WIRED.
        uint160 sqrtP = V4Lib.sqrtPriceX96(PM, SIPHON_POOL_ID);
        return sqrtP == 0 ? 0 : WiredPool.wethPerWired(sqrtP);
    }

    /// @notice ETH wei per 1e18 HKT at the second pool's spot, before any fee.
    function ethPerHkt() internal view returns (uint256) {
        uint160 sqrtP = V4Lib.sqrtPriceX96(PM, HKT_POOL_ID);
        return sqrtP == 0 ? 0 : WiredPool.wethPerWired(sqrtP);
    }

    /// @notice Gross spot price of SIPHON in ETH wei per 1e18 SIPHON, through both pools, before fees.
    /// @dev Zero if either pool reports a zero price, so a broken pool can never price collateral.
    function grossSpot() internal view returns (uint256) {
        uint256 a = hktPerSiphon();
        uint256 b = ethPerHkt();
        if (a == 0 || b == 0) return 0;
        return Math.mulDiv(a, b, 1e18);
    }

    // ---- Liquidity ----

    function _slot(bytes32 poolId) private pure returns (uint256) {
        return uint256(keccak256(abi.encodePacked(poolId, V4Lib.POOLS_SLOT)));
    }

    /// @notice Active liquidity of one pool (StateLibrary layout: 3 slots after slot0).
    function poolLiquidity(bytes32 poolId) internal view returns (uint128) {
        return uint128(uint256(PM.extsload(bytes32(_slot(poolId) + 3))));
    }

    /// @notice PoolManager swap fee in pips for selling currency1 (protocol fee plus LP fee).
    /// Both are zero on these pools today; read live anyway, as WiredPool does.
    function sellFeePips(bytes32 poolId) internal view returns (uint256) {
        uint256 word = uint256(PM.extsload(bytes32(_slot(poolId))));
        uint256 protocolFee = (word >> 184) & 0xFFFFFF;
        uint256 lpFee = (word >> 208) & 0xFFFFFF;
        uint256 pf = protocolFee >> 12; // upper 12 bits: oneForZero
        return pf + lpFee - (pf * lpFee) / PIPS;
    }

    /// @notice Virtual quote-side reserve of a pool: what a sale of currency1 is paid from, in currency0 wei.
    function quoteReserve(bytes32 poolId) internal view returns (uint256) {
        uint256 l = poolLiquidity(poolId);
        uint256 sqrtP = V4Lib.sqrtPriceX96(PM, poolId);
        if (l == 0 || sqrtP == 0) return 0;
        return Math.mulDiv(l, Q96, sqrtP);
    }

    /// @notice ETH value of the HKT reserve a SIPHON sale is paid from.
    function siphonPoolEthDepth() internal view returns (uint256) {
        uint256 hkt = quoteReserve(SIPHON_POOL_ID);
        uint256 px = ethPerHkt();
        if (hkt == 0 || px == 0) return 0;
        return Math.mulDiv(hkt, px, 1e18);
    }

    /// @notice ETH reserve an HKT sale is paid from.
    function hktPoolEthDepth() internal view returns (uint256) {
        return quoteReserve(HKT_POOL_ID);
    }

    /// @notice The thinner of the two hops, in ETH wei. A liquidation crosses both, so the smaller depth
    /// is what bounds it. Compared against `minLiquidity` in the oracle.
    function ethDepth() internal view returns (uint256) {
        uint256 a = siphonPoolEthDepth();
        uint256 b = hktPoolEthDepth();
        return a < b ? a : b;
    }

    // ---- Quotes ----

    /// @notice Currency0 out, after the hook fee, for selling `amountIn` of currency1 in one pool,
    /// inside the active range. Same constant-product math as WiredPool.quoteSellGross.
    function quoteSellHop(bytes32 poolId, uint256 amountIn, uint256 hookFeeBps) internal view returns (uint256) {
        uint256 l = poolLiquidity(poolId);
        if (amountIn == 0 || l == 0) return 0;
        uint256 sqrtP = V4Lib.sqrtPriceX96(PM, poolId);
        if (sqrtP == 0) return 0;
        uint256 fee = sellFeePips(poolId);
        uint256 sold = fee == 0 ? amountIn : Math.mulDiv(amountIn, PIPS - fee, PIPS);
        uint256 sqrtNext = sqrtP + Math.mulDiv(sold, Q96, l);
        uint256 gross = Math.mulDiv(l << 96, sqrtNext - sqrtP, sqrtNext) / sqrtP;
        return WiredPool.applyHookFee(gross, hookFeeBps);
    }

    /// @notice HKT out for selling `amountIn` SIPHON, after the first hop's hook fee.
    function quoteSellSiphon(uint256 amountIn) internal view returns (uint256) {
        return quoteSellHop(SIPHON_POOL_ID, amountIn, SIPHON_HOP_FEE_BPS);
    }

    /// @notice ETH out for selling `amountIn` HKT, after the second hop's hook fee.
    function quoteSellHkt(uint256 amountIn) internal view returns (uint256) {
        return quoteSellHop(HKT_POOL_ID, amountIn, HKT_HOP_FEE_BPS);
    }

    /// @notice ETH out for selling `amountIn` SIPHON through both hops, after both hook fees.
    function quoteSell(uint256 amountIn) internal view returns (uint256) {
        return quoteSellHkt(quoteSellSiphon(amountIn));
    }
}
