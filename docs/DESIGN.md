# InkVault MVP design

InkVault lets WIRED holders borrow ETH against their WIRED, funded by ETH lenders. The MVP launches on Ink mainnet with WIRED only, a small global debt cap and borrowing open to everyone. QUOTRON has a second, separate pool: see below. PAWN, Inkpawn's own token, sits at the centre of the protocol: staking it shares protocol fee revenue and cuts loan interest. Staking is live since 2026-12-28; see `docs/STAKING.md`.

## Collateral: the WIRED ERC20, not the NFT

WIRED is a Chimera 404 asset: an ERC20 (`0xC7d2…006c`) paired with an ERC721 collection (`0x7c70…FC6c`). 1 token (1e18) = 1 NFT. See `docs/CHIMERA_NOTES.md`.

- The MVP takes the **ERC20 side** as collateral. Any amount, fractions included.
- A holder whose WIRED shows as an unactivated NFT just moves the tokens: the NFT dissolves on transfer, and a new one mints (possibly with different artwork, drawn from the reveal queue) when tokens come back. The frontend must warn about this.
- Activated ("earning") NFTs (817 of 999) are out of scope for the MVP. Their transfers go through a Limit Break transfer validator and they earn WETH rewards.
- Every InkVault contract that holds WIRED calls `WIRED.setSkipNFT(true)` in its constructor or initializer.

## Contracts

| Contract | Session | Role |
| --- | --- | --- |
| `InkVaultPool` | A | Lenders' ETH, debt accounting with interest, reserve |
| `InkVaultCollateral` | A | WIRED collateral, LTV, caps, whitelist, pause, liquidation flow |
| `InkVaultOracle` | B | Own TWAP of the v4 pool spot price, circuit breaker |
| `InkVaultLiquidator` | B | Sells WIRED for WETH on the v4 pool |
| `PawnStakingVault` | — | PAWN staking: fee revenue share and interest discount rebate. Not deployed yet; see `docs/STAKING.md` |

Admin of every contract: an `Ownable2Step` owner, set to the partners' Safe after deploy. Pool and Vault are UUPS upgradeable (OpenZeppelin v5). Oracle, Liquidator and the staking vault are plain contracts; the Vault has admin setters to swap the oracle and liquidator.

## Flows

1. **Lend:** `pool.deposit{value}` → shares, up to the pool's `depositCap`. `pool.withdraw(shares, to)`.
2. **Borrow:** `WIRED.approve(vault)` → `vault.depositCollateral(x)` → `vault.borrow(y)` → vault calls `pool.borrowFor(borrower, y, borrower)`.
3. **Repay:** `pool.repayFor{value}(borrower)`. Never paused.
4. **Withdraw collateral:** `vault.withdrawCollateral(x, to)` if LTV stays ≤ max LTV and the oracle is safe.
5. **Liquidate:** anyone calls `vault.liquidate(borrower, minWethOut)` when LTV > liquidation LTV at the liquidation price (see Pricing). Vault sends all the borrower's WIRED to the liquidator, which sells it on the pool and returns WETH to the vault. The sale must bring at least `minSaleBps` of the collateral's value. Vault repays the debt (`pool.repayWithWETH`), pays the caller `liquidationRewardBps` of the debt repaid, sends any surplus to the borrower as ETH, and writes off any shortfall (`pool.writeOff`).
6. **Partial liquidation:** if a crash leaves the spot far below the TWAP, a full sale cannot clear its floor and step 5 reverts until the average catches down. Anyone can instead call `vault.liquidatePartial(borrower, minWethOut)`, which sells one tranche of at most `partialCloseBps` of the collateral (hard-capped at half) at a lower floor, `partialMinSaleBps` of the tranche's TWAP value (hard floor 25%, and never above `minSaleBps`), then settles exactly as step 5. The remaining collateral and debt stay in place, one tranche per position per `partialCooldown` (10 minutes to 7 days). A remainder worth less than the minimum loan closes the position out instead of being stranded; debt is written off only when no collateral remains. Partial liquidations are disabled while `partialCloseBps == 0`: a fresh deployment starts at 50% / 40% / 30 minutes, but a live vault that upgrades to this code starts disabled and the owner (the timelock) must enable them explicitly. The keeper tries a full liquidation first and falls back to a tranche.

## Pricing

