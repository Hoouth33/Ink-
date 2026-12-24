// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IPoolManager, PoolKey, V4Lib} from "../interfaces/external/IUniswapV4.sol";
import {WiredPool} from "./WiredPool.sol";

interface IQuotronToken {
    function transfersOpen() external view returns (bool);
    function setSelfExempt(bool exempt) external;
    function erc721TransferExempt(address account) external view returns (bool);
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
}

/// @notice The canonical QUOTRON/ETH pool on Ink: a Uniswap v4 fork (Calamari) with QuotronInkHook.
/// The token only settles through this pool. currency0 is native ETH and currency1 is QUOTRON, the same order as
/// WETH/WIRED, so prices and quotes use the same formulas as WiredPool.
library QuotronPool {
    address internal constant QUOTRON = 0xfe858a0Dd13DB45Cc11E89902B44e139865e2012;
    IPoolManager internal constant PM = IPoolManager(0x6E4723A612831AfB9f5B2a5aE22723c37aAB9560);
    address internal constant HOOK = 0x4430996A106caF74658c4D6F62b4336fb263e5DC;
    /// @dev The only account the hook lets add or remove liquidity. Its owner is the QUOTRON team.
    address internal constant LIQUIDITY_MANAGER = 0x2CE6D603E4374bB4F8FD5Bcd1CC8a1194877409f;
    bytes32 internal constant POOL_ID = 0x2edb48a4d01bf1cccd40410c6ed38efdc955bc8d8e8e73c535b7236611df4a5a;
    /// @dev Constant in the hook, which cannot be changed. Taken from the ETH side of every swap.
    uint256 internal constant HOOK_FEE_BPS = 300;
    uint256 private constant PIPS = 1_000_000;
    uint256 private constant Q96 = 1 << 96;

    function key() internal pure returns (PoolKey memory) {
        return PoolKey(address(0), QUOTRON, 0x800000, 60, HOOK); // dynamic-fee flag; the hook sets the LP fee to 0
    }

    function grossSpot() internal view returns (uint256) {
        return WiredPool.wethPerWired(V4Lib.sqrtPriceX96(PM, POOL_ID));
    }

    function _slot() private pure returns (uint256) {
        return uint256(keccak256(abi.encodePacked(POOL_ID, V4Lib.POOLS_SLOT)));
    }

    function liquidity() internal view returns (uint128) {
        return uint128(uint256(PM.extsload(bytes32(_slot() + 3))));
    }

    /// @notice The project's full-range position, which is the whole pool today. Unlike the active liquidity, it does
    /// not grow when the same money is moved into a narrow range, where a fall in price would leave no market at all.
    function fullRangeLiquidity() internal view returns (uint128) {
        bytes32 position = keccak256(abi.encodePacked(LIQUIDITY_MANAGER, int24(-887220), int24(887220), bytes32(0)));
        // StateLibrary layout: Pool.State.positions sits 6 slots after slot0, and liquidity is a position's first word.
        return uint128(uint256(PM.extsload(keccak256(abi.encodePacked(position, bytes32(_slot() + 6))))));
    }

    /// @notice Protocol fee of the pool manager on sales, in pips (0.1% today, the v4 maximum).
    function sellFeePips() internal view returns (uint256) {
        return (uint256(PM.extsload(bytes32(_slot()))) >> 184 & 0xFFFFFF) >> 12;
    }

    /// @notice ETH out, after every fee, for selling `amountIn` QUOTRON inside the active range.
    function quoteSell(uint256 amountIn) internal view returns (uint256) {
        uint256 l = liquidity();
        if (amountIn == 0 || l == 0) return 0;
        uint256 sqrtP = V4Lib.sqrtPriceX96(PM, POOL_ID);
        uint256 sold = Math.mulDiv(amountIn, PIPS - sellFeePips(), PIPS);
        uint256 sqrtNext = sqrtP + Math.mulDiv(sold, Q96, l);
        uint256 gross = Math.mulDiv(l << 96, sqrtNext - sqrtP, sqrtNext) / sqrtP;
        return WiredPool.applyHookFee(gross, HOOK_FEE_BPS);
    }
}
