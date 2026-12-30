import { describe, expect, it } from 'vitest'
import {
  auctionState,
  candidateProblem,
  depositBlocker,
  fallBeforeLiquidationBps,
  lenderDepositRoom,
  maxLenderDeposit,
  maxLenderWithdrawal,
  parseTokenId,
  referenceValuePerNft,
} from './nftLoans'

const ETH = 10n ** 18n

describe('parseTokenId', () => {
  it('accepts plain ids', () => {
    expect(parseTokenId('0')).toBe(0n)
    expect(parseTokenId(' 2225 ')).toBe(2225n)
    expect(parseTokenId('007')).toBe(7n)
  })
  it('refuses anything that is not a plain id', () => {
    for (const s of ['', ' ', '-1', '1.5', '1e3', '0x10', 'abc', '1,000']) expect(parseTokenId(s)).toBeUndefined()
  })
})

describe('candidateProblem', () => {
  it('is silent for eligible and checking', () => {
    expect(candidateProblem('eligible', 'SIPHON creature')).toBeUndefined()
    expect(candidateProblem('checking', 'SIPHON creature')).toBeUndefined()
  })
  it('names the piece for the wrong kind', () => {
    expect(candidateProblem('wrong-kind', 'activated WIRED NFT')).toContain('activated WIRED NFT')
  })
})

describe('depositBlocker mirrors the vault hook', () => {
  const open = { depositPaused: false, debt: 0n, positionCount: 0n, maxNftsPerWallet: 3n }
  it('allows a deposit in an open market', () => {
    expect(depositBlocker(open)).toBeUndefined()
  })
  it('blocks a debt-free wallet while deposits are paused', () => {
    expect(depositBlocker({ ...open, depositPaused: true })).toContain('paused')
  })
  it('still lets a borrower with debt add collateral while paused', () => {
    expect(depositBlocker({ ...open, depositPaused: true, debt: ETH / 10n, positionCount: 1n })).toBeUndefined()
  })
  it('blocks at the per-wallet cap even with debt', () => {
    expect(depositBlocker({ ...open, debt: ETH / 10n, positionCount: 3n })).toContain('cap')
  })
  it('waits for state instead of guessing', () => {
    expect(depositBlocker({ ...open, depositPaused: undefined })).toContain('Loading')
  })
})

describe('referenceValuePerNft', () => {
  it('scales the fungible price by the reference share', () => {
    expect(referenceValuePerNft(2n * ETH, 10_000n)).toBe(2n * ETH) // WIRED redeems for exactly 1
    expect(referenceValuePerNft(ETH, 9_500n)).toBe((95n * ETH) / 100n) // SIPHON surfaces 0.95
    expect(referenceValuePerNft(2n * ETH, 7_000n)).toBe((14n * ETH) / 10n) // QUOTRON haircut
  })
})

describe('fallBeforeLiquidationBps', () => {
  it('is undefined with no debt', () => {
    expect(fallBeforeLiquidationBps({ debt: 0n, collateralValue: ETH, liquidationLtvBps: 4_000n })).toBeUndefined()
  })
  it('measures the fall to the liquidation LTV', () => {
    // Debt 0.25 ETH on 1 ETH of value, liquidation at 40%: value can fall to 0.625 ETH, a 37.5% fall.
    expect(
      fallBeforeLiquidationBps({ debt: ETH / 4n, collateralValue: ETH, liquidationLtvBps: 4_000n }),
    ).toBe(3_750n)
  })
  it('is zero once already past the line', () => {
    expect(
      fallBeforeLiquidationBps({ debt: ETH / 2n, collateralValue: ETH, liquidationLtvBps: 4_000n }),
    ).toBe(0n)
  })
})

describe('lender supply limits mirror the pool', () => {
  it('leaves interest margin under the deposit cap', () => {
    const room = lenderDepositRoom({ depositCap: 2n * ETH, totalAssets: ETH, totalDebt: ETH / 2n })
    expect(room).toBe(ETH - ETH / 20_000n)
    expect(room + ETH).toBeLessThan(2n * ETH)
  })
  it('has no room when the cap is zero or already passed', () => {
    expect(lenderDepositRoom({ depositCap: 0n, totalAssets: 0n, totalDebt: 0n })).toBe(0n)
    expect(lenderDepositRoom({ depositCap: ETH, totalAssets: 2n * ETH, totalDebt: 0n })).toBe(0n)
  })
  it('limits a deposit to what the wallet can spend', () => {
    const pool = { depositCap: 2n * ETH, totalAssets: 0n, totalDebt: 0n }
    expect(maxLenderDeposit({ ...pool, available: ETH / 2n })).toBe(ETH / 2n)
    expect(maxLenderDeposit({ ...pool, available: 10n * ETH })).toBe(2n * ETH)
    expect(maxLenderDeposit({ ...pool, available: -1n })).toBe(0n)
  })
  it('lets everything out when nothing is lent', () => {
    expect(maxLenderWithdrawal({ supplied: ETH, cash: ETH, totalDebt: 0n })).toBe(ETH)
  })
  it('leaves a margin when free cash is the limit and loans are open', () => {
    const cash = ETH / 2n
    expect(maxLenderWithdrawal({ supplied: ETH, cash, totalDebt: ETH / 2n })).toBe(cash - cash / 1000n)
    expect(maxLenderWithdrawal({ supplied: ETH / 4n, cash, totalDebt: ETH / 2n })).toBe(ETH / 4n)
  })
})

describe('auctionState', () => {
  const start = 1_700_000_000n
  it('is idle with no auction', () => {
    expect(auctionState(0n, start)).toEqual({ live: false, expired: false, endsAt: 0n })
  })
  it('runs for three days, then expires', () => {
    expect(auctionState(start, start + 1n).live).toBe(true)
    expect(auctionState(start, start + 3n * 24n * 60n * 60n).live).toBe(true)
    const after = auctionState(start, start + 3n * 24n * 60n * 60n + 1n)
    expect(after.live).toBe(false)
    expect(after.expired).toBe(true)
  })
})