The WIRED/WETH pool is Uniswap v4 with `ChimeraHook404`. It has no TWAP and is the only liquid market, so `InkVaultOracle` records the pool's spot price on `poke()` (keeper bot every minute, plus the vault opportunistically) and computes a time-weighted average over 30 minutes.

- Price used for lending = `min(spot, twap)`, minus the hook's 3% fee.
- Circuit breaker: if spot and twap differ by more than 15%, the last observation is older than 10 minutes, or the last 30 minutes have a gap of more than 10 minutes between observations, `safe = false`. New borrows and collateral withdrawals stop; repayments, deposits and liquidations continue.
- Price used for liquidations = `twap`, minus the hook fee but at most 3%, because the pool's creator can raise that fee to 10% at any moment. The live spot plays no part.
- `safe` is also false when the pool's active liquidity falls below half of what it was at deployment (`minLiquidity`, the owner can change it): a price means little if the collateral cannot be sold.
- Each recorded observation stays within 10% of the previous one, up or down.

### Why a gap in the observations stops everything for 30 minutes

The TWAP carries the last observation forward. If nobody pokes for 34 minutes, that one old value fills the whole window. An attacker could record -10% four times, wait, and then push the spot down: on the fork this liquidated 7 healthy borrowers for 1.45 ETH of profit. A gap now restarts the 30-minute window. An attacker who also pays to avoid gaps loses about 1.1 ETH on the same attack (`LiquidationAttack.t.sol`), but can still liquidate people, so the keeper must stay up and a second one is worth running.

### Why liquidations do not use the lending price

Anyone can push the spot down inside one transaction. With `min(spot, twap)`, dumping 7 WIRED, liquidating every healthy borrower and buying back returned about 4.7 ETH of profit; dumping 20 also left lenders with 0.69 ETH of bad debt (measured on the fork). With the TWAP the same attack liquidates nobody and only costs the attacker fees.

`max(spot, twap)` also stops that attack, but lets a borrower who should be liquidated buy WIRED to lift the spot and make liquidations revert (an external review did it with 2 ETH on a fork). With the TWAP alone, neither a dump nor a pump inside one transaction matters.

Trade-offs:

- After a real crash, liquidation waits for the TWAP. On the fork, positions became liquidatable about 30 minutes after a 7 WIRED dump. After a 20 WIRED dump (spot falls to 0.64 ETH) all 7 positions were liquidated within 33 minutes, and lenders lost 0.69 of the 4.9 ETH lent. The caps bound the total loss.
- After a gap of more than 10 minutes, borrowing and liquidations revert until there are 30 minutes of observations without one. The keeper must keep running.
- Within the 70% sale floor, the caller of a valid liquidation can sandwich the sale and take part of the borrower's surplus (up to about 0.55 ETH over 5 positions in a fork test; lenders lost nothing). A floor of 80% blocked legitimate liquidations after a 7 WIRED crash, so it stays at 70%.
- If the price falls and recovers, the TWAP lags behind, so a position can be liquidated shortly after the spot is back up.
- Someone who holds the price down for around 30 minutes, against arbitrage, can still trigger liquidations. See the next section.
- The sale floor also holds back a full liquidation while the spot is far below the TWAP, or when the position is so large that its own sale moves the price over ~30%. Someone can cause this on purpose by dumping about 10 WIRED before each liquidation, paying the 3% fee both ways every time. Partial liquidations (step 6 above) are the mitigation: one bounded tranche at a lower floor clears in a crash instead of waiting for the TWAP, and the tranche cap plus cooldown bound what a caller who manufactured the dip can extract from one position before the price, the borrower or another liquidator reacts. They are not a reason to raise the caps: the hold attack below is unchanged, and a partial tranche is one more sale into a held-down market, so re-run `HoldAttack.t.sol` before raising caps or loosening the tranche parameters.

### Holding the price down: why the launch cap is 0.7 ETH

The TWAP stops moves inside one transaction, not a real one. Someone can sell about 8 WIRED, wait about 30 minutes while the honest keeper records the low price, liquidate everybody into the bottom of the pool, and buy the WIRED back cheaper. The keeper cannot prevent it. Measured on the fork with nobody buying the dip (`HoldAttack.t.sol`), 8 to 30 WIRED dumped:

