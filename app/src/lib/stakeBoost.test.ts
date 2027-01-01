import { describe, expect, it } from 'vitest'
import { aprRange, EXAMPLE_LOAN, feeRunRate, interestSavedPerYear, stakeShare, tierSavings } from './stakeBoost'

const ETH = 10n ** 18n
const pct = (n: number) => (BigInt(n) * ETH) / 100n

describe('interestSavedPerYear', () => {
  it('prices a 15% discount on a 0.1 ETH loan at 20% APR', () => {
    // interest is 0.02 ETH a year; 15% of it is 0.003 ETH
    expect(interestSavedPerYear(EXAMPLE_LOAN, pct(20), 1_500n)).toBe((3n * ETH) / 1_000n)
  })
  it('is zero with no discount or no rate', () => {
    expect(interestSavedPerYear(EXAMPLE_LOAN, pct(20), 0n)).toBe(0n)
    expect(interestSavedPerYear(EXAMPLE_LOAN, 0n, 1_500n)).toBe(0n)
  })
})

describe('aprRange', () => {
  it('spans only the markets that loaded', () => {
    expect(aprRange([pct(5), undefined, pct(11)])).toEqual({ min: pct(5), max: pct(11), markets: 2 })
  })
  it('is undefined when nothing loaded, never invented', () => {
    expect(aprRange([undefined, undefined])).toBeUndefined()
    expect(aprRange([])).toBeUndefined()
  })
})

describe('tierSavings', () => {
  it('covers the four tiers in order with savings at both ends of the APR range', () => {
    const tiers = tierSavings({ min: pct(10), max: pct(20), markets: 3 })
    expect(tiers.map((t) => t.discountBps)).toEqual([300n, 500n, 1_000n, 1_500n])
    expect(tiers.map((t) => t.threshold)).toEqual([250_000n * ETH, 1_000_000n * ETH, 5_000_000n * ETH, 20_000_000n * ETH])
    // top tier on 0.1 ETH: 0.1 * 10% * 15% = 0.0015 ETH, double at 20% APR
    expect(tiers[3].savedMin).toBe((15n * ETH) / 10_000n)
    expect(tiers[3].savedMax).toBe((3n * ETH) / 1_000n)
  })
  it('leaves savings undefined without a live APR range', () => {
    for (const t of tierSavings(undefined)) {
      expect(t.savedMin).toBeUndefined()
      expect(t.savedMax).toBeUndefined()
    }
  })
})

describe('feeRunRate', () => {
  it('annualises debt, reserve share and the stakers 50% policy share', () => {
    // 1 ETH borrowed at 20% APR, 15% reserve: 0.2 interest, 0.03 protocol fees, 0.015 to stakers
    const r = feeRunRate([{ borrowed: ETH, borrowApr: pct(20), reserveBps: 1_500n }])!
    expect(r.interestPerYear).toBe(ETH / 5n)
    expect(r.protocolFeesPerYear).toBe((3n * ETH) / 100n)
    expect(r.stakerSharePerYear).toBe((15n * ETH) / 1_000n)
    expect(r.markets).toBe(1)
  })
  it('adds markets with their own reserve factors', () => {
    const r = feeRunRate([
      { borrowed: ETH, borrowApr: pct(10), reserveBps: 1_500n },
      { borrowed: ETH / 2n, borrowApr: pct(10), reserveBps: 1_000n },
    ])!
    expect(r.interestPerYear).toBe((15n * ETH) / 100n)
    expect(r.protocolFeesPerYear).toBe((15n * ETH) / 1_000n + (5n * ETH) / 1_000n)
  })
  it('is undefined with no markets read', () => {
    expect(feeRunRate([])).toBeUndefined()
  })
})

describe('stakeShare', () => {
  it('is the mature stake over the total, as a 1e18 fraction', () => {
    expect(stakeShare(ETH, 4n * ETH)).toBe(ETH / 4n)
    expect(stakeShare(0n, 4n * ETH)).toBe(0n)
  })
  it('is undefined when nothing is staked', () => {
    expect(stakeShare(ETH, 0n)).toBeUndefined()
  })
})
