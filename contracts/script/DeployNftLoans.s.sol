// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";

import {ISafe} from "./DeployAll.s.sol";
import {InkAddresses as A} from "../src/libraries/InkAddresses.sol";
import {InkVaultPool} from "../src/InkVaultPool.sol";
import {InkVaultLiquidator} from "../src/InkVaultLiquidator.sol";
import {SiphonLiquidator} from "../src/siphon/SiphonLiquidator.sol";
import {InkNftVault} from "../src/nft/InkNftVault.sol";
import {NftCollections as N} from "../src/nft/NftCollections.sol";

/// @notice Deploys the three literal-NFT lending markets: one separate InkVaultPool and one
/// InkNftVault per collection (WIRED, QUOTRON, SIPHON), plus a dedicated liquidator instance
/// for the WIRED and SIPHON vaults. The live fungible-market liquidators are `onlyVault` for
/// their own vaults and are never reused. QUOTRON liquidates by Dutch auction in the vault,
/// so it has no liquidator. Oracles are the existing fungible-market oracles, read only.
///   SAFE=0x... forge script script/DeployNftLoans.s.sol --rpc-url ink --account <keystore> --broadcast
/// @dev This script is a proposal for owner/Safe review. Everything it deploys is born closed:
/// pools with depositCap 0, vaults paused, ownership pending to the Safe (two-step), and the
/// Safe set as pause guardian. Opening a market is a Safe decision; see docs/NFT_LOANS.md.
contract DeployNftLoans is Script {
    struct Market {
        InkVaultPool pool;
        InkNftVault vault;
        address liquidator; // zero for QUOTRON
    }

    struct Deployed {
        Market wired;
        Market quotron;
        Market siphon;
    }

    // Launch parameters. Deliberately tighter than the fungible WIRED market (35%/50% LTV):
    // an NFT position liquidates as a whole, conversion destroys any rarity premium, and the
    // QUOTRON exit is a thin NFT auction rather than a pool sale. See docs/NFT_LOANS.md.
    uint256 public constant LAUNCH_MAX_LTV_BPS = 2_500;
    uint256 public constant LAUNCH_LIQUIDATION_LTV_BPS = 4_000;

    // WIRED: redeem guarantees exactly 1 WIRED per NFT, so the reference value is the full
    // oracle price and the sale floor can stay at the fungible market's 70%.
    uint256 public constant WIRED_DEBT_CAP = 2 ether;
    uint256 public constant WIRED_WALLET_CAP = 1 ether;
    uint256 public constant WIRED_MAX_NFTS = 3;
    uint256 public constant WIRED_REWARD_BPS = 500;
    uint256 public constant WIRED_MIN_SALE_BPS = 7_000;
    uint256 public constant WIRED_REFERENCE_BPS = 10_000;

    // QUOTRON: no redeem exists, so the reference value carries a 30% haircut against the
    // fungible price and the caps are the smallest of the three. A recent hardwired sale
    // cleared below the fungible value, and the auction market is thin.
    uint256 public constant QUOTRON_DEBT_CAP = 1 ether;
    uint256 public constant QUOTRON_WALLET_CAP = 0.5 ether;
    uint256 public constant QUOTRON_MAX_NFTS = 3;
    uint256 public constant QUOTRON_REWARD_BPS = 500;
    uint256 public constant QUOTRON_REFERENCE_BPS = 7_000;

    // SIPHON: surface pays 0.95 SIPHON per creature, so the reference value is 95% of the
    // oracle price. Caps mirror the fungible SIPHON market; the reward is higher and the
    // sale floor lower because a sale crosses two pools and pays two hook fees.
    uint256 public constant SIPHON_DEBT_CAP = 0.35 ether;
    uint256 public constant SIPHON_WALLET_CAP = 0.1 ether;
    uint256 public constant SIPHON_MAX_NFTS = 50;
    uint256 public constant SIPHON_REWARD_BPS = 800;
    uint256 public constant SIPHON_MIN_SALE_BPS = 6_000;
    uint256 public constant SIPHON_REFERENCE_BPS = 9_500;

    function run() external returns (Deployed memory d) {
        require(block.chainid == A.CHAIN_ID, "DeployNftLoans: not Ink mainnet");
        address safe = vm.envAddress("SAFE");
        uint256 threshold = ISafe(safe).getThreshold();
        require(threshold >= 2 && ISafe(safe).getOwners().length >= threshold, "DeployNftLoans: SAFE is not a multisig");

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        d = deployAll(deployer, safe);
        vm.stopBroadcast();

        _log("WIRED NFT", d.wired);
        _log("QUOTRON NFT", d.quotron);
        _log("SIPHON NFT", d.siphon);
        console2.log("Pending owner (Safe)   ", safe);
        console2.log("Next: read docs/NFT_LOANS.md and open each market from the Safe.");
    }

    function _log(string memory name, Market memory m) internal pure {
        console2.log(name, "pool proxy     ", address(m.pool));
        console2.log(name, "vault proxy    ", address(m.vault));
        console2.log(name, "liquidator     ", m.liquidator);
    }

    /// @dev Everything stays closed until the Safe accepts ownership and opens it.
    function deployAll(address admin, address safe) public returns (Deployed memory d) {
        // Dedicated liquidator instances for these vaults. Each needs a vault at construction;
        // point it at the admin until its vault exists, then repoint it.
        InkVaultLiquidator wiredLiquidator = new InkVaultLiquidator(admin, admin);
        SiphonLiquidator siphonLiquidator = new SiphonLiquidator(admin, admin);

        d.wired = _deployMarket(
            admin,
            safe,
            InkNftVault.Kind.Wired,
            N.WIRED_COLLECTION,
            N.WIRED_TOKEN,
            N.WIRED_REWARDS,
            N.WIRED_ORACLE,
            address(wiredLiquidator),
            InkNftVault.Params(
                LAUNCH_MAX_LTV_BPS,
                LAUNCH_LIQUIDATION_LTV_BPS,
                WIRED_REWARD_BPS,
                WIRED_MIN_SALE_BPS,
                WIRED_DEBT_CAP,
                WIRED_WALLET_CAP,
                WIRED_MAX_NFTS,
                WIRED_REFERENCE_BPS
            )
        );
        wiredLiquidator.setVault(address(d.wired.vault));
        wiredLiquidator.transferOwnership(safe);

        d.quotron = _deployMarket(
            admin,
            safe,
            InkNftVault.Kind.Quotron,
            N.QUOTRON_COLLECTION,
            N.QUOTRON_TOKEN,
            address(0),
            N.QUOTRON_ORACLE,
            address(0),
            InkNftVault.Params(
                LAUNCH_MAX_LTV_BPS,
                LAUNCH_LIQUIDATION_LTV_BPS,
                QUOTRON_REWARD_BPS,
                0, // no sale floor: the auction is the price discovery
                QUOTRON_DEBT_CAP,
                QUOTRON_WALLET_CAP,
                QUOTRON_MAX_NFTS,
                QUOTRON_REFERENCE_BPS
            )
        );

        d.siphon = _deployMarket(
            admin,
            safe,
            InkNftVault.Kind.Siphon,
            N.SIPHON_COLLECTION,
            N.SIPHON_TOKEN,
            address(0),
            N.SIPHON_ORACLE,
            address(siphonLiquidator),
            InkNftVault.Params(
                LAUNCH_MAX_LTV_BPS,
                LAUNCH_LIQUIDATION_LTV_BPS,
                SIPHON_REWARD_BPS,
                SIPHON_MIN_SALE_BPS,
                SIPHON_DEBT_CAP,
                SIPHON_WALLET_CAP,
                SIPHON_MAX_NFTS,
                SIPHON_REFERENCE_BPS
            )
        );
        siphonLiquidator.setVault(address(d.siphon.vault));
        siphonLiquidator.transferOwnership(safe);
    }

    function _deployMarket(
        address admin,
        address safe,
        InkNftVault.Kind kind,
        address collection,
        address token,
        address rewards,
        address oracle,
        address liquidator,
        InkNftVault.Params memory params
    ) internal returns (Market memory m) {
        m.pool = InkVaultPool(
            payable(new ERC1967Proxy(
                    address(new InkVaultPool(A.WETH)), abi.encodeCall(InkVaultPool.initialize, (admin, address(0)))
                ))
        );
        m.vault = InkNftVault(
            payable(new ERC1967Proxy(
                    address(new InkNftVault(kind, collection, token, A.WETH, rewards)),
                    abi.encodeCall(InkNftVault.initialize, (admin, address(m.pool), oracle, liquidator, safe, params))
                ))
        );
        m.liquidator = liquidator;

        m.pool.setVault(address(m.vault));
        m.pool.setDepositCap(0);
        // The vault is born paused; assert it rather than trusting the initializer, so a
        // future change there cannot silently deploy an open market.
        require(m.vault.depositPaused() && m.vault.borrowPaused(), "DeployNftLoans: vault not born paused");
        require(m.vault.guardian() == safe, "DeployNftLoans: guardian is not the Safe");

        m.pool.transferOwnership(safe);
        m.vault.transferOwnership(safe);
    }
}
