import { WAD } from './format'
import { PAWN_TIERS } from './metrics'

/**
 * Pure calculations behind the visible PAWN staking boost. Every input is a
 * number actually read on-chain (market borrow APRs, debt, reserve factor,
 * total staked, the wallet position); when a read is missing the caller shows
 * a dash instead of a made-up figure. Anything projected over a year is an
 * estimate at today's rates, never a promise.
 */

/** Example loan used to price the discount in ETH. Within every market's per-wallet debt cap. */
export const EXAMPLE_LOAN = WAD / 10n // 0.1 ETH

/** Interest saved per year on `principal` at `borrowApr` (1e18 = 100%) with a `discountBps` rebate. */
export function interestSavedPerYear(principal: bigint, borrowApr: bigint, discountBps: bigint): bigint {
  return (principal * borrowApr * discountBps) / (WAD * 10_000n)
}

export type AprRange = { min: bigint; max: bigint; markets: number }

/** Lowest and highest borrow APR across the markets that were read. Undefined when none loaded. */
export function aprRange(aprs: readonly (bigint | undefined)[]): AprRange | undefined {
  const loaded = aprs.filter((a): a is bigint => a !== undefined)
  if (loaded.length === 0) return undefined
  return {
    min: loaded.reduce((a, b) => (b < a ? b : a)),
    max: loaded.reduce((a, b) => (b > a ? b : a)),
    markets: loaded.length,
  }
}

export type TierSaving = {
  threshold: bigint
  discountBps: bigint
  /** ETH saved per year on the example loan, at the lowest and highest current borrow APR */
  savedMin?: bigint
  savedMax?: bigint
}

/** What each staking tier saves per year on the example loan at today's borrow APRs. */
export function tierSavings(range: AprRange | undefined, principal: bigint = EXAMPLE_LOAN): TierSaving[] {
  return PAWN_TIERS.map(([threshold, discountBps]) => ({
    threshold,
    discountBps,
    savedMin: range ? interestSavedPerYear(principal, range.min, discountBps) : undefined,
    savedMax: range ? interestSavedPerYear(principal, range.max, discountBps) : undefined,
  }))
}

export type FeeRunRate = {
  /** interest borrowers pay per year at today's debt and APRs */
  interestPerYear: bigint
  /** the protocol's reserve share of that interest, per year */
  protocolFeesPerYear: bigint
  /** the stakers' 50% policy share of those fees, per year, before rebates are funded */
  stakerSharePerYear: bigint
  markets: number
}

/**
 * Annualised fee run-rate from the fungible markets that were read: current
 * debt times current borrow APR, times each pool's reserve factor. The
 * staker share is the 50% policy split, before interest rebates are funded
 * from the same revenue, so it is a ceiling estimate, not a payout promise.
 */
export function feeRunRate(
  markets: readonly { borrowed: bigint; borrowApr: bigint; reserveBps: bigint }[],
): FeeRunRate | undefined {
  if (markets.length === 0) return undefined
  let interestPerYear = 0n
  let protocolFeesPerYear = 0n
  for (const m of markets) {
    const interest = (m.borrowed * m.borrowApr) / WAD
    interestPerYear += interest
    protocolFeesPerYear += (interest * m.reserveBps) / 10_000n
  }
  return {
    interestPerYear,
    protocolFeesPerYear,
    stakerSharePerYear: protocolFeesPerYear / 2n,
    markets: markets.length,
  }
}

/** A wallet's share of all staked PAWN as a 1e18 fraction. Undefined when nothing is staked. */
export function stakeShare(matureStaked: bigint, totalStaked: bigint): bigint | undefined {
  if (totalStaked === 0n) return undefined
  return (matureStaked * WAD) / totalStaked
}
