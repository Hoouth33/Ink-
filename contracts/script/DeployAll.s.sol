// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";

import {InkAddresses as A} from "../src/libraries/InkAddresses.sol";
import {InkwellPool} from "../src/InkwellPool.sol";
import {InkwellVault} from "../src/InkwellVault.sol";
import {InkwellOracle} from "../src/InkwellOracle.sol";
import {InkwellLiquidator} from "../src/InkwellLiquidator.sol";

/// @notice Deploys the whole protocol in one run and hands every contract to the Safe.
/// Order: oracle, liquidator (vault set to the deployer for now), pool, vault, then the
/// liquidator and pool are pointed at the vault. Every contract uses two-step ownership,
/// so the Safe must call acceptOwnership() on all four afterwards. Deposits and borrowing stay closed until the
/// Safe opens them.
///
/// Run with a hardware wallet or keystore, never a raw key:
///   SAFE=0x... PUBLIC_BORROWING=true forge script script/DeployAll.s.sol --rpc-url ink --ledger --broadcast
/// For a restricted launch, replace PUBLIC_BORROWING=true with WHITELIST=0xa,0xb.
contract DeployAll is Script {
    struct Deployed {
        InkwellPool pool;
        InkwellVault vault;
        InkwellOracle oracle;
        InkwellLiquidator liquidator;
        address poolImpl;
        address vaultImpl;
    }

    function run() external returns (Deployed memory d) {
        require(block.chainid == A.CHAIN_ID, "DeployAll: not Ink mainnet");
        address safe = vm.envAddress("SAFE");
        address[] memory whitelist = vm.envOr("WHITELIST", ",", new address[](0));
        bool publicBorrowing = vm.envOr("PUBLIC_BORROWING", false);
        require(safe.code.length > 0, "DeployAll: SAFE has no code");
        require(!publicBorrowing || whitelist.length == 0, "DeployAll: set WHITELIST or PUBLIC_BORROWING, not both");

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        d = deployAll(deployer, safe, whitelist);
        // The deployer still owns the vault here: the Safe has not accepted ownership yet.
        if (publicBorrowing) d.vault.setWhitelistEnabled(false);
        vm.stopBroadcast();

        console2.log("InkwellPool proxy     ", address(d.pool));
        console2.log("InkwellPool impl      ", d.poolImpl);
        console2.log("InkwellVault proxy    ", address(d.vault));
        console2.log("InkwellVault impl     ", d.vaultImpl);
        console2.log("InkwellOracle         ", address(d.oracle));
        console2.log("InkwellLiquidator     ", address(d.liquidator));
        console2.log("Pending owner (Safe)  ", safe);
        console2.log("Whitelist enabled     ", d.vault.whitelistEnabled());
        console2.log("Next: start the keeper. Then, from the Safe: acceptOwnership() on all four,");
        console2.log("pool.setDepositCap(10 ether) and vault.setBorrowPaused(false) to open.");
    }

    /// @param admin the account that sends these calls (the deployer when broadcasting).
    function deployAll(address admin, address safe, address[] memory whitelist) public returns (Deployed memory d) {
        d.oracle = new InkwellOracle(admin);
        // The liquidator needs a vault at construction; point it at the admin until the vault exists.
        d.liquidator = new InkwellLiquidator(admin, admin);

        InkwellPool poolImpl = new InkwellPool(A.WETH);
        d.poolImpl = address(poolImpl);
        d.pool = InkwellPool(
            payable(address(
                    new ERC1967Proxy(address(poolImpl), abi.encodeCall(InkwellPool.initialize, (admin, address(0))))
                ))
        );

        InkwellVault vaultImpl = new InkwellVault(A.WIRED, A.WETH);
        d.vaultImpl = address(vaultImpl);
        d.vault = InkwellVault(
            payable(address(
                    new ERC1967Proxy(
                        address(vaultImpl),
                        abi.encodeCall(
                            InkwellVault.initialize, (admin, address(d.pool), address(d.oracle), address(d.liquidator))
                        )
                    )
                ))
        );

        d.pool.setVault(address(d.vault));
        d.liquidator.setVault(address(d.vault));
        if (whitelist.length > 0) d.vault.setWhitelisted(whitelist, true);
        d.oracle.poke();

        // Closed until the Safe owns everything: nobody's money is ever in contracts a single key controls.
        d.pool.setDepositCap(0);
        d.vault.setBorrowPaused(true);

        d.pool.transferOwnership(safe);
        d.vault.transferOwnership(safe);
        d.oracle.transferOwnership(safe);
        d.liquidator.transferOwnership(safe);
    }
}
