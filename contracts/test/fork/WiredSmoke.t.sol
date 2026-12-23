// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test, console2} from "forge-std/Test.sol";
import {InkAddresses as A} from "../../src/libraries/InkAddresses.sol";
import {IChimeraToken404, IWETH} from "../../src/interfaces/external/IChimeraToken404.sol";
import {IPoolManager, IUnlockCallback, PoolKey, SwapParams, V4Lib} from "../../src/interfaces/external/IUniswapV4.sol";

/// @dev Minimal contract that holds WIRED and sells it on the v4 pool, as the liquidator will.
contract SmokeSeller is IUnlockCallback {
    IPoolManager constant PM = IPoolManager(A.POOL_MANAGER);
    IChimeraToken404 constant WIRED = IChimeraToken404(A.WIRED);

    constructor() {
        WIRED.setSkipNFT(true);
    }

    function sell(uint256 amountIn) external returns (uint256 wethOut) {
        wethOut = abi.decode(PM.unlock(abi.encode(amountIn)), (uint256));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == address(PM), "PM");
        uint256 amountIn = abi.decode(data, (uint256));
        PoolKey memory key = PoolKey(
            A.WIRED_POOL_CURRENCY0,
            A.WIRED_POOL_CURRENCY1,
            A.WIRED_POOL_FEE,
            A.WIRED_POOL_TICK_SPACING,
            A.WIRED_POOL_HOOKS
        );
        // WIRED is currency1, WETH is currency0: selling WIRED is oneForZero.
        int256 delta = PM.swap(key, SwapParams(false, -int256(amountIn), V4Lib.MAX_SQRT_PRICE - 1), "");
        int128 owed1 = V4Lib.amount1(delta);
        int128 got0 = V4Lib.amount0(delta);
        require(owed1 < 0 && got0 > 0, "DELTA");
        PM.sync(A.WIRED);
        WIRED.transfer(address(PM), uint256(uint128(-owed1)));
        PM.settle();
        PM.take(A.WETH, address(this), uint256(uint128(got0)));
        return abi.encode(uint256(uint128(got0)));
    }
}

contract WiredSmokeTest is Test {
    uint256 constant FORK_BLOCK = 64222598;
    address constant HOLDER = 0x0cC7CEdb0935ceaB0B4A6B38eE7dcfd403b19A7b; // EOA with ~7 WIRED
    IChimeraToken404 constant WIRED = IChimeraToken404(A.WIRED);
    IPoolManager constant PM = IPoolManager(A.POOL_MANAGER);

    SmokeSeller seller;

    function setUp() public {
        vm.createSelectFork(vm.envOr("INK_RPC_URL", string("https://rpc-gel.inkonchain.com")), FORK_BLOCK);
        seller = new SmokeSeller();
    }

    function test_poolIdMatchesKey() public pure {
        bytes32 id = keccak256(
            abi.encode(
                A.WIRED_POOL_CURRENCY0,
                A.WIRED_POOL_CURRENCY1,
                A.WIRED_POOL_FEE,
                A.WIRED_POOL_TICK_SPACING,
                A.WIRED_POOL_HOOKS
            )
        );
        assertEq(id, A.WIRED_POOL_ID);
    }

    function test_contractHoldsWiredWithoutNFTs() public {
        assertTrue(WIRED.skipNFT(address(seller)));
        vm.prank(HOLDER);
        WIRED.transfer(address(seller), 1e18);
        assertEq(WIRED.balanceOf(address(seller)), 1e18);
        assertEq(WIRED.darkIds(address(seller)).length, 0);
    }

    function test_spotPriceReadable() public view {
        uint256 sqrtP = V4Lib.sqrtPriceX96(PM, A.WIRED_POOL_ID);
        // price = currency1 per currency0 = WIRED per WETH. WETH per WIRED = 2^192 / sqrtP^2.
        uint256 wethPerWired = (uint256(1) << 192) / (sqrtP * sqrtP / 1e18);
        console2.log("spot WETH per WIRED (wei)", wethPerWired);
        assertGt(wethPerWired, 1e18); // roughly 2.4 ETH at the fork block
        assertLt(wethPerWired, 5e18);
    }

    function test_contractCanSellWired() public {
        vm.prank(HOLDER);
        WIRED.transfer(address(seller), 1e18);
        uint256 out = seller.sell(1e18);
        console2.log("WETH out for 1 WIRED", out);
        assertEq(IWETH(A.WETH).balanceOf(address(seller)), out);
        assertEq(WIRED.balanceOf(address(seller)), 0);
        assertGt(out, 1.5e18);
    }

    function test_sellImpactForSeveralUnits() public {
        vm.startPrank(HOLDER);
        WIRED.transfer(address(seller), 6e18);
        vm.stopPrank();
        uint256 first = seller.sell(1e18);
        uint256 rest = seller.sell(5e18);
        console2.log("1st WIRED out", first);
        console2.log("avg of next 5 out", rest / 5);
    }
}
