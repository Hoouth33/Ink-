// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {BaseTest} from "./Base.t.sol";
import {InkVaultPool} from "../src/InkVaultPool.sol";

/// @title Reentrancy attack regression (TeslaDreams third-pass verification)
/// @notice Deploys a genuinely malicious lender that re-enters the pool from its ETH-receive hook during a
/// withdrawal, and asserts the transient reentrancy guard blocks every nested call — the attacker extracts
/// exactly its fair assets and nothing more. A Critical reentrancy drain would make `reentered` true or let
/// the attacker leave with more ETH than it deposited.
contract ReentrancyAttackTest is BaseTest {
    function test_malicious_receiver_cannot_reenter_pool() public {
        // Seed the pool with other lenders' liquidity (what an attacker would try to drain).
        lend(20 ether);

        Attacker atk = new Attacker(pool);
        vm.deal(address(atk), 5 ether);

        uint256 before = address(atk).balance;
        uint256 got = atk.run(5 ether);

        assertFalse(atk.reentered(), "reentrancy guard must block every nested pool call");
        // Attacker ends with no more ETH than it started with (no drain of others' deposits).
        assertLe(address(atk).balance, before, "attacker gained nothing from reentry");
        assertLe(got, 5 ether, "withdrawal returned at most what was deposited");
    }
}

contract Attacker {
    InkVaultPool public pool;
    bool public reentered;
    uint256 private hops;

    constructor(InkVaultPool p) {
        pool = p;
    }

    function run(uint256 amount) external returns (uint256) {
        uint256 shares = pool.deposit{value: amount}();
        return pool.withdraw(shares, payable(address(this)));
    }

    // Fires while the pool is mid-withdrawal (nonReentrant held). Every nested call must revert.
    receive() external payable {
        if (hops++ > 0) return; // attempt the attack once
        try pool.deposit{value: 0.1 ether}() returns (uint256) {
            reentered = true; // reaching here would mean the guard failed
        } catch {}
        try pool.withdraw(1, payable(address(this))) returns (uint256) {
            reentered = true;
        } catch {}
    }
}
