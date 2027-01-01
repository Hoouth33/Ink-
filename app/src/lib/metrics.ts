import type { Snapshot } from '../data/types'
import { aprFromRate, maxBig, minBig, WAD } from './format'
import { priceCushionBps } from './loan'
import { liquidationPrice } from './risk'

/**
 * Pure calculations behind the hero metrics, the market cards, the metrics
 * section and the dashboard. Everything here is derived from pool/vault/oracle
 * snapshots that were actually read; a market whose snapshot is missing never
 * contributes invented numbers, it only makes the aggregate partial.
 */

/** One market as the data layer reports it. */
export type MarketRead = {
  snapshot?: Snapshot
  loading: boolean
  error?: string
  stale: boolean
}

/**
 * One literal-NFT pool as the data layer reports it. These pools sit beside the fungible
 * markets, so protocol totals add them in; a pool whose read is missing never contributes
 * invented numbers, it only makes the aggregate partial.
 */
export type NftPoolRead = {
  /** ETH supplied by lenders (pool totalAssets, interest included) */
  supplied?: bigint
  /** ETH currently borrowed (pool totalDebt, interest included) */
  borrowed?: bigint
  /** ETH free in the pool right now */
  cash?: bigint
  /** locked NFTs valued at the vault reference value, in ETH */
  collateralValue?: bigint
  loading: boolean
  error?: string
  stale: boolean
  /** the connected wallet in this pool, when read */
  user?: {
    supplied: bigint
    borrowed: bigint
    collateralValue: bigint
    /** lender shares held */
    shares?: bigint
    /** current supply APR as a 1e18 fraction, when read */
    supplyApr?: bigint
  }
}

const nftLoaded = (r: NftPoolRead) =>
  r.supplied !== undefined && r.borrowed !== undefined && r.cash !== undefined && r.collateralValue !== undefined

export type MarketMetrics = {
  /** ETH supplied by lenders (pool totalAssets, interest included) */
  supplied: bigint
  /** ETH currently borrowed (pool totalDebt, interest included) */
  borrowed: bigint
  /** ETH free in the pool right now */
  cash: bigint
  /** collateral tokens held by the vault, all borrowers */
  collateralTokens: bigint
  /** collateral valued at the oracle lending price, in ETH */
  collateralValue: bigint
  /** supplied ETH + collateral value. Borrowed ETH is part of supplied, so it is not added again. */
  tvl: bigint
  /** 1e18 = 100% */
  utilization: bigint
  /** yearly rates as 1e18 fractions */
  supplyApr: bigint
  borrowApr: bigint
  /** ETH that could still be borrowed: free cash, under the global debt cap */
  availableToBorrow: bigint
  /** room left under the deposit cap */
  depositRoom: bigint
}

export function marketMetrics(s: Snapshot): MarketMetrics {
  const collateralValue = (s.vault.totalCollateral * s.oracle.price) / WAD
  return {
    supplied: s.pool.totalAssets,
    borrowed: s.pool.totalDebt,
    cash: s.pool.cash,
    collateralTokens: s.vault.totalCollateral,
    collateralValue,
    tvl: s.pool.totalAssets + collateralValue,
    utilization: s.pool.utilization,
    supplyApr: aprFromRate(s.pool.supplyRatePerSecond),
    borrowApr: aprFromRate(s.pool.borrowRatePerSecond),
    availableToBorrow: minBig(maxBig(0n, s.vault.globalDebtCap - s.pool.totalDebt), s.pool.cash),
    depositRoom: maxBig(0n, s.pool.depositCap - s.pool.totalAssets),
  }
}

export type MarketStatus = {
  /** deposits, new collateral and new loans are all closed on-chain (a deployed, not-yet-open market) */
  closed: boolean
  /** lending ETH is closed: the pool deposit cap is zero */
  lendClosed: boolean
  /** new loans are closed: borrowing is paused */
  borrowClosed: boolean
  /** wallets without debt cannot add collateral */
  collateralClosed: boolean
  /** short label for cards and pickers, when the market is not fully open */
  label?: string
}

/**
 * Whether a market is open, read from the pauses and the deposit cap that were actually read
 * on-chain. A market deployed closed (deposit cap 0, borrowing and collateral paused) is reported
 * as not open yet, never as open with zeroed numbers.
 */
export function marketStatus(s: Snapshot): MarketStatus {
  const lendClosed = s.pool.depositCap === 0n
  const borrowClosed = s.vault.borrowPaused
  const collateralClosed = s.vault.collateralPaused
  const closed = lendClosed && borrowClosed && collateralClosed
  const label = closed
    ? 'Not open yet'
    : borrowClosed && lendClosed
      ? 'Lending and borrowing paused'
      : borrowClosed
        ? 'Borrowing paused'
        : lendClosed
          ? 'Lending paused'
          : collateralClosed
            ? 'New collateral paused'
            : undefined
  return { closed, lendClosed, borrowClosed, collateralClosed, label }
}

export type AggregateStatus = 'ready' | 'partial' | 'loading' | 'error' | 'empty'

export type AggregateMetrics = {
  status: AggregateStatus
  marketsLoaded: number
  marketsTotal: number
  /** a refresh failed somewhere: loaded values may be out of date */
  stale: boolean
  supplied: bigint
  borrowed: bigint
  cash: bigint
  collateralValue: bigint
  tvl: bigint
  /** borrowed / supplied, 1e18 = 100%; 0 when nothing is supplied */
  utilization: bigint
}

/**
 * Totals across markets. `ready` means every configured market was read.
 * `partial` sums only the markets that loaded and says so via marketsLoaded,
 * so the UI must label it instead of presenting it as the whole protocol.
 * With nothing loaded the sums are zero and status says why: still loading,
 * reads failing, or no market configured at all.
 */
