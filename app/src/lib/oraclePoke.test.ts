import { describe, expect, it } from 'vitest'
import { needsPoke, oracleAgeSec, POKE_OFFER_AFTER_SEC, staleOracles } from './oraclePoke'

const NOW = 1_800_000_000

describe('oracle poke offer', () => {
  it('stays quiet through the normal keeper cadence', () => {
    // The keeper pokes every minute; an observation just past the 60s minimum
    // interval is normal and must not nag visitors or race the keeper.
    expect(needsPoke(BigInt(NOW - 59), NOW)).toBe(false)
    expect(needsPoke(BigInt(NOW - 61), NOW)).toBe(false)
    expect(needsPoke(BigInt(NOW - (POKE_OFFER_AFTER_SEC - 1)), NOW)).toBe(false)
  })

  it('offers a poke once a whole interval has been missed', () => {
    expect(needsPoke(BigInt(NOW - POKE_OFFER_AFTER_SEC), NOW)).toBe(true)
    expect(needsPoke(BigInt(NOW - 3600), NOW)).toBe(true)
  })

  it('treats a never-observed oracle as due and clock skew as fresh', () => {
    expect(needsPoke(0n, NOW)).toBe(true)
    expect(oracleAgeSec(0n, NOW)).toBe(Number.POSITIVE_INFINITY)
    expect(needsPoke(BigInt(NOW + 30), NOW)).toBe(false)
    expect(oracleAgeSec(BigInt(NOW + 30), NOW)).toBe(0)
  })

  it('lists only stale oracles, oldest first, skipping unread ones', () => {
    const markets = [
      { symbol: 'WIRED', last: BigInt(NOW - 30) },
      { symbol: 'SIPHON', last: BigInt(NOW - 900) },
      { symbol: 'QUOTRON', last: BigInt(NOW - 300) },
      { symbol: 'UNREAD', last: undefined },
    ]
    const stale = staleOracles(markets, (m) => m.last, NOW)
    expect(stale.map((s) => s.item.symbol)).toEqual(['SIPHON', 'QUOTRON'])
    expect(stale.map((s) => s.ageSec)).toEqual([900, 300])
  })
})