| Total debt | Attacker's result | Lenders' worst loss |
| --- | --- | --- |
| 4.9 ETH | +3.8 to +7.1 ETH | 2.0 ETH |
| 1.4 ETH | +0.7 to +0.9 ETH | 0.5 ETH |
| 0.7 ETH | -0.09 to -0.57 ETH | 0.25 ETH |

What protects lenders and borrowers is therefore that the prize stays below the cost, about 3% of the dump each way. `DeployAll.s.sol` and the Safe batch set the total debt cap to 0.7 ETH and the deposit cap to 2 ETH. With the price already down and the loan at 45% LTV, the attack only just loses, so **do not raise the cap** without a new design (partial liquidations now exist but are unproven against this attack, and there is still no limit on WIRED sold per hour) or a much deeper WIRED market, and a new run of `HoldAttack.t.sol`. A lower max LTV does not help: more WIRED is sold per ETH of debt. 

The exception is the pool's creator, who can lower the hook fee to 1% first: at today's price they would make about 0.7 ETH even with the launch cap, taken from the borrower. The WIRED team can already replace the token contract, so using WIRED as collateral means trusting them either way.

The same cap limits the opposite attack, holding a pump for 45 minutes and borrowing against the inflated price, to 0.7 ETH.

## Default parameters (partners to approve)

| Parameter | Default | Why |
| --- | --- | --- |
| Max LTV to borrow | 35% | WIRED moved +34% in 24h and −8% in 1h |
| Liquidation LTV | 50% | Room for a ~30% drop before liquidation |
| Liquidation reward | 5% of debt, paid only from proceeds left after lenders are repaid in full | Pays the caller's gas and risk without lenders funding it in a shortfall |
| Minimum sale result | 70% of value at the liquidation price | Stops a caller from sandwiching the sale |
| Partial liquidation | Fresh deploy: 50% tranche, 40% floor, 30m cooldown. Live vaults: disabled until the timelock enables it | Clears part of a position in a crash the full-sale floor blocks; tranche cap and cooldown bound sandwich extraction |
| Pool deposit cap | 2 ETH at launch (contract default 10) | Limits what lenders can lose |
| Who pays for a bad loan | The protocol's reserves first, then the lenders | Its 15% of the interest is the first loss |
| Global debt cap | 0.7 ETH at launch (contract default 5) | Keeps attacks unprofitable (see above) |
| Per-wallet debt cap | 0.7 ETH | Spreads risk across borrowers. One person can use several wallets, so the global cap is the real limit |
| Minimum loan | 0.01 ETH | Keeps every loan worth liquidating; fixed in the contract |
| Longest gap between observations | 10 minutes | See above; the owner can set 5 to 30 minutes, but never more than a third of the TWAP window |
| Reserve factor | 15% of interest | Protocol revenue |
| Interest curve | 2% base, 20% at 80% utilization, 100% at 100% | Keeps cash for withdrawals |
| Whitelist | Off at launch | The contract starts with it on; the deploy script turns it off with `PUBLIC_BORROWING=true`. The Safe can turn it back on |

## Measured on the fork (block 64222598)

- Spot: 2.4228 ETH per WIRED.
- Selling 1 WIRED returns 2.2710 ETH (−6.3%: 3% hook fee + ~3.4% impact).
- Selling the next 5 returns 1.878 ETH each on average. All 6 together lose ~20% versus spot.
- With 5 ETH of debt at 35% LTV, about 6 WIRED back the whole book. After a 30% drop to the 50% liquidation point, a full sale still covers the debt.

## QUOTRON: a second, separate pool

QUOTRON has its own pool, vault, oracle and liquidator (`DeployQuotron.s.sol`), so a loss there never reaches the WIRED lenders. The vault and the oracle inherit the WIRED contracts and only replace how NFTs are skipped (`setSelfExempt`) and which market is read. The liquidator is new, because this market pays native ETH.

| | WIRED | QUOTRON |
| --- | --- | --- |
| Market | Uniswap v4, WETH | Calamari (a Uniswap v4 fork), native ETH |
| Hook fee | 3%, the creator can change it | 3%, fixed for good; plus a 0.1% protocol fee |
| Token contract | Upgradeable by its team | Fixed, but its owner can pause transfers |
| Market liquidity | Cannot be withdrawn | **All of it belongs to the team, which can withdraw it at any time** |

