// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {DeployQuotron} from "../../script/DeployQuotron.s.sol";
import {IUnlockCallback, SwapParams, V4Lib} from "../../src/interfaces/external/IUniswapV4.sol";
import {IQuotronToken, QuotronPool} from "../../src/libraries/QuotronPool.sol";

interface IQuotronAdmin {
    function setPaused(bool paused) external;
    function owner() external view returns (address);
    function darkBalanceOf(address account) external view returns (uint256);
}

/// @dev Test-only trader that moves the real QUOTRON pool either way with exact input.
contract QuotronTrader is IUnlockCallback {
    IQuotronToken constant Q = IQuotronToken(QuotronPool.QUOTRON);

    constructor() {
        Q.setSelfExempt(true);
    }

    receive() external payable {}

    function sell(uint256 amount) external returns (uint256 ethOut) {
        return abi.decode(QuotronPool.PM.unlock(abi.encode(false, amount)), (uint256));
    }

    function buy(uint256 ethIn) external returns (uint256 out) {
        return abi.decode(QuotronPool.PM.unlock(abi.encode(true, ethIn)), (uint256));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == address(QuotronPool.PM), "PM");
        (bool buying, uint256 amount) = abi.decode(data, (bool, uint256));
        uint160 limit = buying ? V4Lib.MIN_SQRT_PRICE + 1 : V4Lib.MAX_SQRT_PRICE - 1;
        int256 delta = QuotronPool.PM.swap(QuotronPool.key(), SwapParams(buying, -int256(amount), limit), "");
        if (buying) {
            QuotronPool.PM.sync(address(0));
            QuotronPool.PM.settle{value: uint256(uint128(-V4Lib.amount0(delta)))}();
            uint256 got = uint256(uint128(V4Lib.amount1(delta)));
            QuotronPool.PM.take(QuotronPool.QUOTRON, address(this), got);
            return abi.encode(got);
        }
        QuotronPool.PM.sync(QuotronPool.QUOTRON);
        Q.transfer(address(QuotronPool.PM), uint256(uint128(-V4Lib.amount1(delta))));
        QuotronPool.PM.settle();
        uint256 ethOut = uint256(uint128(V4Lib.amount0(delta)));
        QuotronPool.PM.take(address(0), address(this), ethOut);
        return abi.encode(ethOut);
    }
}

abstract contract QuotronBase is Test {
    uint256 constant FORK_BLOCK = 64567692;
    address constant SAFE = address(0x5AFE);
    address constant LENDER = address(0x1E4D);
    IQuotronToken constant Q = IQuotronToken(QuotronPool.QUOTRON);

    DeployQuotron.Deployed d;
    QuotronTrader trader;
    address bank = address(0xBA4C); // holds dealt QUOTRON without NFTs

    function _fork() internal {
        vm.createSelectFork(vm.envOr("INK_RPC_URL", string("https://rpc-gel.inkonchain.com")), FORK_BLOCK);
        trader = new QuotronTrader();
        vm.prank(bank);
        Q.setSelfExempt(true);
        deal(address(Q), bank, 1_000e18);
        DeployQuotron script = new DeployQuotron();
        d = script.deployAll(address(script), SAFE);
    }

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
        _keeper(31);
    }

    function _keeper(uint256 minutes_) internal {
        for (uint256 i; i < minutes_; i++) {
            vm.warp(block.timestamp + 60);
            d.oracle.poke();
        }
    }

    function _give(address to, uint256 amount) internal {
        vm.prank(bank);
        Q.transfer(to, amount);
    }

    function _borrow(address who, uint256 collateral, uint256 amount) internal {
        _give(who, collateral);
        vm.startPrank(who);
        Q.approve(address(d.vault), collateral);
        d.vault.depositCollateral(collateral);
        d.vault.borrow(amount);
        vm.stopPrank();
    }

    function _dump(uint256 amount) internal returns (uint256) {
        _give(address(trader), amount);
        return trader.sell(amount);
    }

    function _pump(uint256 ethIn) internal returns (uint256) {
        vm.deal(address(trader), address(trader).balance + ethIn);
        return trader.buy(ethIn);
    }
}
