# PAWN drip with vesting

Status: **designed and implemented, not deployed.** Nothing in this document is live, no budget
has been funded and no epoch has been published. The numbers marked as treasury decisions below
still have to be decided before any deployment.

## Why

Stakers already earn 50% of protocol fee revenue in ETH, plus an interest discount rebate in
ETH. Lenders and borrowers who do not stake get no PAWN at all. The drip pays PAWN incentives
for using the protocol — lending ETH and borrowing ETH — with two guards against immediate sell
pressure:

- allocations **vest linearly** instead of landing liquid, and
- wallets with **mature PAWN stake earn a multiplier**, so holding and staking PAWN is worth
  more than farming and dumping it.

The treasury buys PAWN (or uses PAWN it already holds) and funds a budget into
`PawnDripDistributor`. The contract never buys, mints or promises anything: it can only pay out
PAWN that is already inside it.

## How an epoch works

1. **Measure.** For an epoch window (proposed: one calendar month), compute every wallet's use
   from on-chain data across all six pools (fungible and literal-NFT):
   - `supplied` = ETH supplied, time-weighted over the window (ETH-seconds),
   - `borrowed` = ETH of open debt, time-weighted over the window (ETH-seconds).
   Positions change with interest even when nobody transacts, so the measurement samples each
   position at regular blocks (proposed: daily) rather than only at events. Wallets are
   discovered from `Deposit` and `Borrow` events, the same scan the points leaderboard uses.
2. **Weight.** `weight = supplied + borrowed`, then the staking multiplier below is applied
   using mature stake at the snapshot block. Equal weight for lending and borrowing is a
   treasury decision, not a law of nature.
3. **Allocate.** `allocation = epochBudget * weight / totalWeight`, rounded down. Dust from
   rounding stays unallocated. There is a proposed minimum allocation (below it, a wallet is
   left out and its share redistributed) so epochs do not create thousands of dust claims.
4. **Publish.** The treasury funds the budget (`fund`), then the Safe publishes the epoch
   (`publishEpoch`) with the Merkle root over `(epochId, account, amount)` leaves, the exact
   sum of the leaves as `totalAmount`, the snapshot block, vesting start and duration, and the
   claim deadline. The full allocation list, the inputs and the measurement code version are
   published with the epoch so anyone can recompute the root and check their share.
5. **Claim.** Anyone can claim for an account; PAWN always goes to that account. Claiming early
   pays only the vested part, the rest stays claimable as vesting runs. Claims are never paused
   and there is no pause switch.

### Proposed staking multiplier

Applied to the weight, based on mature stake at the snapshot block, mirroring the discount
tiers. Treasury decision; these are the proposed defaults:

| Mature PAWN staked | Multiplier |
| ---: | ---: |
| under 250,000 | 1.00x |
| 250,000 | 1.10x |
| 1,000,000 | 1.25x |
| 5,000,000 | 1.50x |
| 20,000,000 | 2.00x |

The multiplier is baked into the allocation at the snapshot. Reading stake at claim time
instead would make the epoch's true cost unknowable in advance (everyone could stake before
claiming), so the budget would have to reserve the maximum multiplier for everyone.

## Why a Merkle epoch and not on-chain accrual

The lending pools do not notify anyone when a position changes and keep no list of users, so no
contract can compute every wallet's time-weighted use. The alternatives were rejected:

- **Self-service checkpoints** (each wallet pokes its current weight into an accumulator) are
  exploitable: withdraw without checkpointing and keep earning at the old weight until someone
  pokes you, or re-deposit just before a checkpoint to look like a long-term lender.
- **Hooks in the live pools** would mean upgrading live lending accounting for an incentives
  programme. Not worth the risk.
- **Snapshot-only epochs** (one block, no time weighting) invite deposit-borrow-snapshot-exit
  farming. Time weighting over the window is what makes the drip pay for real use.

So the computation is off-chain, and the contract bounds what a wrong or dishonest root can do:

- an epoch can only allocate PAWN **already funded** in the distributor,
- one epoch can never allocate more than `maxEpochBudget`, hard-capped in code at 50M PAWN
  (5% of the fixed supply) and set far lower in practice,
- `snapshotBlock` must strictly increase, so a period cannot be published and paid twice,
- even a root whose leaves sum to more than the epoch budget cannot pay out beyond that budget,
- the owner cannot take allocated PAWN back, pause claims, or change a published epoch. Only
  unallocated budget, mistaken surplus, and what is still unclaimed after the claim deadline
  (at least 180 days after vesting ends) can come back.

