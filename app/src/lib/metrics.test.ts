import { describe, expect, it } from 'vitest'
import type { Snapshot } from '../data/types'
import { aggregateMetrics, marketMetrics, marketStatus, pawnTier, positionHealth, positionTotals, type MarketRead, type NftPoolRead } from './metrics'

const ETH = 10n ** 18n

function snapshot(p: {
  supplied?: bigint
  borrowed?: bigint
  cash?: bigint
  totalCollateral?: bigint
  price?: bigint
  depositCap?: bigint
  borrowPaused?: boolean
  collateralPaused?: boolean
  user?: Partial<NonNullable<Snapshot['user']>>
}): Snapshot {
  const price = p.price ?? 2n * ETH
  return {
    pool: {
      cash: p.cash ?? ETH,
      totalDebt: p.borrowed ?? ETH / 2n,
      totalAssets: p.supplied ?? (3n * ETH) / 2n,
      depositCap: p.depositCap ?? 2n * ETH,
      utilization: ETH / 3n,
      supplyRatePerSecond: 0n,
      borrowRatePerSecond: 0n,
      rateModel: { base: 0n, atKink: 0n, max: 0n, kink: 0n, reserveBps: 1500n },
    },
    vault: {
      maxLtvBps: 3500n,
      liquidationLtvBps: 5000n,
      liquidationRewardBps: 500n,
      globalDebtCap: (7n * ETH) / 10n,
      walletDebtCap: (7n * ETH) / 10n,
      whitelistEnabled: false,
      borrowPaused: p.borrowPaused ?? false,
      collateralPaused: p.collateralPaused ?? false,
      totalCollateral: p.totalCollateral ?? ETH,
    },
    oracle: {
      price,
      safe: true,
      spot: price,
      twap: price,
      lastObservation: 0n,
      maxStaleness: 600n,
      liquidationPrice: price,
      tokenPaused: false,
    },
    user: p.user
      ? ({
          supplied: 0n,
          collateral: 0n,
          collateralValue: 0n,
          debt: 0n,
          ltvBps: 0n,
          isLiquidatable: false,
          ...p.user,
        } as NonNullable<Snapshot['user']>)
      : undefined,
  }
}

const read = (s?: Snapshot, extra: Partial<MarketRead> = {}): MarketRead => ({
  snapshot: s,
  loading: !s,
  stale: false,
  ...extra,
})

describe('marketMetrics', () => {
  it('values collateral at the oracle price and adds it to supplied ETH for TVL', () => {
    const m = marketMetrics(snapshot({ supplied: 3n * ETH, totalCollateral: ETH / 2n, price: 2n * ETH }))
    expect(m.collateralValue).toBe(ETH)
    expect(m.tvl).toBe(4n * ETH)
  })
  it('caps available-to-borrow by both free cash and the global debt cap', () => {
    // cap room is 0.7 - 0.5 = 0.2 ETH, cash is 1 ETH
    expect(marketMetrics(snapshot({})).availableToBorrow).toBe(ETH / 5n)
    // cash is the tighter limit
    expect(marketMetrics(snapshot({ cash: ETH / 10n })).availableToBorrow).toBe(ETH / 10n)
    // debt already above the cap: nothing available, never negative
    expect(marketMetrics(snapshot({ borrowed: ETH })).availableToBorrow).toBe(0n)
  })
  it('never reports negative deposit room', () => {
    expect(marketMetrics(snapshot({ supplied: 3n * ETH })).depositRoom).toBe(0n)
    expect(marketMetrics(snapshot({ supplied: ETH })).depositRoom).toBe(ETH)
  })
})

