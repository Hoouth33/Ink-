import { WAD } from './format'

/**
 * Compounding figures for lender positions, derived only from values read
 * on-chain: what the wallet's shares are worth now, how many shares it holds,
 * and the pool's current supply APR.
 *
 * A pool does not store how much ETH a lender originally deposited, only
 * shares, and the public RPC caps log scans at 1,000 blocks, so principal and
 * earnings-to-date cannot be read back reliably. Nothing here invents them:
 * "supplied now" already includes interest accrued so far, the share value
 * shows that interest compounding, and projections are estimates at today's
 * APR, which moves with utilization.
 */

export type LendPosition = {
  /** ETH the wallet's shares are worth now, accrued interest included */
  supplied: bigint
  /** lender shares held, when read */
  shares?: bigint
  /** current supply APR as a 1e18 fraction, when read */
  supplyApr?: bigint
}

/** ETH one share is worth now (1e18 scale), when shares were read and are held. */
export function shareValue(supplied: bigint, shares: bigint | undefined): bigint | undefined {
  if (shares === undefined || shares === 0n) return undefined
  return (supplied * WAD) / shares
}

export type ProjectedEarnings = {
  perDay: bigint
  perMonth: bigint
  perYear: bigint
}

/**
 * Simple estimate of what a position earns if today's supply APR held.
 * The APR changes with utilization, so this is a projection, not a promise.
 */
export function projectedEarnings(supplied: bigint, supplyApr: bigint | undefined): ProjectedEarnings | undefined {
  if (supplyApr === undefined) return undefined
  const perYear = (supplied * supplyApr) / WAD
  return { perDay: perYear / 365n, perMonth: perYear / 12n, perYear }
}

export type CompoundingTotals = {
  /** positions with ETH supplied */
  positions: number
  /** ETH supplied across those positions, accrued interest included */
  supplied: bigint
  /** supplied-weighted supply APR (1e18 fraction); undefined when no APR was read */
  blendedApr?: bigint
  /** projection at today's APRs; undefined when no APR was read */
  projected?: ProjectedEarnings
}

/**
 * Totals across lend positions. A position whose APR was not read still counts
 * toward supplied, but never toward the blended APR or the projection, so a
 * missing read cannot quietly become a zero rate.
 */
export function compoundingTotals(positions: LendPosition[]): CompoundingTotals {
  const active = positions.filter((p) => p.supplied > 0n)
  const supplied = active.reduce((sum, p) => sum + p.supplied, 0n)
  const rated = active.filter((p) => p.supplyApr !== undefined)
  if (rated.length === 0) return { positions: active.length, supplied }
  const ratedSupplied = rated.reduce((sum, p) => sum + p.supplied, 0n)
  const blendedApr =
    ratedSupplied === 0n
      ? undefined
      : rated.reduce((sum, p) => sum + p.supplied * p.supplyApr!, 0n) / ratedSupplied
  const projected = rated.reduce<ProjectedEarnings>(
    (acc, p) => {
      const e = projectedEarnings(p.supplied, p.supplyApr)!
      return { perDay: acc.perDay + e.perDay, perMonth: acc.perMonth + e.perMonth, perYear: acc.perYear + e.perYear }
    },
    { perDay: 0n, perMonth: 0n, perYear: 0n },
  )
  return { positions: active.length, supplied, blendedApr, projected }
}
