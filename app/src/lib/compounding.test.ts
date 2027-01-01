import { describe, expect, it } from 'vitest'
import { compoundingTotals, projectedEarnings, shareValue } from './compounding'
import { WAD } from './format'

const ETH = WAD
const pct = (n: number) => (BigInt(n) * WAD) / 100n

describe('shareValue', () => {
  it('prices one share from the value and count actually read', () => {
    expect(shareValue(ETH, ETH)).toBe(ETH)
    expect(shareValue(105n * ETH / 100n, ETH)).toBe(105n * ETH / 100n)
    expect(shareValue(ETH, 2n * ETH)).toBe(ETH / 2n)
  })

  it('is undefined without shares, never invented', () => {
    expect(shareValue(ETH, undefined)).toBeUndefined()
    expect(shareValue(ETH, 0n)).toBeUndefined()
  })
})

describe('projectedEarnings', () => {
  it('projects at the current APR', () => {
    const e = projectedEarnings(2n * ETH, pct(10))!
    expect(e.perYear).toBe(ETH / 5n)
    expect(e.perMonth).toBe(ETH / 5n / 12n)
    expect(e.perDay).toBe(ETH / 5n / 365n)
  })

  it('is undefined when the APR was not read, and zero at a zero APR', () => {
    expect(projectedEarnings(ETH, undefined)).toBeUndefined()
    expect(projectedEarnings(ETH, 0n)).toEqual({ perDay: 0n, perMonth: 0n, perYear: 0n })
  })
})

describe('compoundingTotals', () => {
  it('sums supplied and weights the APR by position size', () => {
    const totals = compoundingTotals([
      { supplied: 3n * ETH, supplyApr: pct(10) },
      { supplied: ETH, supplyApr: pct(2) },
      { supplied: 0n, supplyApr: pct(50) },
    ])
    expect(totals.positions).toBe(2)
    expect(totals.supplied).toBe(4n * ETH)
    expect(totals.blendedApr).toBe(pct(8))
    expect(totals.projected?.perYear).toBe((4n * ETH * pct(8)) / WAD)
  })

  it('counts an unread APR toward supplied but not toward rate or projection', () => {
    const totals = compoundingTotals([
      { supplied: ETH, supplyApr: pct(10) },
      { supplied: ETH },
    ])
    expect(totals.supplied).toBe(2n * ETH)
    expect(totals.blendedApr).toBe(pct(10))
    expect(totals.projected?.perYear).toBe(ETH / 10n)
  })

  it('has no rate or projection when nothing was rated', () => {
    const totals = compoundingTotals([{ supplied: ETH }])
    expect(totals).toEqual({ positions: 1, supplied: ETH })
    expect(compoundingTotals([])).toEqual({ positions: 0, supplied: 0n })
  })
})
