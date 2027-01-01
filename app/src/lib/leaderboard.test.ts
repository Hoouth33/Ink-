import { describe, expect, it } from 'vitest'
import {
  BORROW_TOPIC,
  chunkRanges,
  DEPOSIT_TOPIC,
  pointsFor,
  rankWallets,
  STAKED_TOPIC,
  truncateAddress,
  walletsFromLogs,
  type WalletUse,
} from './leaderboard'

const ETH = 10n ** 18n
const A = '0x1111111111111111111111111111111111111111' as const
const B = '0x2222222222222222222222222222222222222222' as const
const C = '0x3333333333333333333333333333333333333333' as const

describe('pointsFor', () => {
  it('scores 1,000 points per ETH supplied or borrowed and 1 per 1,000 PAWN staked', () => {
    const points = pointsFor({ supplied: ETH / 2n, borrowed: ETH / 4n, staked: 1_870_941n * ETH })
    expect(points.suppliedPoints).toBe(500n)
    expect(points.borrowedPoints).toBe(250n)
    expect(points.stakedPoints).toBe(1_870n)
    expect(points.points).toBe(2_620n)
  })
  it('is zero for an empty position and floors dust below one point', () => {
    expect(pointsFor({ supplied: 0n, borrowed: 0n, staked: 0n }).points).toBe(0n)
    expect(pointsFor({ supplied: 10n ** 14n, borrowed: 0n, staked: 999n * ETH }).points).toBe(0n)
  })
})

describe('rankWallets', () => {
  const use = (address: WalletUse['address'], supplied: bigint, borrowed = 0n, staked = 0n): WalletUse => ({
    address,
    supplied,
    borrowed,
    staked,
  })
  it('ranks by points and drops wallets with no current use', () => {
    const ranked = rankWallets([use(A, ETH / 10n), use(B, 0n), use(C, 0n, 0n, 5_000_000n * ETH)])
    expect(ranked.map((r) => r.address)).toEqual([C, A])
    expect(ranked[0].points).toBe(5_000n)
  })
  it('breaks ties on the larger ETH position, then the address', () => {
    // A and B both score 100: A from supplied ETH, B from staked PAWN alone.
    const ranked = rankWallets([use(B, 0n, 0n, 100_000n * ETH), use(A, ETH / 10n)])
    expect(ranked.map((r) => r.address)).toEqual([A, B])
    const same = rankWallets([use(B, ETH / 10n), use(A, ETH / 10n)])
    expect(same.map((r) => r.address)).toEqual([A, B])
  })
})

describe('walletsFromLogs', () => {
  const topic = (address: string) => `0x${'0'.repeat(24)}${address.slice(2)}`
  it('reads the wallet from Deposit, Borrow and Staked logs, once each', () => {
    const wallets = walletsFromLogs([
      { topics: [DEPOSIT_TOPIC, topic(A)] },
      { topics: [BORROW_TOPIC, topic(B), topic(A)] },
      { topics: [STAKED_TOPIC, topic(A)] },
    ])
    expect(wallets).toEqual([A, B])
  })
  it('ignores other events and malformed wallet topics', () => {
    const wallets = walletsFromLogs([
      { topics: [`0x${'ab'.repeat(32)}`, topic(A)] },
      { topics: [DEPOSIT_TOPIC] },
      { topics: [DEPOSIT_TOPIC, '0x1234'] },
      { topics: [DEPOSIT_TOPIC, `0x${'0'.repeat(64)}`] },
      {},
    ])
    expect(wallets).toEqual([])
  })
})

describe('chunkRanges', () => {
  it('splits an inclusive range into chunks of at most the RPC limit', () => {
    expect(chunkRanges(10, 25, 10)).toEqual([
      [10, 19],
      [20, 25],
    ])
    expect(chunkRanges(10, 10, 1000)).toEqual([[10, 10]])
  })
  it('is empty for an inverted range', () => {
    expect(chunkRanges(25, 10, 10)).toEqual([])
  })
})

describe('truncateAddress', () => {
  it('shortens a wallet for the table', () => {
    expect(truncateAddress(A)).toBe('0x1111…1111')
  })
})
