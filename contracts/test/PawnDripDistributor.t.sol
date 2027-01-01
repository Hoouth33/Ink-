// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";

import {PawnDripDistributor} from "../src/PawnDripDistributor.sol";
import {IPawnDripDistributor} from "../src/interfaces/IPawnDripDistributor.sol";
import {MockWIRED} from "./mocks/Mocks.sol";

contract PawnDripDistributorTest is Test {
    MockWIRED internal pawn;
    PawnDripDistributor internal drip;

    address internal owner = makeAddr("owner");
    address internal treasury = makeAddr("treasury");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal carol = makeAddr("carol");
    address internal dave = makeAddr("dave");

    uint256 internal constant MAX_EPOCH = 5_000_000 ether;
    uint64 internal constant VESTING = 90 days;

    function setUp() public {
        pawn = new MockWIRED();
        drip = new PawnDripDistributor(address(pawn), owner, MAX_EPOCH);
        pawn.mint(treasury, 100_000_000 ether);
        vm.prank(treasury);
        pawn.approve(address(drip), type(uint256).max);
        vm.roll(1_000_000);
    }

    // ---- Merkle helpers (OpenZeppelin commutative pair hashing) ----

    function _hashPair(bytes32 a, bytes32 b) internal pure returns (bytes32) {
        return a < b ? keccak256(abi.encodePacked(a, b)) : keccak256(abi.encodePacked(b, a));
    }

    /// @dev Four-leaf tree over alice/bob/carol/dave for `epochId`; returns root and proofs.
    function _tree(uint256 epochId, uint256[4] memory amounts)
        internal
        view
        returns (bytes32 root, bytes32[][4] memory proofs)
    {
        bytes32[4] memory leaves = [
            drip.leafFor(epochId, alice, amounts[0]),
            drip.leafFor(epochId, bob, amounts[1]),
            drip.leafFor(epochId, carol, amounts[2]),
            drip.leafFor(epochId, dave, amounts[3])
        ];
        bytes32 left = _hashPair(leaves[0], leaves[1]);
        bytes32 right = _hashPair(leaves[2], leaves[3]);
        root = _hashPair(left, right);
        proofs[0] = new bytes32[](2);
        proofs[0][0] = leaves[1];
        proofs[0][1] = right;
        proofs[1] = new bytes32[](2);
        proofs[1][0] = leaves[0];
        proofs[1][1] = right;
        proofs[2] = new bytes32[](2);
        proofs[2][0] = leaves[3];
        proofs[2][1] = left;
        proofs[3] = new bytes32[](2);
        proofs[3][0] = leaves[2];
        proofs[3][1] = left;
    }

    function _fund(uint256 amount) internal {
        vm.prank(treasury);
        drip.fund(amount);
    }

    function _publish(bytes32 root, uint256 total, uint256 snapshotBlock) internal returns (uint256 epochId) {
        uint64 start = uint64(block.timestamp);
        vm.prank(owner);
        epochId = drip.publishEpoch(root, total, snapshotBlock, start, VESTING, start + VESTING + 180 days);
    }

    function _publishDefault()
        internal
        returns (uint256 epochId, bytes32[][4] memory proofs, uint256[4] memory amounts)
    {
        amounts = [uint256(400_000 ether), 300_000 ether, 200_000 ether, 100_000 ether];
        bytes32 root;
        (root, proofs) = _tree(0, amounts);
        _fund(1_000_000 ether);
        epochId = _publish(root, 1_000_000 ether, block.number);
    }

    // ---- Funding and publishing ----

    function test_fundAndPublishMovesBudgetToAllocated() public {
        (uint256 epochId,,) = _publishDefault();
        assertEq(epochId, 0);
        assertEq(drip.unallocatedBudget(), 0);
        assertEq(drip.allocatedOutstanding(), 1_000_000 ether);
        assertEq(drip.totalFunded(), 1_000_000 ether);
        assertEq(drip.totalAllocated(), 1_000_000 ether);
        assertEq(pawn.balanceOf(address(drip)), 1_000_000 ether);
        IPawnDripDistributor.Epoch memory e = drip.epoch(0);
        assertEq(e.totalAmount, 1_000_000 ether);
        assertEq(e.vestingDuration, VESTING);
        assertFalse(e.reclaimed);
    }

    function test_publishCannotExceedFundedBudget() public {
        _fund(10 ether);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(PawnDripDistributor.InsufficientBudget.selector, 11 ether, 10 ether));
        drip.publishEpoch(
            bytes32(uint256(1)),
            11 ether,
            block.number,
            uint64(block.timestamp),
            VESTING,
            uint64(block.timestamp) + VESTING + 180 days
        );
    }

    function test_publishCannotExceedEpochCap() public {
        _fund(MAX_EPOCH + 1 ether);
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(PawnDripDistributor.EpochBudgetTooLarge.selector, MAX_EPOCH + 1 ether, MAX_EPOCH)
        );
        drip.publishEpoch(
            bytes32(uint256(1)),
            MAX_EPOCH + 1 ether,
            block.number,
            uint64(block.timestamp),
            VESTING,
            uint64(block.timestamp) + VESTING + 180 days
        );
    }

    function test_epochCapHardCeiling() public {
        vm.expectRevert();
        new PawnDripDistributor(address(pawn), owner, 50_000_001 ether);
        vm.prank(owner);
        vm.expectRevert();
        drip.setMaxEpochBudget(50_000_001 ether);
        vm.prank(owner);
        drip.setMaxEpochBudget(1_000_000 ether);
        assertEq(drip.maxEpochBudget(), 1_000_000 ether);
    }

    function test_onlyOwnerPublishesAndManagesBudget() public {
        _fund(100 ether);
        vm.prank(alice);
        vm.expectRevert();
        drip.publishEpoch(
            bytes32(uint256(1)),
            1 ether,
            block.number,
            uint64(block.timestamp),
            VESTING,
            uint64(block.timestamp) + VESTING + 180 days
        );
        vm.prank(alice);
        vm.expectRevert();
        drip.withdrawUnallocated(alice, 1 ether);
        vm.prank(alice);
        vm.expectRevert();
        drip.setMaxEpochBudget(1 ether);
    }

    function test_snapshotBlockMustIncreaseAndNotBeFuture() public {
        _fund(2_000_000 ether);
        _publish(bytes32(uint256(1)), 1_000_000 ether, block.number);
        uint64 start = uint64(block.timestamp);
        vm.prank(owner);
        vm.expectRevert();
        drip.publishEpoch(bytes32(uint256(2)), 1 ether, block.number, start, VESTING, start + VESTING + 180 days);
        vm.roll(block.number + 10);
        vm.prank(owner);
        vm.expectRevert();
        drip.publishEpoch(bytes32(uint256(2)), 1 ether, block.number + 1, start, VESTING, start + VESTING + 180 days);
        _publish(bytes32(uint256(2)), 1_000_000 ether, block.number);
        assertEq(drip.epochCount(), 2);
    }

    function test_vestingAndDeadlineBounds() public {
        _fund(10 ether);
        uint64 now_ = uint64(block.timestamp);
        vm.startPrank(owner);
        vm.expectRevert(); // vesting too short
        drip.publishEpoch(bytes32(uint256(1)), 1 ether, block.number, now_, 6 days, now_ + 6 days + 180 days);
        vm.expectRevert(); // vesting too long
        drip.publishEpoch(bytes32(uint256(1)), 1 ether, block.number, now_, 731 days, now_ + 731 days + 180 days);
        vm.expectRevert(); // start too far ahead
        drip.publishEpoch(
            bytes32(uint256(1)), 1 ether, block.number, now_ + 31 days, VESTING, now_ + 31 days + VESTING + 180 days
        );
        vm.expectRevert(); // claim grace too short
        drip.publishEpoch(bytes32(uint256(1)), 1 ether, block.number, now_, VESTING, now_ + VESTING + 179 days);
        vm.expectRevert(); // zero root
        drip.publishEpoch(bytes32(0), 1 ether, block.number, now_, VESTING, now_ + VESTING + 180 days);
        vm.stopPrank();
    }

    // ---- Claims and vesting ----

    function test_claimVestsLinearlyAndPaysAccount() public {
        (, bytes32[][4] memory proofs, uint256[4] memory amounts) = _publishDefault();

        // Nothing vested at the start.
        assertEq(drip.claimable(0, alice, amounts[0], proofs[0]), 0);
        vm.expectRevert(PawnDripDistributor.NothingToClaim.selector);
        drip.claim(0, alice, amounts[0], proofs[0]);

        // Halfway: half of Alice's allocation, claimed by a third party, paid to Alice.
        vm.warp(block.timestamp + VESTING / 2);
        assertEq(drip.claimable(0, alice, amounts[0], proofs[0]), amounts[0] / 2);
        vm.prank(carol);
        uint256 paid = drip.claim(0, alice, amounts[0], proofs[0]);
        assertEq(paid, amounts[0] / 2);
        assertEq(pawn.balanceOf(alice), amounts[0] / 2);
        assertEq(pawn.balanceOf(carol), 0);
        assertEq(drip.claimedOf(0, alice), amounts[0] / 2);

        // Claiming again at the same time pays nothing more.
        vm.expectRevert(PawnDripDistributor.NothingToClaim.selector);
        drip.claim(0, alice, amounts[0], proofs[0]);

        // After vesting ends the remainder is claimable; the total is exact.
        vm.warp(block.timestamp + VESTING);
        paid = drip.claim(0, alice, amounts[0], proofs[0]);
        assertEq(paid, amounts[0] / 2);
        assertEq(pawn.balanceOf(alice), amounts[0]);
        assertEq(drip.totalClaimed(), amounts[0]);
        assertEq(drip.allocatedOutstanding(), 1_000_000 ether - amounts[0]);
    }

    function test_claimRejectsWrongProofAccountAmountEpoch() public {
        (, bytes32[][4] memory proofs, uint256[4] memory amounts) = _publishDefault();
        vm.warp(block.timestamp + VESTING);
        vm.expectRevert(PawnDripDistributor.InvalidProof.selector);
        drip.claim(0, alice, amounts[0], proofs[1]); // Bob's proof
        vm.expectRevert(PawnDripDistributor.InvalidProof.selector);
        drip.claim(0, bob, amounts[0], proofs[0]); // Alice's amount for Bob
        vm.expectRevert(PawnDripDistributor.InvalidProof.selector);
        drip.claim(0, alice, amounts[0] + 1, proofs[0]); // inflated amount
        vm.expectRevert();
        drip.claim(1, alice, amounts[0], proofs[0]); // unknown epoch
        assertEq(drip.claimable(0, alice, amounts[0] + 1, proofs[0]), 0);
        assertEq(drip.claimable(99, alice, amounts[0], proofs[0]), 0);
    }

    function test_dishonestRootCannotPayBeyondEpochBudget() public {
        // Leaves sum to 2M but the epoch only allocated 1M: payouts stop at the budget.
        uint256[4] memory amounts = [uint256(800_000 ether), 600_000 ether, 400_000 ether, 200_000 ether];
        (bytes32 root, bytes32[][4] memory proofs) = _tree(0, amounts);
        _fund(1_000_000 ether);
        _publish(root, 1_000_000 ether, block.number);
        vm.warp(block.timestamp + VESTING);

        drip.claim(0, alice, amounts[0], proofs[0]);
        uint256 paidBob = drip.claim(0, bob, amounts[1], proofs[1]);
        assertEq(paidBob, 200_000 ether, "capped at what is left of the epoch budget");
        vm.expectRevert(PawnDripDistributor.NothingToClaim.selector);
        drip.claim(0, carol, amounts[2], proofs[2]);
        assertEq(drip.totalClaimed(), 1_000_000 ether);
        assertEq(pawn.balanceOf(address(drip)), 0);
    }

    function test_claimWindowClosesAndRemainderReclaimable() public {
        (, bytes32[][4] memory proofs, uint256[4] memory amounts) = _publishDefault();
        uint64 deadline = drip.epoch(0).claimDeadline;

        vm.warp(block.timestamp + VESTING);
        drip.claim(0, alice, amounts[0], proofs[0]);

        // Owner cannot reclaim while claims are still open.
        vm.prank(owner);
        vm.expectRevert();
        drip.reclaimExpired(0, treasury);

        vm.warp(deadline + 1);
        vm.expectRevert();
        drip.claim(0, bob, amounts[1], proofs[1]);
        assertEq(drip.claimable(0, bob, amounts[1], proofs[1]), 0);

        uint256 before = pawn.balanceOf(treasury);
        vm.prank(owner);
        uint256 reclaimed = drip.reclaimExpired(0, treasury);
        assertEq(reclaimed, 600_000 ether);
        assertEq(pawn.balanceOf(treasury), before + 600_000 ether);
        assertEq(drip.allocatedOutstanding(), 0);
        vm.prank(owner);
        vm.expectRevert();
        drip.reclaimExpired(0, treasury);
    }

    // ---- Owner cannot touch allocated PAWN ----

    function test_ownerCanOnlyWithdrawUnallocatedAndSurplus() public {
        _publishDefault(); // 1M allocated, 0 unallocated
        vm.prank(owner);
        vm.expectRevert();
        drip.withdrawUnallocated(owner, 1);
        vm.prank(owner);
        vm.expectRevert();
        drip.withdrawSurplus(owner, 1);

        _fund(50_000 ether);
        vm.prank(owner);
        drip.withdrawUnallocated(treasury, 50_000 ether);
        assertEq(drip.unallocatedBudget(), 0);

        // A plain transfer bypassing fund() is surplus, and only that much can leave.
        vm.prank(treasury);
        pawn.transfer(address(drip), 7_000 ether);
        vm.prank(owner);
        vm.expectRevert();
        drip.withdrawSurplus(owner, 7_001 ether);
        vm.prank(owner);
        drip.withdrawSurplus(treasury, 7_000 ether);
        assertEq(pawn.balanceOf(address(drip)), 1_000_000 ether, "allocated PAWN untouched");
    }

    function test_rescueOtherTokenButNotPawn() public {
        MockWIRED other = new MockWIRED();
        other.mint(address(drip), 123 ether);
        vm.prank(owner);
        drip.rescueToken(address(other), treasury, 123 ether);
        assertEq(other.balanceOf(treasury), 123 ether);
        vm.prank(owner);
        vm.expectRevert(PawnDripDistributor.CannotRescuePawn.selector);
        drip.rescueToken(address(pawn), treasury, 1);
    }

    function test_refusesEth() public {
        vm.deal(alice, 1 ether);
        vm.prank(alice);
        (bool ok,) = address(drip).call{value: 1 ether}("");
        assertFalse(ok);
    }

    function test_secondEpochIndependent() public {
        (, bytes32[][4] memory proofs0, uint256[4] memory amounts0) = _publishDefault();
        vm.roll(block.number + 100);
        uint256[4] memory amounts1 = [uint256(10 ether), 20 ether, 30 ether, 40 ether];
        (bytes32 root1, bytes32[][4] memory proofs1) = _tree(1, amounts1);
        _fund(100 ether);
        _publish(root1, 100 ether, block.number);

        vm.warp(block.timestamp + VESTING);
        // Epoch 0 proof does not work in epoch 1 and vice versa.
        vm.expectRevert(PawnDripDistributor.InvalidProof.selector);
        drip.claim(1, alice, amounts0[0], proofs0[0]);
        drip.claim(0, alice, amounts0[0], proofs0[0]);
        drip.claim(1, alice, amounts1[0], proofs1[0]);
        assertEq(pawn.balanceOf(alice), amounts0[0] + amounts1[0]);
    }

    // ---- Fuzz ----

    function testFuzz_vestingIsLinearAndBounded(uint256 amount, uint256 elapsed) public {
        amount = bound(amount, 1, MAX_EPOCH);
        elapsed = bound(elapsed, 0, uint256(VESTING) + 180 days);
        uint256[4] memory amounts = [amount, 0, 0, 0];
        // Single meaningful leaf still needs a tree; zero leaves are never claimed.
        (bytes32 root, bytes32[][4] memory proofs) = _tree(0, amounts);
        _fund(amount);
        _publish(root, amount, block.number);
        uint256 start = block.timestamp;
        vm.warp(start + elapsed);
        uint256 expected = elapsed >= VESTING ? amount : (amount * elapsed) / VESTING;
        assertEq(drip.vestedAmount(0, amount), expected);
        assertEq(drip.claimable(0, alice, amount, proofs[0]), expected);
        if (expected > 0) {
            uint256 paid = drip.claim(0, alice, amount, proofs[0]);
            assertEq(paid, expected);
            assertLe(pawn.balanceOf(alice), amount);
        }
    }

    function testFuzz_claimsNeverExceedFundedBudget(uint256 fundAmount, uint256 epochTotal, uint256 warpBy) public {
        fundAmount = bound(fundAmount, 4, MAX_EPOCH);
        epochTotal = bound(epochTotal, 4, fundAmount);
        warpBy = bound(warpBy, 0, 300 days);
        uint256 quarter = epochTotal / 4;
        uint256[4] memory amounts = [quarter, quarter, quarter, epochTotal - 3 * quarter];
        (bytes32 root, bytes32[][4] memory proofs) = _tree(0, amounts);
        _fund(fundAmount);
        _publish(root, epochTotal, block.number);
        vm.warp(block.timestamp + warpBy);
        address[4] memory who = [alice, bob, carol, dave];
        for (uint256 i = 0; i < 4; i++) {
            if (drip.claimable(0, who[i], amounts[i], proofs[i]) > 0) {
                drip.claim(0, who[i], amounts[i], proofs[i]);
            }
        }
        assertLe(drip.totalClaimed(), epochTotal);
        assertEq(
            pawn.balanceOf(address(drip)),
            drip.unallocatedBudget() + drip.allocatedOutstanding(),
            "balance always equals accounted liabilities"
        );
    }
}
