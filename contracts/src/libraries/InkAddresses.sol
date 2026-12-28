// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice Ink mainnet (chain id 57073) addresses used by InkVault.
/// @dev Verified on-chain on 2026-12-19 at block 64222598. See docs/CHIMERA_NOTES.md.
library InkAddresses {
    uint256 internal constant CHAIN_ID = 57073;

    // Core infrastructure
    address internal constant WETH = 0x4200000000000000000000000000000000000006;
    /// Uniswap v4 PoolManager used by the WIRED pool.
    address internal constant POOL_MANAGER = 0x360E68faCcca8cA495c1B759Fd9EEe466db9FB32;

    /// Inkpawn's own token, symbol PAWN. Staked for a share of protocol fee revenue and an interest discount rebate.
    address internal constant PAWN = 0xf5a34B640d5Ec57B96bf947Fd638899A1256e798;

    // WIRED (Chimera 404). Both token and collection are upgradeable proxies.
    /// ERC20 side of WIRED. 1 token (1e18) == 1 NFT. This is the collateral asset.
    address internal constant WIRED = 0xC7d264d906B488ef6660005af5450c979F58006c;
    /// ERC721 side of WIRED. Not used as collateral in the MVP.
    address internal constant WIRED_COLLECTION = 0x7c701C0148E0e965065AA05E008AC9341E6eFC6c;

    // WIRED/WETH Uniswap v4 pool key. currency0 < currency1 by address.
    bytes32 internal constant WIRED_POOL_ID = 0x63a8a790907aa6e9e956c843a671f4221fe9c39ad383bd5690909ddfe0094bce;
    address internal constant WIRED_POOL_CURRENCY0 = WETH;
    address internal constant WIRED_POOL_CURRENCY1 = WIRED;
    uint24 internal constant WIRED_POOL_FEE = 0;
    int24 internal constant WIRED_POOL_TICK_SPACING = 60;
    /// ChimeraHook404: exact-input swaps only, charges WIRED_POOL_HOOK_FEE_BPS on the WETH side.
    address internal constant WIRED_POOL_HOOKS = 0x2EebD90Bf253A27961624762f73EEE1409C52DCC;
    uint256 internal constant WIRED_POOL_HOOK_FEE_BPS = 300;
}
