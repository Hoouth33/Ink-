// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {InkVaultCollateral} from "../InkVaultCollateral.sol";
import {InkVaultOracle} from "../InkVaultOracle.sol";
import {IQuotronToken, QuotronPool} from "../libraries/QuotronPool.sol";

/// @notice Collateral vault for QUOTRON. Everything is inherited; only the way to hold it without NFTs differs.
/// @dev The inherited `WIRED` immutable holds the QUOTRON address here.
contract QuotronCollateral is InkVaultCollateral {
    constructor(address weth) InkVaultCollateral(QuotronPool.QUOTRON, weth) {}

    function _optOutOfNfts() internal override {
        IQuotronToken(QuotronPool.QUOTRON).setSelfExempt(true);
    }
}

/// @notice Price of QUOTRON from its canonical pool, with the same TWAP and protections as WIRED.
/// @dev Not safe to lend on while QUOTRON is paused: nothing could be sold.
contract QuotronOracle is InkVaultOracle {
    /// @dev The team can withdraw this liquidity, and an attack on the launch cap starts to pay once about 30% is gone
    /// (QuotronAttacks.t.sol). So lending stops when a tenth of it leaves, not half as for WIRED.
    constructor(address initialOwner) InkVaultOracle(initialOwner) {
        minLiquidity = _liquidity() * 9 / 10;
    }

    function collateralToken() external pure override returns (address) {
        return QuotronPool.QUOTRON;
    }

    function _grossSpot() internal view override returns (uint256) {
        return QuotronPool.grossSpot();
    }

    function _hookFeeBps() internal pure override returns (uint256) {
        return QuotronPool.HOOK_FEE_BPS;
    }

    function _liquidity() internal view override returns (uint256) {
        return QuotronPool.fullRangeLiquidity();
    }

    function _tradable() internal view override returns (bool) {
        return IQuotronToken(QuotronPool.QUOTRON).transfersOpen();
    }
}
