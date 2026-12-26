import { describe, expect, it } from 'vitest'
import type { PoolState, UserState, VaultState, OracleState } from '../data/types'
import { fmt, fmtBps, MAX_UINT, parseAmount } from './format'
import { describeCushion, loanFor, MIN_LOAN, nftChoices, nftsLost, priceCushionBps, smallestCollateral } from './loan'
import { borrowApr, ratesAfter } from './rates'
import { liquidationPrice, ltvBps, maxBorrowAmount, maxCollateralWithdrawal, maxDepositAmount, maxWithdrawal, repayAllValue } from './risk'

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
  it('taking ETH out', () => {
    expect(maxWithdrawal(2n * ETH, pool({ cash: 2n * ETH }))).toBe(2n * ETH) // nothing lent: everything
    expect(maxWithdrawal(ETH / 2n, pool({ cash: ETH, totalDebt: ETH }))).toBe(ETH / 2n)
    expect(maxWithdrawal(2n * ETH, pool({ cash: ETH, totalDebt: ETH }))).toBeLessThan(ETH) // limited by free ETH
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

describe('rates', () => {
  // The contract's defaults: 2% base, 20% at 80% utilization, 100% at 100%, 15% kept by the protocol.
  const rateModel = { base: ETH / 50n, atKink: ETH / 5n, max: ETH, kink: (8n * ETH) / 10n, reserveBps: 1500n }
  it('follow the contract curve', () => {
    expect(borrowApr(rateModel, 0n)).toBe(ETH / 50n)
    expect(borrowApr(rateModel, (4n * ETH) / 10n)).toBe((11n * ETH) / 100n)
    expect(borrowApr(rateModel, (8n * ETH) / 10n)).toBe(ETH / 5n)
    expect(borrowApr(rateModel, ETH)).toBe(ETH)
  })
  it('include the effect of the new loan or deposit', () => {
    const p = pool({ cash: 2n * ETH, totalDebt: 0n, rateModel })
    expect(ratesAfter(p, {}).borrow).toBe(ETH / 50n)
    expect(ratesAfter(p, { borrow: ETH }).borrow).toBe(borrowApr(rateModel, ETH / 2n))
    const busy = pool({ cash: ETH, totalDebt: ETH, rateModel })
    expect(ratesAfter(busy, { lend: 2n * ETH }).lend).toBeLessThan(ratesAfter(busy, {}).lend)
    expect(ratesAfter(pool({ cash: 0n, totalDebt: 0n, rateModel }), {}).lend).toBe(0n)
  })
})

describe('new loan', () => {
  it('the amount the docs suggest is enough for the smallest loan, even after a 10% fall', () => {
    const need = smallestCollateral(vault, oracle)!
    const fallen = { price: (oracle.price * 9n) / 10n } as OracleState
    const rich = { ...vault, walletDebtCap: ETH, globalDebtCap: ETH } as VaultState
    expect(loanFor(need.tokens, { pool: pool({ cash: ETH }), vault: rich, oracle: fallen }).max).toBeGreaterThan(MIN_LOAN)
    expect(smallestCollateral(vault, { price: 0n } as OracleState)).toBeUndefined()
  })
  const market = (p: Partial<PoolState>) => ({
    pool: pool({ cash: 2n * ETH, ...p }),
    vault: { ...vault, walletDebtCap: (7n * ETH) / 10n, globalDebtCap: (7n * ETH) / 10n } as VaultState,
    oracle: { ...oracle, liquidationPrice: 2n * ETH } as OracleState,
  })
  it('stays under the value, wallet, total and cash limits', () => {
    const small = loanFor(ETH / 2n, market({})).max
    expect(small).toBeGreaterThan((34n * ETH) / 100n)
    expect(small).toBeLessThan((35n * ETH) / 100n)
    expect(loanFor(100n * ETH, market({})).max).toBeLessThan((7n * ETH) / 10n)
    expect(loanFor(100n * ETH, market({ totalDebt: (6n * ETH) / 10n })).max).toBeLessThan(ETH / 10n)
    expect(loanFor(100n * ETH, market({ cash: ETH / 5n })).max).toBeLessThan(ETH / 5n)
  })
  it('still shows an example when nothing can be lent', () => {
    const full = loanFor(ETH, market({ cash: 0n }))
    expect(full.available).toBe(false)
    expect(full.max).toBeGreaterThan(MIN_LOAN)
  })
  it('measures how far the price can fall', () => {
    const { vault: v, oracle: o } = market({})
    expect(priceCushionBps((35n * ETH) / 100n, ETH / 2n, v, o)).toBe(3000n) // the largest loan: 35% to 50%
    expect(priceCushionBps(0n, ETH, v, o)).toBe(10_000n)
    expect(priceCushionBps(ETH, ETH / 2n, v, o)).toBe(0n)
    // In a crash the average lags: what counts is the lower price.
    const crash = { ...o, price: ETH }
    expect(priceCushionBps((35n * ETH) / 100n, ETH / 2n, v, crash)).toBe(0n)
    expect(describeCushion(3000n).level).toBe('err')
    expect(describeCushion(8000n).level).toBe('ok')
  })
  it('offers whole NFTs only, up to what the wallet holds', () => {
    const labels = (balance: bigint) => nftChoices(balance).map((c) => c.label)
    expect(labels(ETH - 1n)).toEqual([])
    expect(labels(ETH)).toEqual(['1 NFT'])
    expect(labels(3n * ETH + ETH / 2n)).toEqual(['1 NFT', '2 NFTs', '3 NFTs'])
    expect(labels(7n * ETH)).toEqual(['1 NFT', '2 NFTs', '3 NFTs', 'All 7'])
    expect(nftChoices(7n * ETH).at(-1)?.count).toBe(7)
  })
  it('counts the NFTs that leave with the tokens', () => {
    expect(nftsLost(3n * ETH + ETH / 2n, ETH / 4n)).toBe(0n)
    expect(nftsLost(3n * ETH, ETH / 4n)).toBe(1n)
    expect(nftsLost(3n * ETH, 3n * ETH)).toBe(3n)
  })
})
