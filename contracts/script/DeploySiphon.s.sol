// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";

import {ISafe} from "./DeployAll.s.sol";
import {InkAddresses as A} from "../src/libraries/InkAddresses.sol";
import {InkVaultPool} from "../src/InkVaultPool.sol";
import {InkVaultCollateral} from "../src/InkVaultCollateral.sol";
import {SiphonCollateral, SiphonOracle} from "../src/siphon/SiphonContracts.sol";
import {SiphonLiquidator} from "../src/siphon/SiphonLiquidator.sol";

/// @notice Deploys a separate lending pool for SIPHON. It shares nothing with the WIRED or QUOTRON pools
/// but the code. SIPHON only trades against HKT, so pricing and liquidation cross two Hookit pools and
/// pay two hook fees; see docs/SIPHON.md for the verified facts, the risk parameters and the checklist.
///   SAFE=0x... forge script script/DeploySiphon.s.sol --rpc-url ink --account <keystore> --broadcast
/// @dev This script is a proposal for owner/Safe review. Running it is a Safe decision, and everything it
/// deploys stays closed until the Safe accepts ownership and opens it.
contract DeploySiphon is Script {
    struct Deployed {
        InkVaultPool pool;
        SiphonCollateral vault;
        SiphonOracle oracle;
        SiphonLiquidator liquidator;
    }

    // Proposed launch parameters, deliberately tighter than WIRED/QUOTRON (0.7 ETH debt cap, 35%/50%
    // LTV). SIPHON was days old at verification, its only market is a two-hop route through a volatile
    // quote token, and a sale pays 3.97% in hook fees before price impact. See docs/SIPHON.md.
    /// @notice Total debt at launch.
    uint256 public constant LAUNCH_DEBT_CAP = 0.35 ether;
    /// @notice Per-wallet debt at launch.
    uint256 public constant LAUNCH_WALLET_CAP = 0.1 ether;
    uint256 public constant LAUNCH_MAX_LTV_BPS = 2_500;
    uint256 public constant LAUNCH_LIQUIDATION_LTV_BPS = 4_000;
    /// @notice Above WIRED's 5%: the caller crosses two pools and may have to retry around the HKT
    /// pool's one-swap-per-block anti-MEV module.
    uint256 public constant LAUNCH_LIQUIDATION_REWARD_BPS = 800;
    /// @notice Below WIRED's 70%: two hops of fees and impact must not block a legitimate liquidation.
    uint256 public constant LAUNCH_MIN_SALE_BPS = 6_000;
    /// @notice Partial liquidation tranche: at most half the position, at a 35% floor (below the
    /// 60% full-sale floor, above the contract's 25% hard minimum), one tranche per 30 minutes.
    /// A tranche also stays far below the hook's max swap, which a whole position may not.
    uint256 public constant LAUNCH_PARTIAL_CLOSE_BPS = 5_000;
    uint256 public constant LAUNCH_PARTIAL_MIN_SALE_BPS = 3_500;
    uint256 public constant LAUNCH_PARTIAL_COOLDOWN = 30 minutes;
    /// @notice Most SIPHON one wallet may post. The pool hook refuses swaps above 1% of supply
    /// (about 95 SIPHON today) and a liquidation sells the whole position at once.
    uint256 public constant LAUNCH_COLLATERAL_CAP = 50e18;

    function run() external returns (Deployed memory d) {
        require(block.chainid == A.CHAIN_ID, "DeploySiphon: not Ink mainnet");
        address safe = vm.envAddress("SAFE");
        uint256 threshold = ISafe(safe).getThreshold();
        require(threshold >= 2 && ISafe(safe).getOwners().length >= threshold, "DeploySiphon: SAFE is not a multisig");

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        d = deployAll(deployer, safe);
        vm.stopBroadcast();

        console2.log("InkVaultPool proxy     ", address(d.pool));
        console2.log("SiphonCollateral proxy ", address(d.vault));
        console2.log("SiphonOracle           ", address(d.oracle));
        console2.log("SiphonLiquidator       ", address(d.liquidator));
        console2.log("Pending owner (Safe)   ", safe);
        console2.log("Total debt cap (wei)   ", d.vault.globalDebtCap());
        console2.log("Next: read docs/SIPHON.md, add this market to the keeper, and open it from the Safe.");
    }

    /// @dev Everything stays closed until the Safe accepts ownership and opens it.
    function deployAll(address admin, address safe) public returns (Deployed memory d) {
        d.oracle = new SiphonOracle(admin);
        d.liquidator = new SiphonLiquidator(admin, admin);
        d.pool = InkVaultPool(
            payable(new ERC1967Proxy(
                    address(new InkVaultPool(A.WETH)), abi.encodeCall(InkVaultPool.initialize, (admin, address(0)))
                ))
        );
        d.vault = SiphonCollateral(
            payable(new ERC1967Proxy(
                    address(new SiphonCollateral(A.WETH)),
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
        d.vault.setLtvParams(LAUNCH_MAX_LTV_BPS, LAUNCH_LIQUIDATION_LTV_BPS);
        d.vault.setLiquidationReward(LAUNCH_LIQUIDATION_REWARD_BPS);
        d.vault.setMinSaleBps(LAUNCH_MIN_SALE_BPS);
        d.vault.setPartialLiquidation(LAUNCH_PARTIAL_CLOSE_BPS, LAUNCH_PARTIAL_MIN_SALE_BPS, LAUNCH_PARTIAL_COOLDOWN);
        d.vault.setGlobalDebtCap(LAUNCH_DEBT_CAP);
        d.vault.setWalletDebtCap(LAUNCH_WALLET_CAP);
        d.vault.setCollateralCapPerWallet(LAUNCH_COLLATERAL_CAP);

        d.pool.transferOwnership(safe);
        d.vault.transferOwnership(safe);
        d.oracle.transferOwnership(safe);
        d.liquidator.transferOwnership(safe);
    }
}
