// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

import {InkAddresses as A} from "../src/libraries/InkAddresses.sol";

interface ISafe {
    function getThreshold() external view returns (uint256);
    function getOwners() external view returns (address[] memory);
}

/// @notice Deploys the 48h TimelockController that will own the lending contracts (both pools,
/// both collateral vaults, both oracles), so every admin action is queued in public for two days
/// before it can execute. The Safe is proposer, executor and canceller; the timelock administers
/// itself (admin = address(0)), so nobody can shorten the delay or swap roles without going
/// through the delay. The PAWN staking vault deliberately stays owned by the Safe directly: its
/// owner cannot take staked PAWN, rewards or rebates, and delaying fundRebates/fundRewards by
/// 48h would only hurt operations. Emergency pausing does not wait for this timelock either: the
/// collateral vaults have a pause-only guardian (the Safe). See docs/TIMELOCK.md.
///
/// This script only deploys the timelock. It does not move ownership of anything; that sequence
/// is manual, verified step by step, and documented in docs/TIMELOCK.md.
///
/// Simulate first (no --broadcast), then broadcast with a hardware wallet or keystore:
///   SAFE=0x... forge script script/DeployTimelock.s.sol --rpc-url ink --ledger --broadcast
/// Optional: TIMELOCK_DELAY_SECONDS overrides the 48h default (must stay >= 48h).
contract DeployTimelock is Script {
    uint256 public constant MIN_DELAY = 48 hours;

    function run() external returns (TimelockController timelock) {
        require(block.chainid == A.CHAIN_ID, "DeployTimelock: not Ink mainnet");
        address safe = vm.envAddress("SAFE");
        require(safe.code.length > 0, "DeployTimelock: SAFE has no code");
        _requireMultisig(safe);
        uint256 delay = vm.envOr("TIMELOCK_DELAY_SECONDS", MIN_DELAY);
        require(delay >= MIN_DELAY, "DeployTimelock: delay below 48h");

        vm.startBroadcast();
        timelock = deploy(safe, delay);
        vm.stopBroadcast();

        console2.log("TimelockController    ", address(timelock));
        console2.log("Min delay (seconds)   ", timelock.getMinDelay());
        console2.log("Proposer/executor     ", safe);
        console2.log("Canceller             ", safe);
        console2.log("Next: follow docs/TIMELOCK.md. Nothing is owned by the timelock yet.");
    }

    /// @dev A Safe that one key can control would defeat the timelock.
    function _requireMultisig(address safe) internal view {
        uint256 threshold = ISafe(safe).getThreshold();
        address[] memory owners = ISafe(safe).getOwners();
        require(threshold >= 2 && owners.length >= threshold, "DeployTimelock: SAFE needs at least 2 signatures");
        console2.log("Safe signatures needed", threshold, "of", owners.length);
    }

    /// @notice Deploy with the Safe as sole proposer, executor and canceller, and no admin:
    /// role or delay changes must themselves be scheduled through the timelock.
    function deploy(address safe, uint256 delay) public returns (TimelockController timelock) {
        address[] memory proposers = new address[](1);
        proposers[0] = safe;
        address[] memory executors = new address[](1);
        executors[0] = safe;
        timelock = new TimelockController(delay, proposers, executors, address(0));
        // TimelockController grants CANCELLER_ROLE to proposers in its constructor; assert the
        // exact role set instead of assuming it, so a library change cannot slip through.
        require(timelock.hasRole(timelock.PROPOSER_ROLE(), safe), "DeployTimelock: Safe is not proposer");
        require(timelock.hasRole(timelock.EXECUTOR_ROLE(), safe), "DeployTimelock: Safe is not executor");
        require(timelock.hasRole(timelock.CANCELLER_ROLE(), safe), "DeployTimelock: Safe is not canceller");
        require(
            timelock.hasRole(timelock.DEFAULT_ADMIN_ROLE(), address(timelock)),
            "DeployTimelock: timelock must administer itself"
        );
    }
}