describe('aggregateMetrics', () => {
  it('sums every market when all are read', () => {
    const a = aggregateMetrics([read(snapshot({})), read(snapshot({ supplied: ETH, borrowed: 0n }))])
    expect(a.status).toBe('ready')
    expect(a.marketsLoaded).toBe(2)
    expect(a.supplied).toBe((5n * ETH) / 2n)
    expect(a.borrowed).toBe(ETH / 2n)
    expect(a.utilization).toBe(ETH / 5n)
  })
  it('marks a half-loaded aggregate partial instead of presenting it as complete', () => {
    const a = aggregateMetrics([read(snapshot({})), read(undefined, { error: 'rpc down' })])
    expect(a.status).toBe('partial')
    expect(a.marketsLoaded).toBe(1)
    expect(a.marketsTotal).toBe(2)
  })
  it('distinguishes loading, error and empty when nothing loaded', () => {
    expect(aggregateMetrics([read()]).status).toBe('loading')
    expect(aggregateMetrics([read(undefined, { loading: false, error: 'rpc down' })]).status).toBe('error')
    expect(aggregateMetrics([]).status).toBe('empty')
    expect(aggregateMetrics([read()]).tvl).toBe(0n)
  })
  it('adds literal-NFT pools into supplied, borrowed, cash, collateral and TVL', () => {
    const nft: NftPoolRead = {
      supplied: ETH / 5n,
      borrowed: ETH / 10n,
      cash: ETH / 10n,
      collateralValue: ETH / 2n,
      loading: false,
      stale: false,
    }
    const a = aggregateMetrics([read(snapshot({}))], [nft])
    expect(a.status).toBe('ready')
    expect(a.marketsLoaded).toBe(2)
    expect(a.marketsTotal).toBe(2)
    expect(a.supplied).toBe((3n * ETH) / 2n + ETH / 5n)
    expect(a.borrowed).toBe(ETH / 2n + ETH / 10n)
    expect(a.collateralValue).toBe(2n * ETH + ETH / 2n)
    expect(a.tvl).toBe(a.supplied + a.collateralValue)
  })
  it('marks the aggregate partial when an NFT pool could not be read, without inventing its numbers', () => {
    const a = aggregateMetrics([read(snapshot({}))], [{ loading: false, stale: false, error: 'rpc down' }])
    expect(a.status).toBe('partial')
    expect(a.marketsLoaded).toBe(1)
    expect(a.marketsTotal).toBe(2)
    expect(a.supplied).toBe((3n * ETH) / 2n)
  })
  it('reports zero utilization when nothing is supplied, and propagates staleness', () => {
    const a = aggregateMetrics([read(snapshot({ supplied: 0n, borrowed: 0n }), { stale: true })])
    expect(a.utilization).toBe(0n)
    expect(a.stale).toBe(true)
  })
})

describe('positionHealth', () => {
  it('is none without debt', () => {
    expect(positionHealth(snapshot({ user: {} })).level).toBe('none')
    expect(positionHealth(snapshot({})).level).toBe('none')
  })
  it('grades the price cushion and finds the liquidation price', () => {
    // 0.35 ETH debt on 0.5 token worth 1 ETH: 35% LTV, price can fall 30% to the 50% limit
    const h = positionHealth(
      snapshot({ user: { debt: (35n * ETH) / 100n, collateral: ETH / 2n, collateralValue: ETH, ltvBps: 3500n } }),
    )
    expect(h.cushionBps).toBe(3000n)
    expect(h.level).toBe('err')
    expect(h.liquidationPrice).toBe((14n * ETH) / 10n)
    const comfy = positionHealth(
      snapshot({ user: { debt: ETH / 10n, collateral: ETH, collateralValue: 2n * ETH, ltvBps: 500n } }),
    )
    expect(comfy.level).toBe('ok')
  })
  it('liquidatable beats every other grade', () => {
    const h = positionHealth(
      snapshot({ user: { debt: ETH / 10n, collateral: ETH, collateralValue: 2n * ETH, isLiquidatable: true } }),
    )
    expect(h.level).toBe('liquidatable')
  })
})

