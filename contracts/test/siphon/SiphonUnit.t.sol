// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {InkAddresses as A} from "../../src/libraries/InkAddresses.sol";
import {SiphonPools} from "../../src/libraries/SiphonPools.sol";
import {IUnlockCallback, PoolKey, SwapParams, V4Lib} from "../../src/interfaces/external/IUniswapV4.sol";
import {InkVaultPool} from "../../src/InkVaultPool.sol";
import {InkVaultCollateral} from "../../src/InkVaultCollateral.sol";
import {SiphonCollateral, SiphonOracle} from "../../src/siphon/SiphonContracts.sol";
import {SiphonLiquidator} from "../../src/siphon/SiphonLiquidator.sol";
import {MockWIRED, MockWETH} from "../mocks/Mocks.sol";

/// @dev A PoolManager stand-in etched at the real address: crafted slot0/liquidity for the oracle and
/// quote math, and a constant-product swap (with the hook fees) for the liquidator.
contract MockPoolManager {
    uint256 internal constant Q96 = 1 << 96;

    struct Pool {
        uint160 sqrtP;
        uint128 liquidity;
        uint24 protocolFee;
        uint24 lpFee;
    }

    mapping(bytes32 => Pool) public pools;
    mapping(bytes32 => bytes32) public rawSlots;

    function setPool(bytes32 poolId, uint160 sqrtP, uint128 liquidity) external {
        pools[poolId] = Pool(sqrtP, liquidity, 0, 0);
    }

    function setFees(bytes32 poolId, uint24 protocolFee, uint24 lpFee) external {
        pools[poolId].protocolFee = protocolFee;
        pools[poolId].lpFee = lpFee;
    }

    function extsload(bytes32 slot) external view returns (bytes32) {
        // The library reads keccak(poolId, POOLS_SLOT) and that + 3.
        bytes32[2] memory ids = [SiphonPools.SIPHON_POOL_ID, SiphonPools.HKT_POOL_ID];
        for (uint256 i; i < 2; i++) {
            uint256 base = uint256(keccak256(abi.encodePacked(ids[i], V4Lib.POOLS_SLOT)));
            Pool memory p = pools[ids[i]];
            if (uint256(slot) == base) {
                return bytes32(uint256(p.sqrtP) | (uint256(p.protocolFee) << 184) | (uint256(p.lpFee) << 208));
            }
            if (uint256(slot) == base + 3) return bytes32(uint256(p.liquidity));
        }
        return rawSlots[slot];
    }

    function unlock(bytes calldata data) external returns (bytes memory) {
        return IUnlockCallback(msg.sender).unlockCallback(data);
    }

    /// @dev Exact-input sale of currency1 only, which is all the liquidator does. The hook fee comes
    /// off the currency0 output: 3% when selling SIPHON, 1% when selling HKT.
    function swap(PoolKey memory key, SwapParams memory params, bytes calldata) external returns (int256) {
        require(!params.zeroForOne && params.amountSpecified < 0, "mock: sell c1 only");
        bytes32 poolId = keccak256(abi.encode(key));
        Pool storage p = pools[poolId];
        require(p.liquidity > 0 && p.sqrtP > 0, "mock: empty pool");
        uint256 amountIn = uint256(-params.amountSpecified);
        uint256 sqrtNext = p.sqrtP + Math.mulDiv(amountIn, Q96, p.liquidity);
        uint256 gross = Math.mulDiv(uint256(p.liquidity) << 96, sqrtNext - p.sqrtP, sqrtNext) / p.sqrtP;
        uint256 feeBps = key.currency1 == SiphonPools.SIPHON ? 300 : 100;
        uint256 out = gross - gross * feeBps / 10_000;
        p.sqrtP = uint160(sqrtNext);
        // BalanceDelta packing: amount0 in the upper 128 bits, amount1 (negative) in the lower.
        uint256 packed = (out << 128) | ((uint256(1) << 128) - amountIn);
        return int256(packed);
    }

    function sync(address) external {}

    function settle() external payable returns (uint256) {
        return msg.value;
    }

    function take(address currency, address to, uint256 amount) external {
        if (currency == address(0)) {
            (bool ok,) = payable(to).call{value: amount}("");
            require(ok, "mock: eth");
        } else {
            require(MockWIRED(currency).transfer(to, amount), "mock: token");
        }
    }

    receive() external payable {}
}

