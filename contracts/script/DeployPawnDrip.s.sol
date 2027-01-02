// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";

import {InkAddresses as A} from "../src/libraries/InkAddresses.sol";
import {PawnDripDistributor} from "../src/PawnDripDistributor.sol";

interface ISafe {
    function getThreshold() external view returns (uint256);
    function getOwners() external view returns (address[] memory);
}

/// @notice Deploys the PAWN drip distributor and hands it to the Safe. It is born empty: no PAWN
/// is funded and no epoch exists until the Safe accepts ownership, the treasury funds a budget
/// and the Safe publishes the first epoch. See docs/PAWN_DRIP.md for the launch checklist,
/// including the budget, vesting and multiplier decisions the treasury still has to make.
///
/// Simulate first (no --broadcast), then broadcast with a hardware wallet or keystore:
///   SAFE=0x... PAWN_DRIP_MAX_EPOCH=5000000000000000000000000 \
///     forge script script/DeployPawnDrip.s.sol --rpc-url ink --ledger --broadcast
/// PAWN_DRIP_MAX_EPOCH is the most PAWN one epoch may allocate, in wei. The contract hard-caps
/// it at 50M PAWN; the example above is 5M PAWN, 0.5% of supply, per epoch at most.
contract DeployPawnDrip is Script {
    function run() external returns (PawnDripDistributor drip) {
        require(block.chainid == A.CHAIN_ID, "DeployPawnDrip: not Ink mainnet");
        address safe = vm.envAddress("SAFE");
        require(safe.code.length > 0, "DeployPawnDrip: SAFE has no code");
        _requireMultisig(safe);
        require(A.PAWN.code.length > 0, "DeployPawnDrip: PAWN has no code");
        uint256 maxEpochBudget = vm.envUint("PAWN_DRIP_MAX_EPOCH");

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        drip = deploy(deployer, safe, maxEpochBudget);
        vm.stopBroadcast();

        console2.log("PawnDripDistributor  ", address(drip));
        console2.log("PAWN token           ", A.PAWN);
        console2.log("Pending owner (Safe) ", safe);
        console2.log("Max epoch budget     ", drip.maxEpochBudget());
        console2.log("Unallocated budget   ", drip.unallocatedBudget());
        console2.log("Next: the Safe calls acceptOwnership(), the treasury funds a budget,");
        console2.log("then the Safe publishes the first epoch. See docs/PAWN_DRIP.md.");
        console2.log("Then set VITE_PAWN_DRIP to the distributor address and rebuild the app.");
    }

    /// @dev A Safe that one key can control would defeat the handover.
    function _requireMultisig(address safe) internal view {
        uint256 threshold = ISafe(safe).getThreshold();
        address[] memory owners = ISafe(safe).getOwners();
        require(threshold >= 2 && owners.length >= threshold, "DeployPawnDrip: SAFE needs at least 2 signatures");
        console2.log("Safe signatures needed", threshold, "of", owners.length);
    }

    /// @param admin the account that sends these calls (the deployer when broadcasting).
    function deploy(address admin, address safe, uint256 maxEpochBudget) public returns (PawnDripDistributor drip) {
        drip = new PawnDripDistributor(A.PAWN, admin, maxEpochBudget);
        // Born empty and handed straight to the Safe: no budget ever sits in a contract a
        // single key controls, and the deployer cannot publish an epoch.
        drip.transferOwnership(safe);
    }
}
