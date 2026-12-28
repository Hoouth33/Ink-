// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {OwnableUpgradeable} from "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";

import {BaseTest} from "./Base.t.sol";
import {InkVaultCollateral} from "../src/InkVaultCollateral.sol";
import {DeployTimelock} from "../script/DeployTimelock.s.sol";

/// @notice Guardian pause role + 48h timelock ownership, as designed in docs/TIMELOCK.md.
contract TimelockGuardianTest is BaseTest {
    address internal guardian = makeAddr("guardian");
    address internal safe = makeAddr("safe");
    uint256 internal constant DELAY = 48 hours;

    function setUp() public override {
        super.setUp();
        vm.prank(owner);
        vault.setGuardian(guardian);
    }

    // ---- Guardian: pause power only ----

    function test_guardian_pausesAndUnpausesInstantly() public {
        vm.startPrank(guardian);
        vault.setBorrowPaused(true);
        vault.setCollateralPaused(true);
        assertTrue(vault.borrowPaused());
        assertTrue(vault.collateralPaused());
        vault.setBorrowPaused(false);
        vault.setCollateralPaused(false);
        vm.stopPrank();
        assertFalse(vault.borrowPaused());
        assertFalse(vault.collateralPaused());
    }

    function test_guardian_pauseActuallyBlocksBorrow() public {
        lend(10 ether);
        vm.prank(guardian);
        vault.setBorrowPaused(true);
        vm.startPrank(alice);
        vault.depositCollateral(1e18);
        vm.expectRevert(InkVaultCollateral.BorrowPaused.selector);
        vault.borrow(0.1 ether);
        vm.stopPrank();
    }

    function test_guardian_cannotDoAnythingElse() public {
        vm.startPrank(guardian);
        vm.expectRevert(abi.encodeWithSelector(OwnableUpgradeable.OwnableUnauthorizedAccount.selector, guardian));
        vault.setOracle(address(oracle));
        vm.expectRevert(abi.encodeWithSelector(OwnableUpgradeable.OwnableUnauthorizedAccount.selector, guardian));
        vault.setLiquidator(address(liquidator));
        vm.expectRevert(abi.encodeWithSelector(OwnableUpgradeable.OwnableUnauthorizedAccount.selector, guardian));
        vault.setLtvParams(3_000, 4_500);
        vm.expectRevert(abi.encodeWithSelector(OwnableUpgradeable.OwnableUnauthorizedAccount.selector, guardian));
        vault.setMinSaleBps(0);
        vm.expectRevert(abi.encodeWithSelector(OwnableUpgradeable.OwnableUnauthorizedAccount.selector, guardian));
        vault.setGlobalDebtCap(100 ether);
        vm.expectRevert(abi.encodeWithSelector(OwnableUpgradeable.OwnableUnauthorizedAccount.selector, guardian));
        vault.setGuardian(guardian);
        vm.expectRevert(abi.encodeWithSelector(OwnableUpgradeable.OwnableUnauthorizedAccount.selector, guardian));
        vault.transferOwnership(guardian);
        InkVaultCollateral impl = new InkVaultCollateral(address(wired), address(weth));
        vm.expectRevert(abi.encodeWithSelector(OwnableUpgradeable.OwnableUnauthorizedAccount.selector, guardian));
        vault.upgradeToAndCall(address(impl), "");
        vm.stopPrank();
    }

    function test_stranger_cannotPause() public {
        vm.prank(alice);
        vm.expectRevert(InkVaultCollateral.NotGuardianOrOwner.selector);
        vault.setBorrowPaused(true);
    }

    function test_owner_keepsFullPowerIncludingPauseAndGuardianRotation() public {
        vm.startPrank(owner);
        vault.setBorrowPaused(true);
        vault.setBorrowPaused(false);
        vault.setLtvParams(3_000, 4_500);
        vault.setGuardian(alice);
        vm.stopPrank();
        assertEq(vault.guardian(), alice);
        // Old guardian loses pause power immediately.
        vm.prank(guardian);
        vm.expectRevert(InkVaultCollateral.NotGuardianOrOwner.selector);
        vault.setBorrowPaused(true);
        // Guardian can be disabled entirely.
        vm.prank(owner);
        vault.setGuardian(address(0));
        vm.prank(alice);
        vm.expectRevert(InkVaultCollateral.NotGuardianOrOwner.selector);
        vault.setBorrowPaused(true);
    }

    // ---- Upgrade: appended storage only, state preserved ----

    function test_upgrade_preservesStateAndGuardianSlotStartsEmpty() public {
        lend(10 ether);
        depositAndBorrow(alice, 1e18, 0.5 ether);
        vm.startPrank(owner);
        vault.setGuardian(address(0)); // simulate the pre-guardian live contract
        vault.setCollateralPaused(true);
        vault.setGlobalDebtCap(0.7 ether);
        vm.stopPrank();

        uint256 collBefore = vault.collateralOf(alice);
        uint256 totalBefore = vault.totalCollateral();
        bytes32 slot13Before = vm.load(address(vault), bytes32(uint256(13)));

        InkVaultCollateral newImpl = new InkVaultCollateral(address(wired), address(weth));
        vm.prank(owner);
        vault.upgradeToAndCall(address(newImpl), "");

        assertEq(vault.owner(), owner);
        assertEq(address(vault.pool()), address(pool));
        assertEq(address(vault.oracle()), address(oracle));
        assertEq(address(vault.liquidator()), address(liquidator));
        assertEq(vault.collateralOf(alice), collBefore);
        assertEq(vault.totalCollateral(), totalBefore);
        assertEq(vault.globalDebtCap(), 0.7 ether);
        assertTrue(vault.collateralPaused());
        assertEq(vault.guardian(), address(0));
        // The guardian packs into the free bytes of slot 13; the upgrade itself touched nothing.
        assertEq(vm.load(address(vault), bytes32(uint256(13))), slot13Before);

        // Setting the guardian after the upgrade must not disturb collateralPaused in the same slot.
        vm.prank(owner);
        vault.setGuardian(guardian);
        assertTrue(vault.collateralPaused());
        vm.prank(guardian);
        vault.setCollateralPaused(false);
        assertEq(vault.guardian(), guardian);
        assertFalse(vault.collateralPaused());
    }

    // ---- Timelock: roles, delay, cancel ----

    function _deployTimelock() internal returns (TimelockController timelock) {
        timelock = new DeployTimelock().deploy(safe, DELAY);
    }

    function test_timelock_rolesAndSelfAdministration() public {
        TimelockController timelock = _deployTimelock();
        assertEq(timelock.getMinDelay(), DELAY);
        assertTrue(timelock.hasRole(timelock.PROPOSER_ROLE(), safe));
        assertTrue(timelock.hasRole(timelock.EXECUTOR_ROLE(), safe));
        assertTrue(timelock.hasRole(timelock.CANCELLER_ROLE(), safe));
        assertTrue(timelock.hasRole(timelock.DEFAULT_ADMIN_ROLE(), address(timelock)));
        assertFalse(timelock.hasRole(timelock.DEFAULT_ADMIN_ROLE(), safe));
        // The Safe cannot shorten the delay or grant itself roles directly.
        vm.startPrank(safe);
        vm.expectRevert();
        timelock.updateDelay(0);
        bytes32 proposerRole = timelock.PROPOSER_ROLE();
        vm.expectRevert();
        timelock.grantRole(proposerRole, alice);
        vm.stopPrank();
    }

    /// @dev Full handover: owner transfers to the timelock, the timelock schedules its own
    /// acceptOwnership, executes after 48h, and from then on admin calls only work through it.
    function test_timelock_handoverAndDelayedAdmin() public {
        TimelockController timelock = _deployTimelock();
        vm.prank(owner);
        vault.transferOwnership(address(timelock));
        assertEq(vault.pendingOwner(), address(timelock));

        bytes memory accept = abi.encodeCall(vault.acceptOwnership, ());
        bytes32 salt = keccak256("accept-vault");
        vm.prank(safe);
        timelock.schedule(address(vault), 0, accept, bytes32(0), salt, DELAY);

        // Too early: execution reverts, ownership unchanged.
        vm.prank(safe);
        vm.expectRevert();
        timelock.execute(address(vault), 0, accept, bytes32(0), salt);
        assertEq(vault.owner(), owner);

        vm.warp(block.timestamp + DELAY);
        vm.prank(safe);
        timelock.execute(address(vault), 0, accept, bytes32(0), salt);
        assertEq(vault.owner(), address(timelock));

        // Direct admin from the Safe now reverts; only the delayed path works.
        vm.prank(safe);
        vm.expectRevert(abi.encodeWithSelector(OwnableUpgradeable.OwnableUnauthorizedAccount.selector, safe));
        vault.setLtvParams(3_000, 4_500);

        bytes memory setLtv = abi.encodeCall(vault.setLtvParams, (3_000, 4_500));
        bytes32 salt2 = keccak256("set-ltv");
        vm.prank(safe);
        timelock.schedule(address(vault), 0, setLtv, bytes32(0), salt2, DELAY);
        vm.warp(block.timestamp + DELAY);
        vm.prank(safe);
        timelock.execute(address(vault), 0, setLtv, bytes32(0), salt2);
        assertEq(vault.maxLtvBps(), 3_000);

        // Guardian pause stays instant even with the timelock as owner.
        vm.prank(guardian);
        vault.setBorrowPaused(true);
        assertTrue(vault.borrowPaused());
    }

    function test_timelock_cancelAndRoleGates() public {
        TimelockController timelock = _deployTimelock();
        bytes memory data = abi.encodeCall(vault.setBorrowPaused, (true));
        bytes32 salt = keccak256("pause");

        // Only the proposer can schedule.
        vm.prank(alice);
        vm.expectRevert();
        timelock.schedule(address(vault), 0, data, bytes32(0), salt, DELAY);

        vm.prank(safe);
        timelock.schedule(address(vault), 0, data, bytes32(0), salt, DELAY);
        bytes32 id = timelock.hashOperation(address(vault), 0, data, bytes32(0), salt);
        assertTrue(timelock.isOperationPending(id));

        // Only the canceller can cancel; after cancelling it can never execute.
        vm.prank(alice);
        vm.expectRevert();
        timelock.cancel(id);
        vm.prank(safe);
        timelock.cancel(id);
        vm.warp(block.timestamp + DELAY + 1);
        vm.prank(safe);
        vm.expectRevert();
        timelock.execute(address(vault), 0, data, bytes32(0), salt);
    }

    function test_timelock_cannotScheduleBelowMinDelay() public {
        TimelockController timelock = _deployTimelock();
        bytes memory data = abi.encodeCall(vault.setBorrowPaused, (true));
        vm.prank(safe);
        vm.expectRevert();
        timelock.schedule(address(vault), 0, data, bytes32(0), keccak256("short"), DELAY - 1);
    }
}
