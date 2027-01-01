import { useCallback, useEffect, useRef, useState } from 'react'
import { getAddress, type Address } from 'viem'
import { getPublicClient } from 'wagmi/actions'
import { pawnStakingAbi } from '../abi/pawnStaking'
import { poolAbi } from '../abi/pool'
import { RPC_URLS, ink } from '../config/chain'
import { MARKETS, PAWN_STAKING, USE_MOCK } from '../config/markets'
import { NFT_COLLECTIONS } from '../config/nftLoans'
import { wagmiConfig } from '../config/wagmi'
import { chunkRanges, rankWallets, USE_TOPICS, walletsFromLogs, type RankedWallet, type WalletUse } from '../lib/leaderboard'

/**
 * Leaderboard data, read from the contracts with no backend and no indexer.
 *
 * The contracts keep no list of users, so wallets are discovered from the
 * events that name them: Deposit (lender) and Borrow (borrower) on every
 * pool, Staked (staker) on the staking vault. The public Ink RPC caps
 * eth_getLogs at 1,000 blocks, so history is scanned in 1,000-block chunks,
 * batched 50 to a request. The scan starts just before the first pool was
 * deployed, so every wallet that has ever supplied, borrowed or staked is
 * found; positions are then read live (shares priced by each pool, open
 * debt, PAWN staked) and ranked by the public points formula.
 *
 * Discovered wallets and the last scanned block are cached in the browser,
 * so later visits only scan new blocks. Nothing is invented: if the scan or
 * a position read fails, the page says so instead of showing a made-up row.
 */

/** Just before the first Inkpawn pool was deployed on Ink (block 64,644,924). */
export const LEADERBOARD_START_BLOCK = 64_644_000
/** The public RPC rejects eth_getLogs ranges wider than this. */
const LOG_CHUNK_BLOCKS = 1_000
/** eth_getLogs calls per batched JSON-RPC request. */
const BATCH_CALLS = 50
/** Batched requests in flight at once. */
const BATCH_WORKERS = 4
const CACHE_KEY = 'inkpawn-leaderboard-v1'

const POOLS: Address[] = [
  ...MARKETS.flatMap((m) => (m.contracts ? [m.contracts.pool] : [])),
  ...NFT_COLLECTIONS.flatMap((c) => (c.contracts ? [c.contracts.pool] : [])),
]
const LOG_ADDRESSES: Address[] = PAWN_STAKING ? [...POOLS, PAWN_STAKING] : POOLS
const CONTRACTS_KEY = LOG_ADDRESSES.map((a) => a.toLowerCase()).join(',')

export type LeaderboardState = {
  status: 'demo' | 'loading' | 'ready' | 'error'
  rows: RankedWallet[]
  /** chunk scan progress while loading */
  progress?: { scanned: number; total: number }
  /** block the event scan reached */
  scannedToBlock?: number
  /** wallets found in events, before dropping empty positions */
  walletsFound?: number
  /** some position reads failed, so a row may understate a wallet */
  partial?: boolean
  error?: string
  refresh: () => void
}

type Cache = { key: string; wallets: string[]; scannedTo: number }

function readCache(): Cache | undefined {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return undefined
    const cache = JSON.parse(raw) as Cache
    if (cache.key !== CONTRACTS_KEY || !Array.isArray(cache.wallets) || typeof cache.scannedTo !== 'number')
      return undefined
    return cache
  } catch {
    return undefined
  }
}

function writeCache(cache: Cache) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache))
  } catch {
    // Private mode or a full store: the next visit simply scans again.
  }
}

type JsonRpcResponse = { id?: number; result?: unknown; error?: { message?: string } }

async function postBatch(url: string, payload: unknown): Promise<JsonRpcResponse[]> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!response.ok) throw new Error(`RPC answered ${response.status}`)
  const body = (await response.json()) as JsonRpcResponse | JsonRpcResponse[]
  return Array.isArray(body) ? body : [body]
}

/** One batched eth_getLogs request, trying each configured RPC in order. */
async function fetchLogBatch(ranges: [number, number][]): Promise<unknown[]> {
  const payload = ranges.map(([from, to], i) => ({
    jsonrpc: '2.0',
    id: i,
    method: 'eth_getLogs',
    params: [
      {
        address: LOG_ADDRESSES,
        topics: [USE_TOPICS],
        fromBlock: `0x${from.toString(16)}`,
        toBlock: `0x${to.toString(16)}`,
      },
    ],
  }))
  let lastError: Error | undefined
  for (const url of RPC_URLS) {
    try {
      const responses = await postBatch(url, payload)
      const logs: unknown[] = []
      for (const response of responses) {
        if (response.error || !Array.isArray(response.result))
          throw new Error(response.error?.message ?? 'RPC returned no logs')
        logs.push(...response.result)
      }
      if (responses.length !== ranges.length) throw new Error('RPC returned a short batch')
      return logs
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err))
    }
  }
  throw lastError ?? new Error('No RPC answered')
}

/** Scan Deposit/Borrow/Staked events from `fromBlock` to `toBlock` for wallets. */
async function scanWallets(
  fromBlock: number,
  toBlock: number,
  onProgress: (scanned: number, total: number) => void,
): Promise<Address[]> {
  const ranges = chunkRanges(fromBlock, toBlock, LOG_CHUNK_BLOCKS)
  const batches: [number, number][][] = []
  for (let i = 0; i < ranges.length; i += BATCH_CALLS) batches.push(ranges.slice(i, i + BATCH_CALLS))
  const wallets = new Set<string>()
  let scanned = 0
  let next = 0
  const worker = async () => {
    while (next < batches.length) {
      const batch = batches[next++]
      const logs = await fetchLogBatch(batch)
      for (const wallet of walletsFromLogs(logs as { topics?: string[] }[])) wallets.add(wallet.toLowerCase())
      scanned += batch.length
      onProgress(scanned, ranges.length)
    }
  }
  await Promise.all(Array.from({ length: Math.min(BATCH_WORKERS, batches.length) }, worker))
  return [...wallets].map((wallet) => getAddress(wallet))
}

