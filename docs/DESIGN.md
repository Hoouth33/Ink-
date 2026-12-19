# Inkwell MVP design

Inkwell lets WIRED holders borrow ETH against their WIRED, funded by ETH lenders. The MVP launches on Ink mainnet with WIRED only, a small global debt cap and a whitelist. QUOTRONS comes later (its contract restricts transfer venues; we need the team to allow our contracts).

## Collateral: the WIRED ERC20, not the NFT

WIRED is a Chimera 404 asset: an ERC20 (`0xC7d2…006c`) paired with an ERC721 collection (`0x7c70…FC6c`). 1 token (1e18) = 1 NFT. See `docs/CHIMERA_NOTES.md`.

- The MVP takes the **ERC20 side** as collateral. Any amount, fractions included.
- A holder whose WIRED shows as an unactivated NFT just moves the tokens: the NFT dissolves on transfer, and a new one mints (possibly with different artwork, drawn from the reveal queue) when tokens come back. The frontend must warn about this.
- Activated ("earning") NFTs (817 of 999) are out of scope for the MVP. Their transfers go through a Limit Break transfer validator and they earn WETH rewards.
- Every Inkwell contract that holds WIRED calls `WIRED.setSkipNFT(true)` in its constructor or initializer.

## Contracts

| Contract | Session | Role |
| --- | --- | --- |
| `InkwellPool` | A | Lenders' ETH, debt accounting with interest, reserve |
| `InkwellVault` | A | WIRED collateral, LTV, caps, whitelist, pause, liquidation flow |
| `InkwellOracle` | B | Own TWAP of the v4 pool spot price, circuit breaker |
| `InkwellLiquidator` | B | Sells WIRED for WETH on the v4 pool |

Interfaces in `contracts/src/interfaces/` are frozen. Changing one needs the central session.

Admin of every contract: an `Ownable2Step` owner, set to the partners' Safe after deploy. Pool and Vault are UUPS upgradeable (OpenZeppelin v5). Oracle and Liquidator are plain contracts; the Vault has admin setters to swap them.

## Flows

1. **Lend:** `pool.deposit{value}` → shares. `pool.withdraw(shares, to)`.
2. **Borrow:** `WIRED.approve(vault)` → `vault.depositCollateral(x)` → `vault.borrow(y)` → vault calls `pool.borrowFor(borrower, y, borrower)`.
3. **Repay:** `pool.repayFor{value}(borrower)`. Never paused.
4. **Withdraw collateral:** `vault.withdrawCollateral(x, to)` if LTV stays ≤ max LTV and the oracle is safe.
5. **Liquidate:** anyone calls `vault.liquidate(borrower, minWethOut)` when LTV > liquidation LTV. Vault sends all the borrower's WIRED to the liquidator, which sells it on the pool and returns WETH to the vault. Vault repays the debt (`pool.repayWithWETH`), pays the caller `liquidationRewardBps` of the debt repaid, sends any surplus to the borrower as ETH, and writes off any shortfall (`pool.writeOff`).

## Pricing

The WIRED/WETH pool is Uniswap v4 with `ChimeraHook404`. It has no TWAP and is the only liquid market, so `InkwellOracle` records the pool's spot price on `poke()` (keeper bot every few minutes, plus the vault opportunistically) and computes a time-weighted average over 30 minutes.

- Price used for lending = `min(spot, twap)`, minus the hook's 3% fee.
- Circuit breaker: if spot and twap differ by more than 15%, or the last observation is older than 1 hour, `safe = false`. New borrows and collateral withdrawals stop; repayments, deposits and liquidations continue.

## Default parameters (partners to approve)

| Parameter | Default | Why |
| --- | --- | --- |
| Max LTV to borrow | 35% | WIRED moved +34% in 24h and −8% in 1h |
| Liquidation LTV | 50% | Room for a ~30% drop before liquidation |
| Liquidation reward | 5% of debt repaid | Pays the caller's gas and risk |
| Global debt cap | 5 ETH | Liquidating ~6 WIRED loses ~20% to fee + impact (see below) |
| Per-wallet debt cap | 0.7 ETH | Spreads risk across borrowers |
| Reserve factor | 15% of interest | Protocol revenue |
| Interest curve | 2% base, 20% at 80% utilization, 100% at 100% | Keeps cash for withdrawals |
| Whitelist | On | Known wallets only at launch |

## Measured on the fork (block 64222598)

- Spot: 2.4228 ETH per WIRED.
- Selling 1 WIRED returns 2.2710 ETH (−6.3%: 3% hook fee + ~3.4% impact).
- Selling the next 5 returns 1.878 ETH each on average. All 6 together lose ~20% versus spot.
- With the 5 ETH cap at 35% LTV, about 6 WIRED back the whole book. After a 30% drop to the 50% liquidation point, a full sale still covers the debt.

## Hook constraints the liquidator must respect

- Exact-input swaps only (`amountSpecified < 0`).
- No partial fills: the whole input must be consumed, so `sqrtPriceLimitX96` must not stop the swap early.
- The executed price must stay inside the full-range ticks.
- Fee of 3% is taken from the WETH output.
