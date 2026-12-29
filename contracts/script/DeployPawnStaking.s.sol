// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";

import {InkAddresses as A} from "../src/libraries/InkAddresses.sol";
import {PawnStakingVault} from "../src/PawnStakingVault.sol";

interface ISafe {
    function getThreshold() external view returns (uint256);
    function getOwners() external view returns (address[] memory);
}

/// @notice Deploys the PAWN staking vault and hands it to the Safe. Staking starts paused, so no
/// PAWN can enter while a single key still owns the contract: the Safe accepts ownership first,
/// then unpauses. See docs/STAKING.md for the launch checklist.
///
/// Simulate first (no --broadcast), then broadcast with a hardware wallet or keystore:
///   SAFE=0x... forge script script/DeployPawnStaking.s.sol --rpc-url ink --ledger --broadcast
contract DeployPawnStaking is Script {
    function run() external returns (PawnStakingVault staking) {
        require(block.chainid == A.CHAIN_ID, "DeployPawnStaking: not Ink mainnet");
        address safe = vm.envAddress("SAFE");
        require(safe.code.length > 0, "DeployPawnStaking: SAFE has no code");
        _requireMultisig(safe);
        require(A.PAWN.code.length > 0, "DeployPawnStaking: PAWN has no code");

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        staking = deploy(deployer, safe);
        vm.stopBroadcast();

        console2.log("PawnStakingVault      ", address(staking));
        console2.log("PAWN token            ", A.PAWN);
        console2.log("Pending owner (Safe)  ", safe);
        console2.log("Staking paused        ", staking.stakingPaused());
        console2.log("Reward duration (days)", staking.rewardDuration() / 1 days);
        console2.log("Next: the Safe calls acceptOwnership(), then setStakingPaused(false).");
        console2.log("Then set VITE_PAWN_STAKING to the vault address and rebuild the app.");
    }

    /// @dev A Safe that one key can control would defeat the handover.
    function _requireMultisig(address safe) internal view {
        uint256 threshold = ISafe(safe).getThreshold();
        address[] memory owners = ISafe(safe).getOwners();
        require(threshold >= 2 && owners.length >= threshold, "DeployPawnStaking: SAFE needs at least 2 signatures");
        console2.log("Safe signatures needed", threshold, "of", owners.length);
    }

    /// @param admin the account that sends these calls (the deployer when broadcasting).
    function deploy(address admin, address safe) public returns (PawnStakingVault staking) {
        staking = new PawnStakingVault(A.PAWN, admin);
        // Closed until the Safe owns it: nobody's PAWN is ever in a contract a single key controls.
        staking.setStakingPaused(true);
        staking.transferOwnership(safe);
    }
}
