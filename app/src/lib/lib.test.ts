import { describe, expect, it } from 'vitest'
import type { PoolState, UserState, VaultState, OracleState } from '../data/types'
import { fmt, fmtBps, MAX_UINT, parseAmount } from './format'
import { liquidationPrice, ltvBps, maxBorrowAmount, maxCollateralWithdrawal, maxDepositAmount, repayAllValue } from './risk'

const ETH = 10n ** 18n
const user = (u: Partial<UserState>) => ({ debt: 0n, collateral: ETH, maxBorrow: 0n, ...u }) as UserState
const pool = (p: Partial<PoolState>) => ({ totalDebt: 0n, totalAssets: 0n, depositCap: 10n * ETH, ...p }) as PoolState
const vault = { maxLtvBps: 3500n, liquidationLtvBps: 5000n } as VaultState
const oracle = { price: 2n * ETH } as OracleState

describe('parseAmount', () => {
  it('reads points and commas as decimals', () => {
    expect(parseAmount('1.25')).toBe(125n * 10n ** 16n)
    expect(parseAmount('0,125')).toBe(125n * 10n ** 15n)
    expect(parseAmount('.5')).toBe(ETH / 2n)
  })
  it('refuses ambiguous and invalid input', () => {
    for (const s of ['', '.', '1,000', '1,234.5', '-1', '1e5', '0x10', '1.' + '0'.repeat(19)]) expect(parseAmount(s)).toBeUndefined()
  })
})

describe('formatting', () => {
  it('never shows a small amount as zero', () => {
    expect(fmt(1n)).toBe('<0.0001')
    expect(fmt(0n)).toBe('0')
    expect(fmt(1234n * ETH)).toBe('1,234')
    expect(fmtBps(MAX_UINT)).toBe('∞')
  })
})

describe('Max buttons stay under the contract limits', () => {
  const minuteOfInterest = (debt: bigint) => debt / (365n * 24n * 60n) // 100% APR, the highest rate
  it('borrow', () => {
    expect(maxBorrowAmount(user({ maxBorrow: 0n, debt: ETH }), pool({ totalDebt: ETH }))).toBe(0n)
    const u = user({ maxBorrow: ETH / 10n, debt: (6n * ETH) / 10n })
    const max = maxBorrowAmount(u, pool({ totalDebt: 4n * ETH }))
    expect(max).toBeGreaterThan(0n)
    expect(max + minuteOfInterest(4n * ETH)).toBeLessThan(u.maxBorrow)
  })
  it('collateral withdrawal', () => {
    const u = user({ debt: ETH / 2n })
    const left = u.collateral - maxCollateralWithdrawal(u, vault, oracle)
    expect(ltvBps(left, u.debt + minuteOfInterest(u.debt), oracle.price)).toBeLessThanOrEqual(vault.maxLtvBps)
    expect(maxCollateralWithdrawal(user({}), vault, oracle)).toBe(ETH) // no debt: everything
  })
  it('deposit', () => {
    const p = pool({ totalDebt: 4n * ETH, totalAssets: 9n * ETH })
    expect(maxDepositAmount(p, 100n * ETH) + p.totalAssets + minuteOfInterest(p.totalDebt)).toBeLessThan(p.depositCap)
    expect(maxDepositAmount(pool({ totalAssets: 11n * ETH }), ETH)).toBe(0n)
    expect(maxDepositAmount(pool({}), ETH)).toBe(ETH)
  })
  it('repay covers an hour of interest', () => {
    expect(repayAllValue(ETH)).toBeGreaterThan(ETH + 60n * minuteOfInterest(ETH))
  })
})

it('liquidation price is where the LTV reaches the limit', () => {
  const u = user({ debt: (7n * ETH) / 10n })
  const p = liquidationPrice(u, vault)!
  expect(ltvBps(u.collateral, u.debt, p)).toBe(5000n)
  expect(liquidationPrice(user({}), vault)).toBeUndefined()
})