export function aggregateMetrics(reads: MarketRead[], nftPools: NftPoolRead[] = []): AggregateMetrics {
  const loaded = reads.filter((r) => r.snapshot)
  const nftLoadedPools = nftPools.filter(nftLoaded)
  const sums = loaded.reduce(
    (acc, r) => {
      const m = marketMetrics(r.snapshot!)
      return {
        supplied: acc.supplied + m.supplied,
        borrowed: acc.borrowed + m.borrowed,
        cash: acc.cash + m.cash,
        collateralValue: acc.collateralValue + m.collateralValue,
        tvl: acc.tvl + m.tvl,
      }
    },
    { supplied: 0n, borrowed: 0n, cash: 0n, collateralValue: 0n, tvl: 0n },
  )
  for (const r of nftLoadedPools) {
    sums.supplied += r.supplied!
    sums.borrowed += r.borrowed!
    sums.cash += r.cash!
    sums.collateralValue += r.collateralValue!
    sums.tvl += r.supplied! + r.collateralValue!
  }
  const total = reads.length + nftPools.length
  const loadedCount = loaded.length + nftLoadedPools.length
  const status: AggregateStatus =
    total === 0
      ? 'empty'
      : loadedCount === total
        ? 'ready'
        : loadedCount > 0
          ? 'partial'
          : reads.some((r) => r.error) || nftPools.some((r) => r.error)
            ? 'error'
            : 'loading'
  return {
    status,
    marketsLoaded: loadedCount,
    marketsTotal: total,
    stale: reads.some((r) => r.stale) || nftPools.some((r) => r.stale),
    ...sums,
    utilization: sums.supplied === 0n ? 0n : (sums.borrowed * WAD) / sums.supplied,
  }
}

export type HealthLevel = 'none' | 'ok' | 'warn' | 'err' | 'liquidatable'

export type PositionHealth = {
  level: HealthLevel
  /** how far the collateral price can fall before liquidation, in bps; 10,000 with no debt */
  cushionBps: bigint
  /** current loan-to-value in bps (0 with no debt) */
  ltvBps: bigint
  /** collateral price at which the loan reaches the liquidation LTV, when there is one */
  liquidationPrice?: bigint
}

/** Liquidation risk for one market position. Never calls a loan "safe". */
export function positionHealth(s: Snapshot): PositionHealth {
  const user = s.user
  if (!user || user.debt === 0n) return { level: 'none', cushionBps: 10_000n, ltvBps: 0n }
  const cushionBps = priceCushionBps(user.debt, user.collateral, s.vault, s.oracle)
  const level: HealthLevel = user.isLiquidatable
    ? 'liquidatable'
    : cushionBps >= 5_500n
      ? 'ok'
      : cushionBps >= 4_000n
        ? 'warn'
        : 'err'
  return { level, cushionBps, ltvBps: user.ltvBps, liquidationPrice: liquidationPrice(user, s.vault) }
}

export type PositionTotals = {
  /** markets with a wallet position read */
  marketsRead: number
  supplied: bigint
  borrowed: bigint
  collateralValue: bigint
  /** supplied + collateral value - borrowed; can be negative for a borrower who does not lend */
  net: bigint
  /** worst health across markets with debt */
  health: HealthLevel
  hasPosition: boolean
}

const HEALTH_RANK: Record<HealthLevel, number> = { none: 0, ok: 1, warn: 2, err: 3, liquidatable: 4 }

/** The connected wallet across markets. Markets without a user read are skipped, not zero-filled. */
export function positionTotals(reads: MarketRead[], nftPools: NftPoolRead[] = []): PositionTotals {
  let supplied = 0n
  let borrowed = 0n
  let collateralValue = 0n
  let marketsRead = 0
  let health: HealthLevel = 'none'
  for (const r of reads) {
    const user = r.snapshot?.user
    if (!r.snapshot || !user) continue
    marketsRead++
    supplied += user.supplied
    borrowed += user.debt
    collateralValue += user.collateralValue
    const h = positionHealth(r.snapshot).level
    if (HEALTH_RANK[h] > HEALTH_RANK[health]) health = h
  }
  for (const r of nftPools) {
    if (!r.user) continue
    marketsRead++
    supplied += r.user.supplied
    borrowed += r.user.borrowed
    collateralValue += r.user.collateralValue
  }
  return {
    marketsRead,
    supplied,
    borrowed,
    collateralValue,
    net: supplied + collateralValue - borrowed,
    health,
    hasPosition: supplied > 0n || borrowed > 0n || collateralValue > 0n,
  }
}

/** Planned PAWN staking tiers: [mature PAWN staked, discount bps]. The contract is the source of truth once live. */
export const PAWN_TIERS: readonly (readonly [bigint, bigint])[] = [
  [250_000n * WAD, 300n],
  [1_000_000n * WAD, 500n],
  [5_000_000n * WAD, 1_000n],
  [20_000_000n * WAD, 1_500n],
]

export type PawnTier = {
  /** discount in bps for this mature stake (0 below the first tier) */
  discountBps: bigint
  /** next tier threshold, when there is one */
  nextThreshold?: bigint
  nextDiscountBps?: bigint
  /** extra mature PAWN needed to reach the next tier */
  toNext?: bigint
}

/** Which interest-discount tier a mature stake reaches, and what the next one needs. */
export function pawnTier(matureStaked: bigint): PawnTier {
  let discountBps = 0n
  for (const [threshold, bps] of PAWN_TIERS) {
    if (matureStaked >= threshold) discountBps = bps
    else return { discountBps, nextThreshold: threshold, nextDiscountBps: bps, toNext: threshold - matureStaked }
  }
  return { discountBps }
}
