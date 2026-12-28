// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {InkVaultCollateral} from "../InkVaultCollateral.sol";
import {InkVaultOracle} from "../InkVaultOracle.sol";
import {SiphonPools} from "../libraries/SiphonPools.sol";

/// @notice Collateral vault for SIPHON. Everything is inherited; only the token and one cap differ.
/// @dev The inherited `WIRED` immutable holds the SIPHON address here. SIPHON is a plain ERC20 coin:
/// holding it mints nothing, and there is no skip-NFT switch to call. The creature NFT is a separate
/// contract reached by converting whole coins (converting back burns 5%), and it is never collateral.
///
/// The SIPHON pool's hook refuses swaps above 1% of supply (95.17 SIPHON at the 2026-12-28
/// verification; selling 95.17 worked and 95.20 reverted). A liquidation sells a position's whole
/// collateral in one swap, so a position above that limit could never be liquidated. The per-wallet
/// collateral cap below keeps every position sellable, with margin for the supply burning down as
/// creatures convert back. It starts at zero (no deposits) until the owner sets it.
contract SiphonCollateral is InkVaultCollateral {
    /// @notice Hard ceiling for the cap: below the hook's max swap today, with room for supply burn.
    /// The owner must lower the cap if the supply (and so the max swap) falls toward it.
    uint256 public constant MAX_COLLATERAL_CAP = 90e18;

    /// @notice Most SIPHON one wallet may post. Zero until the owner sets it: deposits fail closed.
    uint256 public collateralCapPerWallet;

    event CollateralCapSet(uint256 cap);

    error CollateralCapExceeded();
    error CollateralCapTooHigh();

    constructor(address weth) InkVaultCollateral(SiphonPools.SIPHON, weth) {}

    function _optOutOfNfts() internal override {}

    function depositCollateral(uint256 amount) public override {
        if (_collateral[msg.sender] + amount > collateralCapPerWallet) revert CollateralCapExceeded();
        super.depositCollateral(amount);
    }

    function setCollateralCapPerWallet(uint256 cap) external onlyOwner {
        if (cap > MAX_COLLATERAL_CAP) revert CollateralCapTooHigh();
        collateralCapPerWallet = cap;
        emit CollateralCapSet(cap);
    }
}

/// @notice Price of SIPHON through both pools (SIPHON -> HKT -> ETH), with the same own-TWAP and
/// protections as WIRED, tightened for a thin, days-old, two-hop market.
/// @dev The TWAP is over the combined gross spot, so a move in either pool moves it. Neither pool has a
/// built-in TWAP. Prices are net of both hook fees (3.97% combined). Lending also stops when the thinner
/// hop's ETH depth falls below three quarters of what it was at deployment, not half as for WIRED.
contract SiphonOracle is InkVaultOracle {
    constructor(address initialOwner) InkVaultOracle(initialOwner) {
        // A longer window and a tighter breaker than WIRED: two thin pools must both be pushed, and held,
        // to move this price, and real moves in either are large (HKT moved double digits within a day
        // of the 2026-12-28 verification). The owner can retune within the base contract's hard bounds.
        twapWindow = 1 hours;
        maxDeviationBps = 1000;
        maxStaleness = 10 minutes;
        minLiquidity = _liquidity() * 3 / 4;
    }

    function collateralToken() external pure override returns (address) {
        return SiphonPools.SIPHON;
    }

    function _grossSpot() internal view override returns (uint256) {
        return SiphonPools.grossSpot();
    }

    /// @dev Both hook fees together. They are frozen at launch and were verified by router quotes on
    /// 2026-12-28; the hook exposes no fee view we could verify, so this is a constant, not a live read.
    function _hookFeeBps() internal pure override returns (uint256) {
        return SiphonPools.COMBINED_FEE_BPS;
    }

    /// @dev The liquidation price must net both fees a real sale pays, not the 3% WIRED cap.
    function _maxLiquidationFeeBps() internal pure override returns (uint256) {
        return SiphonPools.COMBINED_FEE_BPS;
    }

    /// @dev ETH depth of the thinner hop; see SiphonPools.ethDepth.
    function _liquidity() internal view override returns (uint256) {
        return SiphonPools.ethDepth();
    }

    // ---- Views for the keeper and for launch checks ----

    /// @notice HKT wei per 1e18 SIPHON at spot, before fees.
    function hktPerSiphon() external view returns (uint256) {
        return SiphonPools.hktPerSiphon();
    }

    /// @notice ETH wei per 1e18 HKT at spot, before fees.
    function ethPerHkt() external view returns (uint256) {
        return SiphonPools.ethPerHkt();
    }

    /// @notice ETH depth of each hop and the thinner of the two (the `minLiquidity` yardstick).
    function poolDepths() external view returns (uint256 siphonHop, uint256 hktHop, uint256 thinner) {
        siphonHop = SiphonPools.siphonPoolEthDepth();
        hktHop = SiphonPools.hktPoolEthDepth();
        thinner = siphonHop < hktHop ? siphonHop : hktHop;
    }
}
