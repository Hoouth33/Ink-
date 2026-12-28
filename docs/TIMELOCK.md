# Timelock and emergency guardian

## Why

The partners' Safe (3 of 3) owns the lending contracts and could, in one transaction, upgrade
them, swap the oracle or liquidator, or change risk parameters on open positions. Users had to
trust that it never would, and had no warning if it did. This change puts a public 48 hour delay
between deciding an admin action and executing it, while keeping emergency pausing instant.

## Design

- An OpenZeppelin `TimelockController` with a **48 hour** minimum delay owns the six lending
  contracts: both pools, both collateral vaults, both oracles.
- The Safe is the sole **proposer**, **executor** and **canceller**. Scheduling, executing and
  cancelling still need all three Safe signatures; the timelock adds the public delay on top.
- The timelock **administers itself** (`admin = address(0)` at deploy). Changing the delay or
  the roles is itself an operation that must be scheduled and wait 48 hours. Nobody can shorten
  the delay in one step.
- **Emergency pause does not wait.** Each collateral vault gets a `guardian` (the Safe) that can
  only call `setBorrowPaused` and `setCollateralPaused`, instantly, in both directions. The
  guardian cannot change parameters, oracle, liquidator, itself, ownership, or upgrade; the
  tests prove each of those reverts. Changing the guardian is owner-only, so after the handover
  it is a 48 hour operation.
- The pool has no pause of its own and needs no guardian: stopping new deposits is
  `setDepositCap(0)`, an admin action that can wait, because borrowing is what creates risk and
  the guardian stops that instantly. Repaying, withdrawing and liquidating are never pausable.
  The oracle's `poke()` is permissionless, so it needs no guardian either.
- **The PAWN staking vault stays owned by the Safe directly.** Its owner cannot take staked
  PAWN, earned rewards or credited rebates, and cannot upgrade it, so the timelock would buy
  little; delaying `fundRebates`/`fundRewards` by 48 hours would hurt weekly settlement.

### Storage safety of the guardian upgrade

`guardian` is appended after every pre-existing variable in `InkVaultCollateral`. It packs into
the free bytes of the `collateralPaused` slot (slot 13, offset 1), so no existing variable moves
and a live proxy keeps its state across the upgrade. `test_upgrade_preservesStateAndGuardianSlotStartsEmpty`
proves state, ownership and the raw slot survive an upgrade, and that setting the guardian does
not disturb `collateralPaused`. Both markets share this implementation layout; each market still
needs its own implementation deployed with its own token, and `_authorizeUpgrade` refuses an
implementation made for the other token.

## Activation sequence

Do these in order. Verify on-chain after every step before signing the next one. Nothing here
is automated on purpose: each signature is a checkpoint.

1. **Deploy the timelock.** Simulate, then broadcast `contracts/script/DeployTimelock.s.sol`
   with `SAFE` set to the partners' Safe. It refuses a Safe with a threshold below 2 and a
   delay below 48 hours. Verify: `getMinDelay()` is 172800, the Safe holds proposer, executor
   and canceller roles, and `DEFAULT_ADMIN_ROLE` is held only by the timelock itself.
2. **Upgrade both collateral vaults** to the guardian implementation (one implementation per
   market token). While the Safe still owns the vaults this is a normal Safe transaction:
   `upgradeToAndCall(newImplementation, "")`. Verify after each upgrade: owner, pool, oracle,
   liquidator, caps, LTV parameters, pause flags and `totalCollateral` are unchanged, and
   `guardian()` is the zero address.
3. **Set the guardian.** Safe calls `setGuardian(safe)` on both vaults. Verify `guardian()` on
   both, then run the pause test: guardian pauses borrowing, a borrow attempt reverts, guardian
   unpauses. Do this while the Safe still owns everything, so a mistake is still cheap to fix.