/// @notice Deterministic unit tests: the real contracts against a mocked PoolManager with crafted
/// pool states. No fork, so these also run where no Ink RPC is available.
contract SiphonUnitTest is Test {
    uint256 internal constant Q96 = 1 << 96;
    // Pool 1: 10,000 HKT per SIPHON (sqrt ratio 0.01), 1,000 SIPHON / 10M HKT virtual reserves.
    uint160 internal constant SQRT1 = uint160(Q96 / 100);
    uint128 internal constant L1 = 1e23;
    // Pool 2: 200,000 HKT per ETH (sqrt ratio about 447.2136), 100 ETH / 20M HKT virtual reserves.
    uint160 internal constant SQRT2 = uint160(Q96 * 4_472_136 / 10_000);
    uint128 internal constant L2 = 44_721_360_000_000_000_000_000;

    address internal constant SAFE = address(0x5AFE);
    address internal constant ALICE = address(0xA11CE77);
    address internal constant LENDER = address(0x1E4D);

    MockPoolManager internal pm;

    function setUp() public {
        pm = MockPoolManager(payable(address(SiphonPools.PM)));
        vm.etch(address(SiphonPools.PM), address(new MockPoolManager()).code);
        vm.etch(SiphonPools.SIPHON, address(new MockWIRED()).code);
        vm.etch(SiphonPools.HKT, address(new MockWIRED()).code);
        vm.etch(A.WETH, address(new MockWETH()).code);
        pm.setPool(SiphonPools.SIPHON_POOL_ID, SQRT1, L1);
        pm.setPool(SiphonPools.HKT_POOL_ID, SQRT2, L2);
        vm.deal(address(SiphonPools.PM), 10_000 ether);
        vm.warp(1_800_000_000);
    }

    function _keeper(SiphonOracle oracle, uint256 minutes_) internal {
        for (uint256 i; i < minutes_; i++) {
            vm.warp(block.timestamp + 60);
            oracle.poke();
        }
    }

    // ---- Pool math ----

    function test_pricesAndScale() public view {
        assertApproxEqRel(SiphonPools.hktPerSiphon(), 10_000e18, 0.001e18);
        assertApproxEqRel(SiphonPools.ethPerHkt(), 5e12, 0.001e18);
        assertApproxEqRel(SiphonPools.grossSpot(), 0.05 ether, 0.001e18);
        assertApproxEqRel(SiphonPools.siphonPoolEthDepth(), 50 ether, 0.01e18);
        assertApproxEqRel(SiphonPools.hktPoolEthDepth(), 100 ether, 0.01e18);
        assertApproxEqRel(SiphonPools.ethDepth(), 50 ether, 0.01e18);
    }

    function test_quoteMath() public view {
        // Selling 1 SIPHON: about 9,700 HKT after the 3% fee and impact, then about 0.0480 ETH.
        uint256 hktOut = SiphonPools.quoteSellSiphon(1e18);
        assertApproxEqRel(hktOut, 9_690e18, 0.01e18);
        uint256 ethOut = SiphonPools.quoteSell(1e18);
        assertApproxEqRel(ethOut, 0.048 ether, 0.01e18);
        assertLt(ethOut, SiphonPools.grossSpot(), "fees and impact come off the spot value");
        assertEq(SiphonPools.quoteSell(0), 0);
        // Bigger sales get a worse average price on both hops.
        uint256 avg1 = SiphonPools.quoteSell(1e18);
        uint256 avg50 = SiphonPools.quoteSell(50e18) / 50;
        assertLt(avg50, avg1);
    }

    function test_quoteWithPoolFees() public {
        uint256 before = SiphonPools.quoteSell(1e18);
        pm.setFees(SiphonPools.SIPHON_POOL_ID, 0, 10_000); // 1% LP fee in pips
        assertEq(SiphonPools.sellFeePips(SiphonPools.SIPHON_POOL_ID), 10_000);
        assertLt(SiphonPools.quoteSell(1e18), before);
    }

    function test_emptyPoolQuotesZero() public {
        pm.setPool(SiphonPools.SIPHON_POOL_ID, SQRT1, 0);
        assertEq(SiphonPools.quoteSellSiphon(1e18), 0);
        assertEq(SiphonPools.quoteSell(1e18), 0);
        assertEq(SiphonPools.ethDepth(), 0);
        pm.setPool(SiphonPools.SIPHON_POOL_ID, 0, L1);
        assertEq(SiphonPools.hktPerSiphon(), 0);
        assertEq(SiphonPools.grossSpot(), 0);
        assertEq(SiphonPools.quoteSell(1e18), 0, "zero price quotes zero");
    }

    function testFuzz_quoteMonotonicAndBounded(uint256 a, uint256 b) public view {
        a = bound(a, 0, 50e18);
        b = bound(b, a, 50e18);
        uint256 qa = SiphonPools.quoteSell(a);
        uint256 qb = SiphonPools.quoteSell(b);
        assertLe(qa, qb, "more in, at least as much out");
        // Never more than the gross spot value of the input.
        assertLe(qb, Math.mulDiv(b, SiphonPools.grossSpot(), 1e18) + 1e12);
    }

    // ---- Oracle ----

    function test_oracleSafeAfterWindowAndNetsBothFees() public {
        SiphonOracle oracle = new SiphonOracle(address(this));
        (, bool safe) = oracle.price();
        assertFalse(safe, "window not covered yet");
        _keeper(oracle, 61);
        (uint256 px, bool safeAfter) = oracle.price();
        assertTrue(safeAfter);
        assertApproxEqRel(px, 0.05 ether * 9_603 / 10_000, 0.01e18);
        (uint256 liqPx, bool ready) = oracle.liquidationPrice();
        assertTrue(ready);
        assertApproxEqRel(liqPx, px, 0.001e18, "liquidation price nets the combined 3.97%");
        assertEq(oracle.hookFeeBps(), 397);
        assertApproxEqRel(oracle.minLiquidity(), 37.5 ether, 0.01e18);
        (uint256 d1, uint256 d2, uint256 thinner) = oracle.poolDepths();
        assertApproxEqRel(d1, 50 ether, 0.01e18);
        assertApproxEqRel(d2, 100 ether, 0.01e18);
        assertEq(thinner, d1);
    }

    function test_oracleDeviationAndStepLimit() public {
        SiphonOracle oracle = new SiphonOracle(address(this));
        _keeper(oracle, 61);
        // SIPHON halves against HKT in one move.
        pm.setPool(SiphonPools.SIPHON_POOL_ID, uint160(uint256(SQRT1) * 14_142 / 10_000), L1);
        (, bool safe) = oracle.price();
        assertFalse(safe, "spot far from TWAP");
        // The recorded TWAP can only step down 10% per observation.
        uint256 twapBefore = oracle.twapPrice();
        vm.warp(block.timestamp + 60);
        oracle.poke();
        uint256 twapAfter = oracle.twapPrice();
        assertGe(twapAfter, twapBefore * 85 / 100, "one observation cannot crash the TWAP");
        (, bool ready) = oracle.liquidationPrice();
        assertTrue(ready, "liquidations still read the TWAP");
    }

    function test_oracleHktLegMoveTripsBreaker() public {
        SiphonOracle oracle = new SiphonOracle(address(this));
        _keeper(oracle, 61);
        // HKT halves against ETH: the combined spot halves even though SIPHON/HKT never moved.
        pm.setPool(SiphonPools.HKT_POOL_ID, uint160(uint256(SQRT2) * 14_142 / 10_000), L2);
        assertApproxEqRel(SiphonPools.grossSpot(), 0.025 ether, 0.01e18);
        (, bool safe) = oracle.price();
        assertFalse(safe);
    }

    function test_oracleStaleness() public {
        SiphonOracle oracle = new SiphonOracle(address(this));
        _keeper(oracle, 61);
        vm.warp(block.timestamp + 11 minutes);
        (, bool safe) = oracle.price();
        assertFalse(safe);
        (, bool ready) = oracle.liquidationPrice();
        assertFalse(ready);
        oracle.poke();
        (, safe) = oracle.price();
        assertFalse(safe, "the gap restarted coverage");
        _keeper(oracle, 61);
        (, safe) = oracle.price();
        assertTrue(safe);
    }

    function test_oracleLiquidityFloor() public {
        SiphonOracle oracle = new SiphonOracle(address(this));
        _keeper(oracle, 61);
        // Three quarters of the first hop's depth leaves: lending stops.
        pm.setPool(SiphonPools.SIPHON_POOL_ID, SQRT1, L1 / 4);
        (, bool safe) = oracle.price();
        assertFalse(safe);
        // The second hop alone can also trip it.
        pm.setPool(SiphonPools.SIPHON_POOL_ID, SQRT1, L1);
        pm.setPool(SiphonPools.HKT_POOL_ID, SQRT2, L2 / 4);
        (, safe) = oracle.price();
        assertFalse(safe);
    }

    function test_oracleRefusesEmptyPools() public {
        pm.setPool(SiphonPools.SIPHON_POOL_ID, SQRT1, 0);
        vm.expectRevert();
        new SiphonOracle(address(this));
    }

    function test_oracleAdminBounds() public {
        SiphonOracle oracle = new SiphonOracle(address(this));
        vm.prank(ALICE);
        vm.expectRevert();
        oracle.setMaxDeviationBps(500);
        vm.expectRevert();
        oracle.setTwapWindow(5 minutes);
        vm.expectRevert();
        oracle.setMaxStaleness(30 minutes); // over a third of the 1h window
        oracle.setMaxDeviationBps(500);
        assertEq(oracle.maxDeviationBps(), 500);
        vm.expectRevert();
        oracle.setMinLiquidity(0);
    }

    // ---- Full stack against the mock pools ----

    struct Stack {
        InkVaultPool pool;
        SiphonCollateral vault;
        SiphonOracle oracle;
        SiphonLiquidator liquidator;
    }

    function _stack() internal returns (Stack memory s) {
        s.oracle = new SiphonOracle(address(this));
        s.liquidator = new SiphonLiquidator(address(this), address(this));
        s.pool = InkVaultPool(
            payable(new ERC1967Proxy(
                    address(new InkVaultPool(A.WETH)),
                    abi.encodeCall(InkVaultPool.initialize, (address(this), address(0)))
                ))
        );
        s.vault = SiphonCollateral(
            payable(new ERC1967Proxy(
                    address(new SiphonCollateral(A.WETH)),
                    abi.encodeCall(
                        InkVaultCollateral.initialize,
                        (address(this), address(s.pool), address(s.oracle), address(s.liquidator))
                    )
                ))
        );
        s.pool.setVault(address(s.vault));
        s.liquidator.setVault(address(s.vault));
        s.vault.setLtvParams(2_500, 4_000);
        s.vault.setLiquidationReward(800);
        s.vault.setMinSaleBps(6_000);
        s.vault.setGlobalDebtCap(0.35 ether);
        s.vault.setWalletDebtCap(0.1 ether);
        s.vault.setCollateralCapPerWallet(50e18);
        s.vault.setWhitelistEnabled(false);
        s.pool.setDepositCap(1 ether);
        vm.deal(LENDER, 1 ether);
        vm.prank(LENDER);
        s.pool.deposit{value: 1 ether}();
        _keeper(s.oracle, 61);
    }

    function _borrow(Stack memory s, uint256 collateral, uint256 amount) internal {
        MockWIRED(SiphonPools.SIPHON).mint(ALICE, collateral);
        vm.startPrank(ALICE);
        MockWIRED(SiphonPools.SIPHON).approve(address(s.vault), collateral);
        s.vault.depositCollateral(collateral);
        s.vault.borrow(amount);
        vm.stopPrank();
    }

    function test_stackFullCycle() public {
        Stack memory s = _stack();
        _borrow(s, 8e18, 0.09 ether);
        assertEq(ALICE.balance, 0.09 ether);
        vm.deal(ALICE, 1 ether);
        vm.startPrank(ALICE);
        s.pool.repayFor{value: 1 ether}(ALICE);
        s.vault.withdrawCollateral(8e18, ALICE);
        vm.stopPrank();
        assertEq(MockWIRED(SiphonPools.SIPHON).balanceOf(ALICE), 8e18);
    }

    function test_stackLiquidationTwoHop() public {
        Stack memory s = _stack();
        _borrow(s, 8e18, 0.09 ether);
        // SIPHON crashes 50% against HKT; the keeper records it over the window.
        pm.setPool(SiphonPools.SIPHON_POOL_ID, uint160(uint256(SQRT1) * 14_142 / 10_000), L1);
        uint256 minutes_;
        while (!s.vault.isLiquidatable(ALICE) && minutes_ < 240) {
            _keeper(s.oracle, 1);
            minutes_++;
        }
        assertTrue(s.vault.isLiquidatable(ALICE));
        uint256 quote = s.liquidator.quoteSell(8e18);
        uint256 callerBefore = address(this).balance;
        s.vault.liquidate(ALICE, quote * 95 / 100);
        assertEq(s.pool.debtOf(ALICE), 0);
        assertEq(s.vault.collateralOf(ALICE), 0);
        assertGt(address(this).balance, callerBefore, "caller reward paid");
        // No HKT or SIPHON is left in the liquidator.
        assertEq(MockWIRED(SiphonPools.HKT).balanceOf(address(s.liquidator)), 0);
        assertEq(MockWIRED(SiphonPools.SIPHON).balanceOf(address(s.liquidator)), 0);
    }

    function test_stackCapsAndPause() public {
        Stack memory s = _stack();
        MockWIRED(SiphonPools.SIPHON).mint(ALICE, 100e18);
        vm.startPrank(ALICE);
        MockWIRED(SiphonPools.SIPHON).approve(address(s.vault), 100e18);
        vm.expectRevert(SiphonCollateral.CollateralCapExceeded.selector);
        s.vault.depositCollateral(51e18);
        s.vault.depositCollateral(50e18);
        vm.expectRevert(InkVaultCollateral.ExceedsWalletCap.selector);
        s.vault.borrow(0.11 ether);
        vm.stopPrank();
        s.vault.setBorrowPaused(true);
        vm.prank(ALICE);
        vm.expectRevert(InkVaultCollateral.BorrowPaused.selector);
        s.vault.borrow(0.05 ether);
        // Cap can be lowered but not raised past the hard ceiling, and only by the owner.
        vm.expectRevert(SiphonCollateral.CollateralCapTooHigh.selector);
        s.vault.setCollateralCapPerWallet(91e18);
        vm.prank(ALICE);
        vm.expectRevert();
        s.vault.setCollateralCapPerWallet(10e18);
    }

    function test_liquidatorAccessAndSlippage() public {
        Stack memory s = _stack();
        MockWIRED(SiphonPools.SIPHON).mint(address(s.liquidator), 1e18);
        vm.expectRevert(SiphonLiquidator.NotVault.selector);
        s.liquidator.sellCollateral(1e18, 0, address(this));
        vm.startPrank(address(s.vault));
        vm.expectRevert(SiphonLiquidator.ZeroAmount.selector);
        s.liquidator.sellCollateral(0, 0, address(this));
        vm.expectRevert(SiphonLiquidator.ZeroAddress.selector);
        s.liquidator.sellCollateral(1e18, 0, address(0));
        vm.expectRevert(abi.encodeWithSelector(SiphonLiquidator.InsufficientSiphon.selector, 1e18, 2e18));
        s.liquidator.sellCollateral(2e18, 0, address(this));
        uint256 quote = s.liquidator.quoteSell(1e18);
        vm.expectRevert();
        s.liquidator.sellCollateral(1e18, quote * 2, address(this));
        uint256 out = s.liquidator.sellCollateral(1e18, quote * 99 / 100, address(this));
        vm.stopPrank();
        assertApproxEqRel(out, quote, 0.01e18);
        assertEq(MockWETH(payable(A.WETH)).balanceOf(address(this)), out);
        // Sweep and setVault are owner-only.
        vm.prank(ALICE);
        vm.expectRevert();
        s.liquidator.sweep(SiphonPools.SIPHON, ALICE, 1);
        vm.prank(ALICE);
        vm.expectRevert();
        s.liquidator.setVault(ALICE);
    }

    receive() external payable {}
}
