// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";

import {InkAddresses as A} from "../src/libraries/InkAddresses.sol";
import {InkwellPool} from "../src/InkwellPool.sol";
import {InkwellVault} from "../src/InkwellVault.sol";

/// @notice Deploys InkwellPool and InkwellVault behind ERC1967 (UUPS) proxies on Ink mainnet,
/// wires them, optionally whitelists borrowers, and starts the ownership transfer to the Safe.
///
/// Env vars:
///   ORACLE      deployed InkwellOracle
///   LIQUIDATOR  deployed InkwellLiquidator
///   SAFE        partners' Safe; must call acceptOwnership() on both proxies afterwards
///   WHITELIST   optional, comma-separated borrower addresses to whitelist at deploy time
///
/// No private keys here. Run with a hardware wallet or a keystore account, e.g.:
///   forge script script/Deploy.s.sol --rpc-url ink --ledger --sender <addr> --broadcast
///   forge script script/Deploy.s.sol --rpc-url ink --account <name> --sender <addr> --broadcast
contract Deploy is Script {
    function run() external returns (InkwellPool pool, InkwellVault vault) {
        require(block.chainid == A.CHAIN_ID, "Deploy: not Ink mainnet");

        address oracle = vm.envAddress("ORACLE");
        address liquidator = vm.envAddress("LIQUIDATOR");
        address safe = vm.envAddress("SAFE");
        address[] memory whitelist = vm.envOr("WHITELIST", ",", new address[](0));
        require(oracle.code.length > 0, "Deploy: ORACLE has no code");
        require(liquidator.code.length > 0, "Deploy: LIQUIDATOR has no code");
        require(safe.code.length > 0, "Deploy: SAFE has no code");

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();

        InkwellPool poolImpl = new InkwellPool(A.WETH);
        pool = InkwellPool(
            payable(address(
                    new ERC1967Proxy(address(poolImpl), abi.encodeCall(InkwellPool.initialize, (deployer, address(0))))
                ))
        );

        InkwellVault vaultImpl = new InkwellVault(A.WIRED, A.WETH);
        vault = InkwellVault(
            payable(address(
                    new ERC1967Proxy(
                        address(vaultImpl),
                        abi.encodeCall(InkwellVault.initialize, (deployer, address(pool), oracle, liquidator))
                    )
                ))
        );

        pool.setVault(address(vault));
        if (whitelist.length > 0) vault.setWhitelisted(whitelist, true);

        // Two-step: the Safe becomes owner only after it calls acceptOwnership() on each proxy.
        pool.transferOwnership(safe);
        vault.transferOwnership(safe);

        vm.stopBroadcast();

        console2.log("InkwellPool impl ", address(poolImpl));
        console2.log("InkwellPool proxy", address(pool));
        console2.log("InkwellVault impl ", address(vaultImpl));
        console2.log("InkwellVault proxy", address(vault));
        console2.log("Pending owner (Safe)", safe);
        console2.log("NOTE: the liquidator must accept calls from the vault proxy above.");
    }
}
