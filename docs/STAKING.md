# PAWN staking and the interest discount

PAWN is at the centre of Inkpawn. It is Inkpawn's own token on Ink mainnet:
`0xf5a34B640d5Ec57B96bf947Fd638899A1256e798`. Staking it is how holders share in what the
protocol earns and pay less to borrow.

**Staking is live** since 2026-12-28. The staking vault is
`0x45fa4BF960724f06D9b9A08C6494c204b26b4C54` on Ink mainnet, owned by the partners' Safe, and the
site reads it through `VITE_PAWN_STAKING`. Stake only through the site; never send PAWN to the
token address or to any other address claiming to be the staking vault.

## What PAWN is for

1. **Earn from protocol fees.** Half of protocol fee revenue goes to stakers. The owner deposits
   ETH fee revenue with `fundRewards()`; it is shared pro rata by the PAWN staked at that moment
   and claimed with `claimRewards()`. There is no promised rate: stakers earn only what is
   actually deposited.
2. **Pay less interest.** Staking cuts the interest on a loan in both markets (WIRED and
   QUOTRON), from 3% off at 250,000 PAWN staked to 15% off at 20,000,000 PAWN, paid as a rebate.
   See "How the rebate is paid" below.
3. **Buyback and burn.** A quarter of protocol fee revenue goes to buying PAWN back and burning
   it, executed by the Safe. The remaining quarter goes to reserve and liquidity. See "Fee
   revenue split" below.

## Possible future uses

PAWN may also be used for governance over protocol parameters and new markets, priority access
when new markets launch, keeper and liquidation incentives, and discounts on future Inkpawn
products. These are possibilities being explored, not promises: none of them is live, and none
comes with a guaranteed return or a date. Any of them would be designed, documented and
announced before it took effect.

## Parameters

| Mature PAWN staked | Discount on the interest |
| --- | ---: |
| 250,000 | 3% |
| 1,000,000 | 5% |
| 5,000,000 | 10% |
| 20,000,000 | 15% |

- A stake counts toward the tier only after a **12 hour activation delay**. Topping up restarts
  the delay for the new part only; the part that already matured keeps counting.
- Requesting an unstake ends the discount and the rewards for that amount **at once**. The PAWN
  can be withdrawn after a **3 day cooldown**. Cancelling an unstake puts the PAWN back into the
  activation delay.
- The discount is on the **interest only**, never the principal, and only for interest that
  accrues while the stake is mature and maintained.
- The owner (the partners' Safe) can adjust the tiers, but thresholds and discounts must stay in
  increasing order and no discount can pass the hard ceiling of **20%** in the contract.
- The contract is **not upgradeable**. The owner can pause new stakes, but unstaking, withdrawing
  and claiming are never paused, and the owner cannot take staked PAWN, earned rewards or
  credited rebates. Only ETH above every accounted liability can be withdrawn as surplus.

## How the rebate is paid, and who funds it

The lending pools charge every borrower one global rate (a single borrow index per pool), so a
per-borrower rate would mean rewriting live pool accounting. This design does not touch the
pools at all:

- The borrower pays the full pool rate. **Lender yield is never reduced by a discount.**
- The discount comes back as an ETH rebate, credited in the staking vault and claimed with
  `claimRebate()`.
- Rebates are paid only from a reserve the owner funds with **protocol fee revenue**
  (`fundRebates()`). A credit can never exceed the funded reserve, and each credit is capped by
  `maxRebatePerCredit` (0.05 ETH at launch, hard ceiling 1 ETH).
- The pool reserve (15% of the interest) is **not** a funding source. It is the first-loss
  buffer that protects lenders when a liquidation does not cover a loan, and it stays untouched.

### Calculating a rebate for a period

Rebates are settled per accounting period (one week is a sensible start), separately per market.
For each borrower, the operator (the Safe, or a keeper key the Safe sets with
`setRebateOperator`) computes:

```
rebate = sum over segments of discountBps(segment) / 10,000 * interest accrued in the segment
```

- Segments are cut at every event that changes the borrower's debt or tier: `Borrow`, `Repay`,
  `WriteOff` and liquidation on the pool side; `Staked`, `UnstakeRequested`, `UnstakeCancelled`
  and `TierSet` on the staking side, plus the moment a maturing stake passes its 12 hour delay.
- Interest accrued in a segment is the growth of the borrower's debt from the pool borrow index
  alone: `scaledDebt * (indexEnd - indexStart) / 1e18`, with the scaled debt held constant inside
  the segment. The index at a block is read from the pool (`borrowIndex`, after `accrue()`), so
  the calculation needs an archive-capable RPC or an indexer that records the index at each event.
- A rebate is credited only for interest the borrower has actually repaid. Interest that is
  still owed, or that was written off after a liquidation, earns no rebate: the protocol must
  never pay a discount on interest it never collected. In practice the operator credits a period
  after the repayments for that period have landed, and carries any unpaid remainder forward.
- The period identifier passed to `creditRebate` is a hash of the market pool address and the
  period end block. Each account can be credited at most once per period on-chain, so re-running
  a settlement cannot pay anyone twice.
- If the funded reserve cannot cover a period in full, credits are scaled down pro rata or the
  remainder is carried to the next period. The shortfall is never taken from lenders or from the
  pool reserve.

This makes the operator a trusted role within hard bounds: it can only credit from ETH the Safe
already funded for rebates, at most `maxRebatePerCredit` per account per period, and every credit
is an on-chain event anyone can check against the formula above. Removing that trust would need
per-borrower interest accounting in the pools, which is a separate, audited change.

## Fee revenue split (policy)

Protocol fee revenue (for example PAWN trading fees) is split by policy, executed by the Safe:

- **50% to stakers**, deposited with `fundRewards()`.
- **25% to buyback and burn** of PAWN. This is a Safe operation, not automated in this contract.
- **25% to reserve and liquidity**, for example seeding the lending pools.

Rebate funding comes out of the same fee revenue before the split, sized to the rebates owed for
the period. The split is policy, not code: the contract only guarantees that rewards and rebates
are paid from ETH actually deposited for them.

## Launch checklist (done 2026-12-28)

Staking went live on 2026-12-28: the vault was deployed paused, the Safe accepted ownership,
funded the first rebate reserve, `VITE_PAWN_STAKING` was set, and staking was unpaused. The
checklist below is kept as the record of how it was launched and as the template for any future
redeployment.

1. Review and merge the staking pull request. An external audit is recommended before real PAWN
   is staked; the existing contracts have not been externally audited either.
2. Simulate, then deploy with a hardware wallet or keystore (see
   `contracts/script/DeployPawnStaking.s.sol`). Staking starts paused.
3. The Safe calls `acceptOwnership()`, checks the tiers and the PAWN address on-chain, then calls
   `setStakingPaused(false)`.
4. The Safe sets the rebate operator key if a keeper will settle rebates, and funds the first
   rebate reserve with fee revenue.
5. Set `VITE_PAWN_STAKING` to the vault address, rebuild the app, and check the stake page reads
   the right contract before announcing anything.
6. Announce the tiers, the 12 hour activation, the 3 day cooldown and the weekly rebate
   settlement, so nobody stakes expecting an instant discount.
