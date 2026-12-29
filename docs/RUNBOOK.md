# Runbook

What to do when launching, changing or rescuing InkVault. "Safe" is the partners' wallet, which needs all three signatures.

## Launch

1. Broadcast the deploy script once. If it stops half way, do not run it again: see "Partial deployment".
2. Run `node script/launch-files.mjs` in `contracts/`. For QUOTRON, pass the `DeployQuotron.s.sol` broadcast file.
3. Start the keeper with `launch/keeper.env` plus the key. Never use the deploy wallet again for anything.
4. In the Safe, sign `safe-1-accept.json`. The deploy key loses all power; nothing opens yet.
5. In `contracts/script/keeper/`, run `node launch-check.mjs ../../launch/check.json`. It compares every address, owner, limit and setting with what was deployed, and checks that the deploy wallet has sent nothing since.
   - `DO NOT sign`: stop. If the deploy wallet was used, abandon these contracts and deploy again from a new wallet.
   - `wait for the price`: let the keeper run for 30 minutes and repeat.
6. Publish the site with `launch/app.env`.
7. Only when the check passes, sign `safe-2-open.json`.
8. Test with a small amount: lend, borrow, repay, take out.

**Partial deployment.** Nothing is open and no money is at risk. Deploy everything again; ignore the old contracts.

## Emergencies

| What happened | Do this first | Then |
| --- | --- | --- |
| A bug is suspected | `vault.setBorrowPaused(true)`, `vault.setCollateralPaused(true)`, `pool.setDepositCap(0)` | Repaying, taking ETH out and liquidations keep working. Fix, test, upgrade |
| The token is paused by its team | `pool.setDepositCap(0)` | New loans stop by themselves. Repaying works. Wait, and tell users their collateral is stuck |
| The market lost its liquidity | `pool.setDepositCap(0)` | Loans cannot be liquidated. Ask borrowers to repay. See "Loan without a market" |
| The keeper stopped for 10 minutes or more | Restart it | Loans and liquidations return after 30 minutes of prices |
| The keeper reports liquidations that fail | Read the reason in the log | If the sale is under the floor, the keeper falls back to a partial tranche where enabled; if that also fails, wait for the average price to follow, or lower `minSaleBps` for a moment through the timelock |
| The keeper key leaked | Move its ETH, start it with a new wallet | It has no power over the contracts |
| A Safe owner's key leaked | Replace that owner in the Safe | The other two can sign the replacement only together with the third: act before the key is lost |

**Loan without a market.** Once a loan is over the limit, it can be written off so that lenders share the loss in the open: a small liquidator contract that takes the collateral and pays nothing, plus `setMinSaleBps(0)`. It is not written yet. Write and test it on a fork before using it, and restore both settings afterwards.

**After a total loss** do not reopen the same pool to new lenders. Deploy a new one.

## Changing settings with loans open

- **Liquidation limit (`setLtvParams`)**: lowering it liquidates loans above the new limit at once, and sells all their collateral. Pause borrowing, announce it, wait, then lower it.
- **Oracle**: deploy the new one, point the keeper at it and let it record prices for 30 minutes, then call `setOracle`, then update the site. Between the last two the site still lets people repay, add collateral and take ETH out.
- **TWAP window**: raising it stops loans and liquidations until the longer window is covered.
- **Total debt cap**: it is what makes attacks unprofitable. Do not raise it without the measurements in DESIGN.md.
- **Upgrades**: test on a fork with the live state first. The contracts refuse an implementation, oracle or liquidator made for another token.

## PAWN staking

Staking is live since 2026-12-28. The vault is `0x45fa4BF960724f06D9b9A08C6494c204b26b4C54`,
owned by the Safe, and the app reads it through `VITE_PAWN_STAKING` (also committed in
`app/vercel.json`, so a redeploy from the repo keeps staking wired). The launch checklist in
`docs/STAKING.md` is the record of how it went live.

- **Fee revenue split (policy, executed by the Safe):** 50% to stakers via `fundRewards()`,
  25% to buyback and burn of PAWN, 25% to reserve and liquidity. Rebate funding comes out of
  fee revenue before the split. Never fund rewards or rebates from the pool reserve: it is the
  first-loss buffer for lenders.
- **Rebate settlement:** settle per period (weekly to start), separately per market, using the
  formula in `docs/STAKING.md`. Credit only interest actually repaid, never more than the
  funded rebate reserve or `maxRebatePerCredit` per account per period. Re-running a period
  cannot pay twice: each account is credited at most once per period on-chain.
- **Emergency:** `setStakingPaused(true)` stops new stakes only. Unstaking, withdrawing after
  the 3 day cooldown, and claiming rewards and rebates are never paused, and the owner cannot
  take staked PAWN, earned rewards or credited rebates.
- **Announcements:** tiers are 250,000 / 1,000,000 / 5,000,000 / 20,000,000 PAWN for 3% / 5% /
  10% / 15% off the interest, with a 12 hour activation delay and a 3 day unstake cooldown.
  Announce those timings with any launch, so nobody stakes expecting an instant discount.
