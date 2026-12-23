// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";

import {InkAddresses as A} from "../src/libraries/InkAddresses.sol";
import {InkVaultPool} from "../src/InkVaultPool.sol";
import {InkVaultCollateral} from "../src/InkVaultCollateral.sol";
import {InkVaultOracle} from "../src/InkVaultOracle.sol";
import {InkVaultLiquidator} from "../src/InkVaultLiquidator.sol";

interface ISafe {
    function getThreshold() external view returns (uint256);
    function getOwners() external view returns (address[] memory);
}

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
    /// @notice Total debt allowed at launch. This is the main defence against someone who dumps WIRED, holds the
    /// price down for 30 minutes and liquidates everybody: the prize must stay below the cost. See docs/DESIGN.md.
    uint256 public constant LAUNCH_DEBT_CAP = 0.7 ether;

    struct Deployed {
        InkVaultPool pool;
        InkVaultCollateral vault;
        InkVaultOracle oracle;
        InkVaultLiquidator liquidator;
        address poolImpl;
        address vaultImpl;
    }

    function run() external returns (Deployed memory d) {
        require(block.chainid == A.CHAIN_ID, "DeployAll: not Ink mainnet");
        address safe = vm.envAddress("SAFE");
        address[] memory whitelist = vm.envOr("WHITELIST", ",", new address[](0));
        bool publicBorrowing = vm.envOr("PUBLIC_BORROWING", false);
        require(safe.code.length > 0, "DeployAll: SAFE has no code");
        _requireMultisig(safe);
        require(!publicBorrowing || whitelist.length == 0, "DeployAll: set WHITELIST or PUBLIC_BORROWING, not both");

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        d = deployAll(deployer, safe, whitelist);
        // The deployer still owns the vault here: the Safe has not accepted ownership yet.
        if (publicBorrowing) d.vault.setWhitelistEnabled(false);
        d.vault.setGlobalDebtCap(LAUNCH_DEBT_CAP);
        vm.stopBroadcast();

        console2.log("InkVaultPool proxy     ", address(d.pool));
        console2.log("InkVaultPool impl      ", d.poolImpl);
        console2.log("InkVaultCollateral proxy    ", address(d.vault));
        console2.log("InkVaultCollateral impl     ", d.vaultImpl);
        console2.log("InkVaultOracle         ", address(d.oracle));
        console2.log("InkVaultLiquidator     ", address(d.liquidator));
        console2.log("Pending owner (Safe)  ", safe);
        console2.log("Whitelist enabled     ", d.vault.whitelistEnabled());
        console2.log("Total debt cap (wei)  ", d.vault.globalDebtCap());
        console2.log("Next: start the keeper. Then, in the Safe's Transaction Builder,");
        console2.log("load the batch written by script/launch-files.mjs to accept ownership and open.");
    }

    /// @dev A Safe that one key can control would defeat the handover.
    function _requireMultisig(address safe) internal view {
        uint256 threshold = ISafe(safe).getThreshold();
        address[] memory owners = ISafe(safe).getOwners();
        require(threshold >= 2 && owners.length >= threshold, "DeployAll: SAFE needs at least 2 signatures");
        console2.log("Safe signatures needed", threshold, "of", owners.length);
    }

    /// @param admin the account that sends these calls (the deployer when broadcasting).
    function deployAll(address admin, address safe, address[] memory whitelist) public returns (Deployed memory d) {
        d.oracle = new InkVaultOracle(admin);
        // The liquidator needs a vault at construction; point it at the admin until the vault exists.
        d.liquidator = new InkVaultLiquidator(admin, admin);

        InkVaultPool poolImpl = new InkVaultPool(A.WETH);
        d.poolImpl = address(poolImpl);
        d.pool = InkVaultPool(
            payable(address(
                    new ERC1967Proxy(address(poolImpl), abi.encodeCall(InkVaultPool.initialize, (admin, address(0))))
                ))
        );

        InkVaultCollateral vaultImpl = new InkVaultCollateral(A.WIRED, A.WETH);
        d.vaultImpl = address(vaultImpl);
        d.vault = InkVaultCollateral(
            payable(address(
                    new ERC1967Proxy(
                        address(vaultImpl),
                        abi.encodeCall(
                            InkVaultCollateral.initialize,
                            (admin, address(d.pool), address(d.oracle), address(d.liquidator))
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
        d.vault.setCollateralPaused(true);

        d.pool.transferOwnership(safe);
        d.vault.transferOwnership(safe);
        d.oracle.transferOwnership(safe);
        d.liquidator.transferOwnership(safe);
    }
}