type MulticallResult = { status: 'success'; result: unknown } | { status: 'failure'; error: Error }

/** Current supplied, borrowed and staked per wallet, summed across every pool. */
async function readPositions(wallets: Address[]): Promise<{ uses: WalletUse[]; partial: boolean }> {
  const client = getPublicClient(wagmiConfig, { chainId: ink.id })
  const perWalletPool = wallets.flatMap((wallet) =>
    POOLS.flatMap((pool) => [
      { address: pool, abi: poolAbi, functionName: 'sharesOf', args: [wallet] } as const,
      { address: pool, abi: poolAbi, functionName: 'debtOf', args: [wallet] } as const,
    ]),
  )
  const first = (await client.multicall({ allowFailure: true, contracts: perWalletPool })) as MulticallResult[]
  let partial = first.some((r) => r.status !== 'success')
  const sharesOf = (w: number, p: number) => {
    const r = first[(w * POOLS.length + p) * 2]
    return r?.status === 'success' ? (r.result as bigint) : 0n
  }
  const debtOf = (w: number, p: number) => {
    const r = first[(w * POOLS.length + p) * 2 + 1]
    return r?.status === 'success' ? (r.result as bigint) : 0n
  }
  // Price each wallet's shares in ETH with the pool itself, and read the stake.
  const priced = (await client.multicall({
    allowFailure: true,
    contracts: [
      ...wallets.flatMap((_, w) =>
        POOLS.map((pool, p) => ({ address: pool, abi: poolAbi, functionName: 'convertToAssets', args: [sharesOf(w, p)] }) as const),
      ),
      ...(PAWN_STAKING
        ? wallets.map(
            (wallet) =>
              ({ address: PAWN_STAKING as Address, abi: pawnStakingAbi, functionName: 'positionOf', args: [wallet] }) as const,
          )
        : []),
    ],
  })) as MulticallResult[]
  partial = partial || priced.some((r) => r.status !== 'success')
  const uses = wallets.map((address, w) => {
    let supplied = 0n
    let borrowed = 0n
    POOLS.forEach((_, p) => {
      const assets = priced[w * POOLS.length + p]
      if (assets?.status === 'success') supplied += assets.result as bigint
      borrowed += debtOf(w, p)
    })
    const position = PAWN_STAKING ? priced[wallets.length * POOLS.length + w] : undefined
    const staked =
      position?.status === 'success' ? ((position.result as { staked: bigint }).staked ?? 0n) : 0n
    return { address, supplied, borrowed, staked }
  })
  return { uses, partial }
}

const DEMO_ROWS: RankedWallet[] = rankWallets([
  {
    address: '0x1111111111111111111111111111111111111111',
    supplied: 1_250_000_000_000_000_000n,
    borrowed: 0n,
    staked: 5_000_000n * 10n ** 18n,
  },
  {
    address: '0x2222222222222222222222222222222222222222',
    supplied: 400_000_000_000_000_000n,
    borrowed: 120_000_000_000_000_000n,
    staked: 1_000_000n * 10n ** 18n,
  },
  {
    address: '0x3333333333333333333333333333333333333333',
    supplied: 0n,
    borrowed: 90_000_000_000_000_000n,
    staked: 250_000n * 10n ** 18n,
  },
])

export function useLeaderboard(): LeaderboardState {
  const [state, setState] = useState<Omit<LeaderboardState, 'refresh'>>(
    USE_MOCK ? { status: 'demo', rows: DEMO_ROWS } : { status: 'loading', rows: [] },
  )
  const [nonce, setNonce] = useState(0)
  const run = useRef(0)

  const refresh = useCallback(() => setNonce((n) => n + 1), [])

  useEffect(() => {
    if (USE_MOCK) return
    const mine = ++run.current
    const alive = () => run.current === mine
    setState((s) => ({ ...s, status: s.rows.length > 0 ? s.status : 'loading', error: undefined }))
    ;(async () => {
      try {
        const client = getPublicClient(wagmiConfig, { chainId: ink.id })
        const latest = Number(await client.getBlockNumber())
        const cache = readCache()
        const cachedWallets = cache?.wallets ?? []
        const fromBlock = cache && cache.scannedTo >= LEADERBOARD_START_BLOCK ? cache.scannedTo + 1 : LEADERBOARD_START_BLOCK
        const found =
          fromBlock > latest
            ? []
            : await scanWallets(fromBlock, latest, (scanned, total) => {
                if (alive()) setState((s) => ({ ...s, progress: { scanned, total } }))
              })
        const wallets = [...new Set([...cachedWallets, ...found.map((w) => w.toLowerCase())])].map((w) => getAddress(w))
        writeCache({ key: CONTRACTS_KEY, wallets: wallets.map((w) => w.toLowerCase()), scannedTo: latest })
        const { uses, partial } = await readPositions(wallets)
        if (!alive()) return
        setState({
          status: 'ready',
          rows: rankWallets(uses),
          scannedToBlock: latest,
          walletsFound: wallets.length,
          partial,
        })
      } catch (err) {
        if (!alive()) return
        setState((s) => ({
          ...s,
          status: s.rows.length > 0 ? s.status : 'error',
          progress: undefined,
          error: err instanceof Error ? err.message : 'Could not read the leaderboard from Ink.',
        }))
      }
    })()
    return () => {
      run.current++
    }
  }, [nonce])

  return { ...state, refresh }
}
