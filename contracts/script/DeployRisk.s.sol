// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {InkwellOracle} from "../src/InkwellOracle.sol";
import {InkwellLiquidator} from "../src/InkwellLiquidator.sol";
import {InkAddresses as A} from "../src/libraries/InkAddresses.sol";

/// @notice Deploys InkwellOracle and InkwellLiquidator.
/// @dev No private key in here: pick the signer on the command line (--account, --ledger, --trezor).
/// Env:
///   INKWELL_VAULT  (required) vault address the liquidator accepts calls from. The vault is a UUPS proxy, so
///                  deploy its proxy first, then this script, then set the oracle and liquidator on the vault.
///   INKWELL_OWNER  (optional) owner of both contracts, e.g. the partners' Safe. Defaults to the broadcaster;
///                  Ownable2Step means a later transfer must be accepted by the Safe.
/// Usage:
///   INKWELL_VAULT=0x... INKWELL_OWNER=0x... forge script script/DeployRisk.s.sol --rpc-url ink --account deployer --broadcast
contract DeployRisk is Script {
    function run() external returns (InkwellOracle oracle, InkwellLiquidator liquidator) {
        require(block.chainid == A.CHAIN_ID || vm.envOr("ALLOW_ANY_CHAIN", false), "not Ink mainnet");
        address vault = vm.envAddress("INKWELL_VAULT");
        require(vault != address(0), "INKWELL_VAULT");

        vm.startBroadcast();
        (, address sender,) = vm.readCallers();
        address owner = vm.envOr("INKWELL_OWNER", sender);
        oracle = new InkwellOracle(owner);
        liquidator = new InkwellLiquidator(vault, owner);
        vm.stopBroadcast();

        console2.log("InkwellOracle    ", address(oracle));
        console2.log("InkwellLiquidator", address(liquidator));
        console2.log("owner            ", owner);
        console2.log("vault            ", vault);
        (uint256 p, bool safe) = oracle.price();
        console2.log("oracle price (wei per WIRED, net of fee)", p);
        console2.log("oracle safe (false until the window is covered)", safe);
        console2.log("liquidator quote for 1 WIRED", liquidator.quoteSell(1e18));
    }
}
