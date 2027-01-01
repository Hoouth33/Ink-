import { getAddress, type Address } from 'viem'

/**
 * Pure calculations behind the points leaderboard. Points are a snapshot of
 * current use, read on-chain: ETH supplied across every pool, ETH borrowed
 * (open debt) and PAWN staked. The formula is public and deliberately
 * simple, and it is shown on the page next to the table:
 *
 *   1,000 points per 1 ETH supplied
 *   1,000 points per 1 ETH borrowed
 *   1 point per 1,000 PAWN staked
 *
 * Points move as positions change and promise nothing: they are a scoreboard,
 * not a claim on rewards.
 */

/** Wei per point from supplied or borrowed ETH: 0.001 ETH earns 1 point. */
export const WEI_PER_ETH_POINT = 10n ** 15n
/** PAWN wei per point from staking: 1,000 PAWN earns 1 point. */
export const PAWN_WEI_PER_POINT = 10n ** 21n

export type WalletUse = {
  address: Address
  /** ETH supplied across all pools, interest included, priced by each pool */
  supplied: bigint
  /** ETH of open debt across all pools */
  borrowed: bigint
  /** PAWN staked (mature plus still activating; cooling stake no longer counts) */
  staked: bigint
}

export type RankedWallet = WalletUse & {
  points: bigint
  suppliedPoints: bigint
  borrowedPoints: bigint
  stakedPoints: bigint
}

export function pointsFor(use: Omit<WalletUse, 'address'>): Omit<RankedWallet, keyof WalletUse> {
  const suppliedPoints = use.supplied / WEI_PER_ETH_POINT
  const borrowedPoints = use.borrowed / WEI_PER_ETH_POINT
  const stakedPoints = use.staked / PAWN_WEI_PER_POINT
  return { suppliedPoints, borrowedPoints, stakedPoints, points: suppliedPoints + borrowedPoints + stakedPoints }
}

/**
 * Rank wallets by points, highest first. Wallets with no points (nothing
 * supplied, borrowed or staked right now) are left out. Ties break on the
 * larger ETH position, then on the address, so the order is stable.
 */
export function rankWallets(uses: readonly WalletUse[]): RankedWallet[] {
  return uses
    .map((use) => ({ ...use, ...pointsFor(use) }))
    .filter((row) => row.points > 0n)
    .sort((a, b) => {
      if (a.points !== b.points) return a.points > b.points ? -1 : 1
      const ethA = a.supplied + a.borrowed
      const ethB = b.supplied + b.borrowed
      if (ethA !== ethB) return ethA > ethB ? -1 : 1
      return a.address.toLowerCase() < b.address.toLowerCase() ? -1 : 1
    })
}

/** Event topics that name a wallet that has used the protocol. */
export const DEPOSIT_TOPIC = '0x90890809c654f11d6e72a28fa60149770a0d11ec6c92319d6ceb2bb0a4ea1a15' // Deposit(address,uint256,uint256)
export const BORROW_TOPIC = '0x312a5e5e1079f5dda4e95dbbd0b908b291fd5b992ef22073643ab691572c5b52' // Borrow(address,address,uint256)
export const STAKED_TOPIC = '0x1449c6dd7851abc30abf37f57715f492010519147cc2652fbc38202c18a6ee90' // Staked(address,uint256,uint256)
export const USE_TOPICS = [DEPOSIT_TOPIC, BORROW_TOPIC, STAKED_TOPIC] as const

export type RawLog = { topics?: readonly string[] }

/**
 * Wallets named by Deposit (lender), Borrow (borrower) and Staked (staker)
 * logs. The wallet is the first indexed topic in all three events. Logs with
 * an unknown topic or a malformed wallet topic are ignored, never guessed.
 */
export function walletsFromLogs(logs: readonly RawLog[]): Address[] {
  const found = new Set<string>()
  for (const log of logs) {
    const [topic, walletTopic] = log.topics ?? []
    if (!topic || !USE_TOPICS.includes(topic.toLowerCase() as (typeof USE_TOPICS)[number])) continue
    if (!walletTopic || !/^0x[0-9a-fA-F]{64}$/.test(walletTopic)) continue
    const wallet = `0x${walletTopic.slice(-40)}`
    if (/^0x0{40}$/.test(wallet)) continue
    found.add(wallet.toLowerCase())
  }
  return [...found].map((wallet) => getAddress(wallet))
}

/** Inclusive block ranges of at most `size` blocks, for RPCs that cap eth_getLogs. */
export function chunkRanges(fromBlock: number, toBlock: number, size: number): [number, number][] {
  if (size < 1 || toBlock < fromBlock) return []
  const ranges: [number, number][] = []
  for (let start = fromBlock; start <= toBlock; start += size) {
    ranges.push([start, Math.min(start + size - 1, toBlock)])
  }
  return ranges
}

/** 0x1234…cdef, the way wallets are shown in the table. */
export function truncateAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address
}
