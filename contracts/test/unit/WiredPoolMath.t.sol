// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {WiredPool} from "../../src/libraries/WiredPool.sol";
import {V4Lib} from "../../src/interfaces/external/IUniswapV4.sol";

contract WiredPoolMathTest is Test {
    function price(uint160 sqrtP) external pure returns (uint256) {
        return WiredPool.wethPerWired(sqrtP);
    }

    /// @notice Never reverts on any valid sqrtPrice and is monotonically decreasing in sqrtPrice.
    function testFuzz_wethPerWiredNoOverflow(uint160 a, uint160 b) public view {
        a = uint160(bound(a, V4Lib.MIN_SQRT_PRICE, V4Lib.MAX_SQRT_PRICE));
        b = uint160(bound(b, a, V4Lib.MAX_SQRT_PRICE));
        assertGe(this.price(a), this.price(b));
    }

    function test_extremes() public view {
        // At MIN_SQRT_PRICE: 1e18 * 2^192 / 4295128739^2 ≈ 3.4e56, fits easily.
        assertGt(this.price(V4Lib.MIN_SQRT_PRICE), 1e56);
        assertEq(this.price(V4Lib.MAX_SQRT_PRICE), 0);
        // sqrtP = 2^96 is price 1.
        assertEq(this.price(uint160(1 << 96)), 1e18);
        // sqrtP = 2^97 is 4 WIRED per WETH, 0.25 WETH per WIRED. Crosses the 2^128 branch boundary below.
        assertEq(this.price(uint160(1 << 97)), 0.25e18);
        assertEq(this.price(uint160(1 << 128)), 0); // 1e18 * 2^192 / 2^256 < 1
        assertEq(this.price(uint160((1 << 128) + 1)), 0);
    }

    /// @notice Exact against a direct computation wherever sqrtP^2 fits in 256 bits.
    function testFuzz_exactBelow2pow128(uint128 s) public view {
        s = uint128(bound(s, V4Lib.MIN_SQRT_PRICE, type(uint128).max));
        uint256 sq = uint256(s) * s;
        // 1e18 * 2^192 / sq computed as (2^192 / sq) * 1e18 + remainder part, checked via the defining inequality.
        uint256 p = this.price(uint160(s));
        // p = floor(1e18 * 2^192 / sq)  <=>  p * sq <= 1e18 * 2^192 < (p + 1) * sq, compared in 512 bits via mulmod-free bounds.
        assertTrue(_le(p, sq) && !_le(p + 1, sq));
    }

    /// @dev Is x * sq <= 1e18 * 2^192 ? Uses 512-bit comparison through high/low words.
    function _le(uint256 x, uint256 sq) private pure returns (bool) {
        (uint256 hi, uint256 lo) = _mul512(x, sq);
        (uint256 rhi, uint256 rlo) = _mul512(1e18, 1 << 192);
        return hi < rhi || (hi == rhi && lo <= rlo);
    }

    function _mul512(uint256 a, uint256 b) private pure returns (uint256 hi, uint256 lo) {
        assembly {
            let mm := mulmod(a, b, not(0))
            lo := mul(a, b)
            hi := sub(sub(mm, lo), lt(mm, lo))
        }
    }
}
