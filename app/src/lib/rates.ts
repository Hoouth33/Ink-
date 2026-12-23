import type { PoolState, RateModel } from '../data/types'
import { maxBig, WAD } from './format'

/** Yearly borrow rate (1e18 = 100%) at a utilization. Same curve as InkVaultPool._borrowRatePerSecond. */
export function borrowApr(model: RateModel, utilization: bigint): bigint {
  const u = utilization > WAD ? WAD : utilization
  if (u <= model.kink) return model.base + ((model.atKink - model.base) * u) / model.kink
  return model.atKink + ((model.max - model.atKink) * (u - model.kink)) / (WAD - model.kink)
}

/**
 * Yearly rates once this person's change is in. In a small pool one loan or deposit moves the rate a lot, so showing
 * today's rate would mislead.
 */
export function ratesAfter(pool: PoolState, change: { borrow?: bigint; lend?: bigint }): { borrow: bigint; lend: bigint } {
  const borrow = change.borrow ?? 0n
  const debt = pool.totalDebt + borrow
  const cash = maxBig(0n, pool.cash - borrow) + (change.lend ?? 0n)
  const utilization = debt === 0n ? 0n : (debt * WAD) / (cash + debt)
  const rate = borrowApr(pool.rateModel, utilization)
  return { borrow: rate, lend: (((rate * utilization) / WAD) * (10_000n - pool.rateModel.reserveBps)) / 10_000n }
}