What the contract cannot check is that the allocations match the formula. That is why the epoch
data must be published with each root: the check is public recomputation, and the publisher is
the Safe, not a single key. This trust assumption must be stated wherever the drip is announced.

## Treasury decisions still open

Nothing should deploy until these are decided and recorded:

1. **Monthly budget.** How much PAWN per epoch, and where it comes from: buying PAWN with fee
   revenue (competes with the 25% buyback-and-burn and the 50% staker share), buying with
   treasury ETH, or allocating PAWN the treasury already holds. Fee revenue today is minimal,
   so at current volume any meaningful budget is a treasury subsidy, not protocol earnings.
   Proposed starting point for discussion: 1M PAWN per monthly epoch (0.1% of supply), with
   `maxEpochBudget` set to 5M PAWN so one epoch can never exceed 0.5% of supply.
2. **Vesting length.** Proposed: 90 days linear, no cliff. Longer vesting means less sell
   pressure and less perceived value; the contract allows 7 to 730 days.
3. **Multiplier table.** Proposed defaults above; decide whether 2.00x at the top tier is right
   or whether it over-rewards the largest holders.
4. **Lend vs borrow weight.** Proposed 1:1. Weighting borrowing higher pays for the side that
   generates fees; weighting lending higher pays for TVL. Wash use (lend and borrow against
   yourself) earns on both sides either way and must be watched: the cost of washing is the
   interest spread and liquidation risk, the reward must stay below that cost.
5. **Minimum allocation and epoch cadence.** Proposed: monthly epochs, minimum allocation
   1,000 PAWN.
6. **Measurement sampling.** Proposed: daily position samples over the window. Finer sampling is
   fairer and heavier to recompute; the method must be fixed before the first epoch, not tuned
   after seeing who wins.

## Risks, stated plainly

- **Dilution and sell pressure.** PAWN supply is fixed at 1B and the distributor cannot mint,
  so the drip does not dilute supply. It does move PAWN from the treasury to users, and vested
  PAWN will be sold by some of them. Vesting and the staking multiplier slow that down; they do
  not remove it. If the treasury buys PAWN to fund the budget, the buy and the later sells
  roughly cancel, minus whatever recipients keep staked.
- **Paying for use that would happen anyway.** At small scale the drip mostly rewards existing
  users. That is a retention cost, and it should be judged as one.
- **Wash farming.** A wallet can lend and borrow at the same time. Time weighting plus vesting
  raise the cost, but the epoch budget must stay small enough that farming it is not the most
  profitable trade on the protocol.
- **Publisher trust.** Whoever computes the epoch can favour wallets inside one epoch's budget.
  Bounds, public data and the Safe are the mitigations; there is no on-chain proof of the
  formula. Do not announce the drip as trustless.
- **Unclaimed PAWN.** Allocations nobody claims stay locked until the claim deadline, then the
  Safe can reclaim them into the treasury. Deadlines are at least 180 days past vesting so
  nobody is squeezed.
- **Tax and accounting.** PAWN rewards may be taxable income for recipients in their
  jurisdiction. The site copy must not promise a rate, a value or a future epoch.

## Launch checklist (when the treasury decides)

1. Record the six decisions above.
2. Deploy with `script/DeployPawnDrip.s.sol` (born empty, handed to the Safe). Simulate first.
3. Safe accepts ownership. Verify `maxEpochBudget` and that the distributor holds nothing.
4. Publish the measurement method and run a dry epoch over a past window; publish the
   allocations and let anyone recompute before real PAWN is involved.
5. Treasury funds the first budget; Safe publishes the first epoch; publish the allocation file
   and set `VITE_PAWN_DRIP` plus `VITE_PAWN_DRIP_ALLOCATIONS_URL` in the app.
6. Announce with the trust assumption and the vesting terms stated, no promised rate.

## Frontend

Behind `VITE_PAWN_DRIP` (distributor address). Without it, nothing renders. With it, the Points
page shows the funded budget, what is allocated and claimed, and — when
`VITE_PAWN_DRIP_ALLOCATIONS_URL` points at the published allocation file — the connected
wallet's allocations, vested and claimable amounts read from the contract, and a claim button.
The allocation file format is defined in `app/src/lib/pawnDrip.ts`. If no allocation file is
configured, the page says so instead of inventing amounts.