The last two are trust in one key (`0x7171…7866`), accepted by the partners on the team's word. Nothing in our contracts can prevent them. If the token is paused, new loans stop, repaying works, and collateral is stuck until it is unpaused. If the liquidity is withdrawn, new loans stop and open loans can no longer be liquidated, so lenders depend on borrowers repaying (`QuotronMarket.t.sol`, `test_pause` and `test_teamCanRemoveTheMarket`). `renouncePause()` and a timelock or lock on `QuotronLiquidityManager` would remove these risks.

Launch limits are the same as WIRED: 0.7 ETH of debt and 2 ETH of deposits. With nobody buying the dip, holding the price down against 0.7 ETH of loans loses about 0.2 ETH when they are opened at the maximum and 0.09 ETH at 45% LTV; against 1 ETH it makes 0.06 ETH and against 2 ETH 1.6 ETH (`QuotronAttacks.t.sol`). Loans already within a few percent of liquidation can be tipped over for a small gain, about 0.02 ETH at 49.5% LTV.

Lending stops when a tenth of the team's full-range liquidity leaves, because the attack on the cap pays once about 30% is gone. Only that position counts: the same money in a narrow range looks like more liquidity but leaves nothing to sell into below it. Loans that are already open stay exposed. Prices recorded during a pause do not count, so lending and liquidations wait 30 minutes after it ends. The oracle only learns of a pause from a price recorded during it. One shorter than 10 minutes that nobody recorded goes unnoticed: the keeper records every minute, and the market was frozen meanwhile, so the price is still the last real one.

Before signing any upgrade, read `WIRED()` on the new vault implementation: both vaults have the same layout, and the wrong one would point at the other token.

One keeper process serves both pools from one wallet.

## SIPHON: a proposed third pool, priced through HKT

SIPHON only trades against HKT, so its market crosses two Hookit pools (SIPHON -> HKT -> ETH),
pays two hook fees (3.97% combined), and inherits both hooks' rules: a max swap of 1% of supply,
which forces a per-wallet collateral cap so a whole position stays sellable, and one swap per
block on the HKT pool, which a liquidation may have to retry around. It has its own pool, vault,
oracle and liquidator (`DeploySiphon.s.sol`), tighter proposed caps than WIRED/QUOTRON, and is
not deployed. Verified facts, design, parameters, risks and the launch checklist:
`docs/SIPHON.md`.

## PAWN staking: fee share and interest discount

PAWN (`0xf5a34B640d5Ec57B96bf947Fd638899A1256e798`) is at the centre of Inkpawn. Staking it in
`PawnStakingVault` gives holders a share of protocol fee revenue paid in ETH and a discount on
loan interest in both markets. **Staking is live** since 2026-12-28 in the vault
`0x45fa4BF960724f06D9b9A08C6494c204b26b4C54`, owned by the partners' Safe. Full design and rebate
calculation: `docs/STAKING.md`. Admin actions on the lending contracts are moving behind a 48
hour timelock with a pause-only guardian: `docs/TIMELOCK.md`.

- Tiers: 250,000 PAWN staked takes 3% off the interest, 1,000,000 takes 5%, 5,000,000 takes
  10%, 20,000,000 takes 15%. A stake counts toward the tier after a 12 hour activation delay;
  requesting an unstake ends the discount and rewards at once, and the PAWN is withdrawable
  after a 3 day cooldown.
- The pools charge one global rate, so the discount is paid as an ETH **rebate** funded by
  protocol fee revenue, settled per period on interest actually repaid. Lender yield is never
  reduced, and the pool reserve (15% of the interest, the first-loss buffer) is never spent on
  discounts or rewards.
- Fee revenue split by policy, executed by the Safe: 50% to stakers, 25% to buyback and burn
  of PAWN, 25% to reserve and liquidity. Rebate funding comes out of fee revenue before the
  split. Rewards have no promised rate: stakers earn only fee revenue actually deposited.
- Possible future uses — governance over parameters and new markets, priority access for new
  market launches, keeper and liquidation incentives, discounts on future products — are
  possibilities being explored, not promises, and none is live.

## Hook constraints the liquidator must respect

- Exact-input swaps only (`amountSpecified < 0`).
- No partial fills: the whole input must be consumed, so `sqrtPriceLimitX96` must not stop the swap early.
- The executed price must stay inside the full-range ticks.
- Fee of 3% is taken from the WETH output.
