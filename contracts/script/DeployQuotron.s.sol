// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";

import {ISafe} from "./DeployAll.s.sol";
import {InkAddresses as A} from "../src/libraries/InkAddresses.sol";
import {InkVaultPool} from "../src/InkVaultPool.sol";
import {InkVaultCollateral} from "../src/InkVaultCollateral.sol";
import {QuotronCollateral, QuotronOracle} from "../src/quotron/QuotronContracts.sol";
import {QuotronLiquidator} from "../src/quotron/QuotronLiquidator.sol";

/// @notice Deploys a separate lending pool for QUOTRON. It shares nothing with the WIRED pool but the code.
/// Trust to weigh before opening it: the QUOTRON team can pause the token and can take all the liquidity out of its
/// only market. See "QUOTRON" in docs/DESIGN.md.
///   SAFE=0x... forge script script/DeployQuotron.s.sol --rpc-url ink --account <keystore> --broadcast
contract DeployQuotron is Script {
    struct Deployed {
        InkVaultPool pool;
        QuotronCollateral vault;
        QuotronOracle oracle;
        QuotronLiquidator liquidator;
    }

    /// @notice Total debt at launch: the holding attack starts to pay at about 1 ETH (QuotronAttacks.t.sol).
    uint256 public constant LAUNCH_DEBT_CAP = 0.7 ether;

    function run() external returns (Deployed memory d) {
        require(block.chainid == A.CHAIN_ID, "DeployQuotron: not Ink mainnet");
        address safe = vm.envAddress("SAFE");
        uint256 threshold = ISafe(safe).getThreshold();
        require(threshold >= 2 && ISafe(safe).getOwners().length >= threshold, "DeployQuotron: SAFE is not a multisig");

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        d = deployAll(deployer, safe);
        vm.stopBroadcast();

        console2.log("InkVaultPool proxy     ", address(d.pool));
        console2.log("QuotronCollateral proxy", address(d.vault));
        console2.log("QuotronOracle          ", address(d.oracle));
        console2.log("QuotronLiquidator      ", address(d.liquidator));
        console2.log("Pending owner (Safe)   ", safe);
        console2.log("Total debt cap (wei)   ", d.vault.globalDebtCap());
        console2.log(
            "Next: add this market to the keeper, then load the batch from script/launch-files.mjs in the Safe."
        );
    }

    /// @dev Everything stays closed until the Safe accepts ownership and opens it.
    function deployAll(address admin, address safe) public returns (Deployed memory d) {
        d.oracle = new QuotronOracle(admin);
        d.liquidator = new QuotronLiquidator(admin, admin);
        d.pool = InkVaultPool(
            payable(new ERC1967Proxy(
                    address(new InkVaultPool(A.WETH)), abi.encodeCall(InkVaultPool.initialize, (admin, address(0)))
                ))
        );
        d.vault = QuotronCollateral(
            payable(new ERC1967Proxy(
                    address(new QuotronCollateral(A.WETH)),
                    abi.encodeCall(
                        InkVaultCollateral.initialize,
                        (admin, address(d.pool), address(d.oracle), address(d.liquidator))
                    )
                ))
        );
        d.pool.setVault(address(d.vault));
        d.liquidator.setVault(address(d.vault));
        d.oracle.poke();
        d.pool.setDepositCap(0);
        d.vault.setBorrowPaused(true);
        d.vault.setCollateralPaused(true);
        d.vault.setWhitelistEnabled(false);
        d.vault.setGlobalDebtCap(LAUNCH_DEBT_CAP);

        d.pool.transferOwnership(safe);
        d.vault.transferOwnership(safe);
        d.oracle.transferOwnership(safe);
        d.liquidator.transferOwnership(safe);
    }
}