describe('positionTotals', () => {
  it('sums the wallet across markets and takes the worst health', () => {
    const totals = positionTotals([
      read(snapshot({ user: { supplied: ETH, debt: ETH / 10n, collateral: ETH, collateralValue: 2n * ETH } })),
      read(snapshot({ user: { debt: (35n * ETH) / 100n, collateral: ETH / 2n, collateralValue: ETH } })),
    ])
    expect(totals.supplied).toBe(ETH)
    expect(totals.borrowed).toBe((45n * ETH) / 100n)
    expect(totals.collateralValue).toBe(3n * ETH)
    expect(totals.net).toBe(ETH + 3n * ETH - (45n * ETH) / 100n)
    expect(totals.health).toBe('err')
    expect(totals.hasPosition).toBe(true)
  })
  it('adds the wallet position in literal-NFT pools', () => {
    const totals = positionTotals(
      [read(snapshot({ user: { supplied: ETH } }))],
      [{ loading: false, stale: false, user: { supplied: ETH / 5n, borrowed: ETH / 10n, collateralValue: ETH / 2n } }],
    )
    expect(totals.marketsRead).toBe(2)
    expect(totals.supplied).toBe(ETH + ETH / 5n)
    expect(totals.borrowed).toBe(ETH / 10n)
    expect(totals.collateralValue).toBe(ETH / 2n)
    expect(totals.hasPosition).toBe(true)
  })
  it('skips markets without a wallet read instead of zero-filling them', () => {
    const totals = positionTotals([read(snapshot({})), read(snapshot({ user: {} }))])
    expect(totals.marketsRead).toBe(1)
    expect(totals.hasPosition).toBe(false)
    expect(totals.health).toBe('none')
  })
})

describe('pawnTier', () => {
  it('maps mature stake to the discount tiers', () => {
    expect(pawnTier(0n).discountBps).toBe(0n)
    expect(pawnTier(249_999n * ETH).discountBps).toBe(0n)
    expect(pawnTier(250_000n * ETH).discountBps).toBe(300n)
    expect(pawnTier(5_000_000n * ETH).discountBps).toBe(1_000n)
    expect(pawnTier(100_000_000n * ETH).discountBps).toBe(1_500n)
  })
  it('reports what the next tier needs', () => {
    const t = pawnTier(200_000n * ETH)
    expect(t.nextThreshold).toBe(250_000n * ETH)
    expect(t.nextDiscountBps).toBe(300n)
    expect(t.toNext).toBe(50_000n * ETH)
    expect(pawnTier(20_000_000n * ETH).nextThreshold).toBeUndefined()
  })
})

describe('marketStatus', () => {
  it('reports a deployed-but-closed market as not open yet', () => {
    const st = marketStatus(snapshot({ depositCap: 0n, borrowPaused: true, collateralPaused: true }))
    expect(st.closed).toBe(true)
    expect(st.label).toBe('Not open yet')
  })
  it('reports an open market with no label, and partial pauses by name', () => {
    expect(marketStatus(snapshot({})).label).toBeUndefined()
    expect(marketStatus(snapshot({ borrowPaused: true })).label).toBe('Borrowing paused')
    expect(marketStatus(snapshot({ depositCap: 0n })).label).toBe('Lending paused')
    expect(marketStatus(snapshot({ collateralPaused: true })).closed).toBe(false)
  })
  it('aggregates three markets, counting a closed one with its real zeroes', () => {
    const closed = snapshot({ supplied: 0n, borrowed: 0n, cash: 0n, totalCollateral: 0n, depositCap: 0n, borrowPaused: true, collateralPaused: true })
    const a = aggregateMetrics([read(snapshot({})), read(snapshot({ supplied: ETH, borrowed: 0n })), read(closed)])
    expect(a.status).toBe('ready')
    expect(a.marketsLoaded).toBe(3)
    expect(a.marketsTotal).toBe(3)
    expect(a.supplied).toBe((5n * ETH) / 2n)
  })
})