4. **Hand over ownership, one contract at a time.** For each of the six contracts:
   a. Safe calls `transferOwnership(timelock)`. The contract is Ownable2Step, so nothing changes
      yet; verify `pendingOwner()` is the timelock and `owner()` is still the Safe.
   b. Safe schedules `acceptOwnership()` on that contract through the timelock
      (`schedule(target, 0, acceptOwnershipCalldata, bytes32(0), salt, 172800)`), with a unique
      salt per contract.
   c. Wait 48 hours. During the wait the Safe still owns the contract and can cancel the
      scheduled acceptance, or transfer ownership elsewhere, if anything looks wrong. This is
      the egg-and-chicken answer: the timelock never needs power before it owns anything, and
      the Safe never loses power before the delay has run.
   d. Safe executes the scheduled acceptance through the timelock. Verify `owner()` is the
      timelock and `pendingOwner()` is zero.
   Order inside the six does not matter for safety, but do one contract end to end first (an
   oracle is a good pilot: its admin surface is smallest) and only then batch the rest.
5. **Prove the delay end to end.** Schedule a harmless operation, for example re-setting a
   parameter to its current value, confirm executing early reverts, wait, execute, and confirm
   the event. Also confirm a direct admin call from the Safe now reverts, and the guardian
   pause test from step 3 still passes instantly.
6. **Announce.** Publish the timelock address and the 48 hour policy before relying on it, so
   users know where to watch scheduled operations.

## Day to day operations

- **Schedule:** Safe signs `timelock.schedule(target, value, data, predecessor, salt, delay)`
  with `delay >= 172800` and a fresh salt. The operation id and its ready time are public from
  the `CallScheduled` event; anyone can decode what will happen.
- **Execute:** after the ready time, Safe signs `timelock.execute(...)` with the same arguments.
  There is no expiry in this timelock version, so a scheduled operation stays executable until
  executed or cancelled; cancel stale operations instead of leaving them armed.
- **Cancel:** Safe signs `timelock.cancel(operationId)` any time before execution. Cancelling
  is instant; only execution waits.
- **Batch:** `scheduleBatch`/`executeBatch` for multi-call changes, same delay rules.
- Parameter changes on open positions keep the warnings in `docs/RUNBOOK.md` (for example,
  lowering the liquidation limit liquidates at once). The delay is the announcement window; use
  it as one.

## Emergencies

- **Suspected bug or exploit:** guardian pauses borrowing and collateral on both vaults
  instantly. Repaying, withdrawing, unstaking and liquidations keep working. Then schedule the
  fix (upgrade or parameter change) through the timelock; users get 48 hours of visibility
  while the protocol is already paused. If 48 hours is genuinely too slow for a fix, the honest
  options are to stay paused or to accept the delay; there is deliberately no bypass.
- **Guardian key problem:** the guardian is the Safe itself, so it inherits the Safe's 3 of 3
  threshold. If a Safe owner key leaks, replace that owner in the Safe first; rotating the
  guardian afterwards is a scheduled operation.
- **Safe compromised:** a compromised Safe can schedule a malicious operation and can pause, but
  cannot execute anything for 48 hours, and the operation is public. That window is for users
  to withdraw and repay. It is the main protection this design buys, and it only works if
  someone watches `CallScheduled` events; set up alerting on the timelock address.

## Rollback and contingencies

- **Before step 4d for a contract:** everything is reversible by the Safe alone. Cancel the
  scheduled acceptance, or call `transferOwnership` again to clear the pending owner. The
  guardian upgrade is also inert if the guardian is set back to the zero address.
- **After handover:** there is no instant rollback, by design. Returning ownership to the Safe
  is itself a scheduled operation (`transferOwnership(safe)` on the contract, scheduled through
  the timelock, then the Safe accepts after the delay). Plan for the 48 hours.
- **A scheduled operation is wrong:** cancel it. Cancelling needs the Safe and is instant.
- **Timelock deployed with wrong roles or delay:** do not hand anything over. Deploy a fresh
  timelock and restart from step 1; an empty timelock owns nothing and costs only gas.
- **Upgrade step goes wrong:** the vaults refuse implementations for the other token, and the
  layout change is append-only, but if verification after step 2 shows any state difference,
  stop, keep borrowing paused via the Safe (still owner at that point), and do not proceed to
  the handover until it is understood.
