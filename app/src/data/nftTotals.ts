import { useAccount, useReadContracts } from 'wagmi'
import { nftOracleAbi, nftPoolAbi, nftVaultAbi } from '../abi/nftVault'
import { ink } from '../config/chain'
import { USE_MOCK } from '../config/markets'
import { NFT_COLLECTIONS } from '../config/nftLoans'
import { aprFromRate } from '../lib/format'
import { referenceValuePerNft } from '../lib/nftLoans'
import type { NftPoolRead } from '../lib/metrics'

const REFETCH_MS = 15_000
const ZERO = '0x0000000000000000000000000000000000000000' as const
/** Reads per collection in the batch below. */
const PER_COLLECTION = 10

type Result = { status: 'success'; result: unknown } | { status: 'failure'; error: Error }

/**
 * Protocol totals for the literal-NFT pools, read on-chain from the pools configured by
 * env (VITE_NFT_<COLLECTION>_POOL/_VAULT). Empty when no NFT market is configured or in
 * demo mode, so totals then cover the fungible markets only, exactly as before.
 */
export function useNftPoolReads(): NftPoolRead[] {
  const { address } = useAccount()
  const who = address ?? ZERO
  const enabled = !USE_MOCK && NFT_COLLECTIONS.length > 0

  const reads = useReadContracts({
    allowFailure: true,
    contracts: NFT_COLLECTIONS.flatMap((c) => {
      const pool = { address: c.contracts!.pool, abi: nftPoolAbi, chainId: ink.id } as const
      const vault = { address: c.contracts!.vault, abi: nftVaultAbi, chainId: ink.id } as const
      return [
        { ...pool, functionName: 'totalAssets' },
        { ...pool, functionName: 'totalDebt' },
        { ...pool, functionName: 'cash' },
        { ...vault, functionName: 'totalNfts' },
        { ...vault, functionName: 'referenceBps' },
        { address: c.oracle, abi: nftOracleAbi, chainId: ink.id, functionName: 'price' },
        { ...pool, functionName: 'sharesOf', args: [who] },
        { ...pool, functionName: 'debtOf', args: [who] },
        { ...vault, functionName: 'collateralValue', args: [who] },
        { ...pool, functionName: 'supplyRatePerSecond' },
      ]
    }),
    query: { enabled, refetchInterval: REFETCH_MS },
  })

  const data = reads.data as Result[] | undefined
  const at = <T,>(collection: number, offset: number): T | undefined => {
    const r = data?.[collection * PER_COLLECTION + offset]
    return r?.status === 'success' ? (r.result as T) : undefined
  }

  // What the connected wallet's lender shares are worth now, priced by each pool itself.
  const suppliedReads = useReadContracts({
    allowFailure: true,
    contracts: NFT_COLLECTIONS.map((c, i) => ({
      address: c.contracts!.pool,
      abi: nftPoolAbi,
      chainId: ink.id,
      functionName: 'convertToAssets',
      args: [at<bigint>(i, 6) ?? 0n],
    })),
    query: { enabled: enabled && !!address, refetchInterval: REFETCH_MS },
  })
  const suppliedData = suppliedReads.data as Result[] | undefined

  if (!enabled) return []

  return NFT_COLLECTIONS.map((_, i) => {
    const totalNfts = at<bigint>(i, 3)
    const referenceBps = at<bigint>(i, 4)
    const oracle = at<readonly [bigint, boolean]>(i, 5)
    const collateralValue =
      totalNfts !== undefined && referenceBps !== undefined && oracle !== undefined
        ? totalNfts * referenceValuePerNft(oracle[0], referenceBps)
        : undefined
    const shares = at<bigint>(i, 6)
    const userSupplied =
      suppliedData?.[i]?.status === 'success' ? (suppliedData[i].result as bigint) : undefined
    const userBorrowed = at<bigint>(i, 7)
    const userCollateral = at<bigint>(i, 8)
    const supplyRate = at<bigint>(i, 9)
    return {
      supplied: at<bigint>(i, 0),
      borrowed: at<bigint>(i, 1),
      cash: at<bigint>(i, 2),
      collateralValue,
      loading: reads.isLoading,
      error: reads.isError && !data ? 'Could not read this NFT pool.' : undefined,
      stale: !!data && reads.isError,
      user:
        address && shares !== undefined && userSupplied !== undefined && userBorrowed !== undefined && userCollateral !== undefined
          ? {
              supplied: userSupplied,
              borrowed: userBorrowed,
              collateralValue: userCollateral,
              shares,
              supplyApr: supplyRate === undefined ? undefined : aprFromRate(supplyRate),
            }
          : undefined,
    }
  })
}
