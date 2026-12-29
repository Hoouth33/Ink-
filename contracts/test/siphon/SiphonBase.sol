// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {DeploySiphon} from "../../script/DeploySiphon.s.sol";
import {IUnlockCallback, PoolKey, SwapParams, V4Lib} from "../../src/interfaces/external/IUniswapV4.sol";
import {ISiphonToken, SiphonPools} from "../../src/libraries/SiphonPools.sol";

/// @dev Test-only trader that moves either real pool either way with exact input.
/// The HKT pool's hook allows one swap per block (anti-MEV), so tests roll the block between swaps.
contract SiphonTrader is IUnlockCallback {
    receive() external payable {}

    /// @notice Sell SIPHON for HKT (hop 1 only).
    function sellSiphon(uint256 amount) external returns (uint256 hktOut) {
        return abi.decode(SiphonPools.PM.unlock(abi.encode(uint8(0), amount)), (uint256));
    }

    /// @notice Buy SIPHON with HKT.
    function buySiphon(uint256 hktIn) external returns (uint256 out) {
        return abi.decode(SiphonPools.PM.unlock(abi.encode(uint8(1), hktIn)), (uint256));
    }

    /// @notice Sell HKT for ETH (hop 2 only).
    function sellHkt(uint256 amount) external returns (uint256 ethOut) {
        return abi.decode(SiphonPools.PM.unlock(abi.encode(uint8(2), amount)), (uint256));
    }

    /// @notice Buy HKT with ETH.
    function buyHkt(uint256 ethIn) external returns (uint256 out) {
        return abi.decode(SiphonPools.PM.unlock(abi.encode(uint8(3), ethIn)), (uint256));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == address(SiphonPools.PM), "PM");
        (uint8 mode, uint256 amount) = abi.decode(data, (uint8, uint256));
        PoolKey memory key = mode < 2 ? SiphonPools.siphonKey() : SiphonPools.hktKey();
        // Modes 0 and 2 sell currency1 (oneForZero); modes 1 and 3 buy it with currency0 (zeroForOne).
        bool zeroForOne = mode % 2 == 1;
        uint160 limit = zeroForOne ? V4Lib.MIN_SQRT_PRICE + 1 : V4Lib.MAX_SQRT_PRICE - 1;
        int256 delta = SiphonPools.PM.swap(key, SwapParams(zeroForOne, -int256(amount), limit), "");
        int128 d0 = V4Lib.amount0(delta);
        int128 d1 = V4Lib.amount1(delta);
        if (zeroForOne) {
            require(d0 < 0 && d1 > 0, "delta");
            uint256 owed = uint256(uint128(-d0));
            if (key.currency0 == address(0)) {
                SiphonPools.PM.sync(address(0));
                SiphonPools.PM.settle{value: owed}();
            } else {
                SiphonPools.PM.sync(key.currency0);
                ISiphonToken(key.currency0).transfer(address(SiphonPools.PM), owed);
                SiphonPools.PM.settle();
            }
            uint256 got = uint256(uint128(d1));
            SiphonPools.PM.take(key.currency1, address(this), got);
            return abi.encode(got);
        }
        require(d1 < 0 && d0 > 0, "delta");
        SiphonPools.PM.sync(key.currency1);
        ISiphonToken(key.currency1).transfer(address(SiphonPools.PM), uint256(uint128(-d1)));
        SiphonPools.PM.settle();
        uint256 out = uint256(uint128(d0));
        SiphonPools.PM.take(key.currency0, address(this), out);
        return abi.encode(out);
    }
}

abstract contract SiphonBase is Test {
    /// @dev Block at which the pool facts and router quotes in docs/SIPHON.md were verified.
    uint256 constant FORK_BLOCK = 64952255;
    address constant SAFE = address(0x5AFE);
    address constant LENDER = address(0x1E4D);
    ISiphonToken constant S = ISiphonToken(SiphonPools.SIPHON);
    ISiphonToken constant H = ISiphonToken(SiphonPools.HKT);

    DeploySiphon.Deployed d;
    SiphonTrader trader;

    function _fork() internal {
        vm.createSelectFork(vm.envOr("INK_RPC_URL", string("https://rpc-gel.inkonchain.com")), FORK_BLOCK);
        trader = new SiphonTrader();
        DeploySiphon script = new DeploySiphon();
        d = script.deployAll(address(script), SAFE);
    }

    /// @dev Accept ownership as the Safe, open the market, fund it, and record a full TWAP window.
    function _open(uint256 deposits) internal {
        vm.startPrank(SAFE);
        d.pool.acceptOwnership();
        d.vault.acceptOwnership();
        d.oracle.acceptOwnership();
        d.liquidator.acceptOwnership();
        d.pool.setDepositCap(deposits);
        d.vault.setCollateralPaused(false);
        d.vault.setBorrowPaused(false);
        vm.stopPrank();
        vm.deal(LENDER, deposits);
        vm.prank(LENDER);
        d.pool.deposit{value: deposits}();
        _keeper(61);
    }

    function _keeper(uint256 minutes_) internal {
        for (uint256 i; i < minutes_; i++) {
            vm.warp(block.timestamp + 60);
            vm.roll(block.number + 60);
            d.oracle.poke();
        }
    }

    function _give(address to, uint256 amount) internal {
        deal(SiphonPools.SIPHON, to, S.balanceOf(to) + amount);
    }

    function _giveHkt(address to, uint256 amount) internal {
        deal(SiphonPools.HKT, to, H.balanceOf(to) + amount);
    }

    function _borrow(address who, uint256 collateral, uint256 amount) internal {
        _give(who, collateral);
        vm.startPrank(who);
        S.approve(address(d.vault), collateral);
        d.vault.depositCollateral(collateral);
        d.vault.borrow(amount);
        vm.stopPrank();
    }

    /// @dev Sell SIPHON in chunks under the hook's max swap (1% of supply, about 95 SIPHON).
    function _dumpSiphon(uint256 total) internal {
        _give(address(trader), total);
        while (total > 0) {
            uint256 chunk = total > 75e18 ? 75e18 : total;
            trader.sellSiphon(chunk);
            total -= chunk;
            _nextBlock();
        }
    }

    /// @dev Buy SIPHON in chunks under the same max swap.
    function _pumpSiphon(uint256 hktTotal) internal {
        _giveHkt(address(trader), hktTotal);
        while (hktTotal > 0) {
            uint256 chunk = hktTotal > 500_000e18 ? 500_000e18 : hktTotal;
            trader.buySiphon(chunk);
            hktTotal -= chunk;
            _nextBlock();
        }
    }

    /// @dev One block per swap, for the HKT pool's anti-MEV module.
    function _nextBlock() internal {
        vm.roll(block.number + 1);
        vm.warp(block.timestamp + 1);
    }
}
