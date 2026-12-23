import { useCallback, useMemo } from 'react'
import type { Hash } from 'viem'
import { useAccount, useBalance, useReadContracts, useWriteContract } from 'wagmi'
import { readContract, waitForTransactionReceipt } from 'wagmi/actions'
import { oracleAbi } from '../abi/oracle'
import { poolAbi } from '../abi/pool'
import { vaultAbi } from '../abi/vault'
import { chimeraTokenAbi } from '../abi/chimeraToken'
import { CONTRACTS } from '../config/addresses'
import { ink } from '../config/chain'
import { wagmiConfig } from '../config/wagmi'
import type { Protocol, ProtocolActions, Snapshot } from './types'

/** The token interface has no `allowance`; this is the standard ERC20 view. */
const allowanceAbi = [
  {
    type: 'function',
    name: 'allowance',
    stateMutability: 'view',
    inputs: [
      { name: 'owner', type: 'address' },
      { name: 'spender', type: 'address' },
    ],
    outputs: [{ name: '', type: 'uint256' }],
  },
] as const

const REFETCH_MS = 15_000

type Result = { status: 'success'; result: unknown } | { status: 'failure'; error: Error }

/** On-chain data layer. Only mounted when all contract addresses are configured. */
export function useChainProtocol(): Protocol {
  const c = CONTRACTS!
  const { address, chainId, isConnected } = useAccount()
  const wrongChain = isConnected && chainId !== ink.id
  const pool = { address: c.pool, abi: poolAbi, chainId: ink.id } as const
  const vault = { address: c.vault, abi: vaultAbi, chainId: ink.id } as const
  const oracle = { address: c.oracle, abi: oracleAbi, chainId: ink.id } as const

  const global = useReadContracts({
    allowFailure: true,
    contracts: [
      { ...pool, functionName: 'cash' },
      { ...pool, functionName: 'totalDebt' },
      { ...pool, functionName: 'totalAssets' },
      { ...pool, functionName: 'utilization' },
      { ...pool, functionName: 'supplyRatePerSecond' },
      { ...pool, functionName: 'borrowRatePerSecond' },
      { ...vault, functionName: 'maxLtvBps' },
      { ...vault, functionName: 'liquidationLtvBps' },
      { ...vault, functionName: 'liquidationRewardBps' },
      { ...vault, functionName: 'globalDebtCap' },
      { ...vault, functionName: 'walletDebtCap' },
      { ...vault, functionName: 'whitelistEnabled' },
      { ...vault, functionName: 'borrowPaused' },
      { ...oracle, functionName: 'price' },
      { ...oracle, functionName: 'spotPrice' },
      { ...oracle, functionName: 'twapPrice' },
      { ...oracle, functionName: 'lastObservation' },
      { ...oracle, functionName: 'maxStaleness' },
      { ...pool, functionName: 'depositCap' },
    ],
    query: { refetchInterval: REFETCH_MS },
  })

  const who = address ?? '0x0000000000000000000000000000000000000000'
  const user = useReadContracts({
    allowFailure: true,
    contracts: [
      { ...pool, functionName: 'sharesOf', args: [who] },
      { address: c.wired, abi: chimeraTokenAbi, chainId: ink.id, functionName: 'balanceOf', args: [who] },
      { address: c.wired, abi: allowanceAbi, chainId: ink.id, functionName: 'allowance', args: [who, c.vault] },
      { ...vault, functionName: 'collateralOf', args: [who] },
      { ...vault, functionName: 'collateralValue', args: [who] },
      { ...pool, functionName: 'debtOf', args: [who] },
      { ...vault, functionName: 'ltvOf', args: [who] },
      { ...vault, functionName: 'maxBorrow', args: [who] },
      { ...vault, functionName: 'isWhitelisted', args: [who] },
      { ...vault, functionName: 'isLiquidatable', args: [who] },
    ],
    query: { enabled: !!address, refetchInterval: REFETCH_MS },
  })

  const shares = (user.data?.[0] as Result | undefined)?.status === 'success'
    ? ((user.data![0] as { result: bigint }).result)
    : 0n
  const supplied = useReadContracts({
    allowFailure: true,
    contracts: [{ ...pool, functionName: 'convertToAssets', args: [shares] }],
    query: { enabled: !!address, refetchInterval: REFETCH_MS },
  })

  const eth = useBalance({ address, chainId: ink.id, query: { enabled: !!address, refetchInterval: REFETCH_MS } })

  const { snapshot, error } = useMemo(() => {
    const g = global.data as Result[] | undefined
    if (!g) return { snapshot: undefined, error: global.error ? global.error.message : undefined }
    const failed = g.findIndex((r) => r.status === 'failure')
    // spotPrice/twapPrice (14, 15) are informative only; everything else is required.
    const required = g.filter((_, i) => i !== 14 && i !== 15)
    if (required.some((r) => r.status === 'failure'))
      return {
        snapshot: undefined,
        error: `Could not read the Inkwell contracts (call #${failed}). Check the configured addresses.`,
      }
    const v = (i: number) => (g[i].status === 'success' ? (g[i] as { result: unknown }).result : undefined)
    const big = (i: number) => (v(i) as bigint | undefined) ?? 0n
    const [price, safe] = v(13) as readonly [bigint, boolean]
    const snap: Snapshot = {
      pool: {
        cash: big(0),
        totalDebt: big(1),
        totalAssets: big(2),
        depositCap: big(18),
        utilization: big(3),
        supplyRatePerSecond: big(4),
        borrowRatePerSecond: big(5),
      },
      vault: {
        maxLtvBps: big(6),
        liquidationLtvBps: big(7),
        liquidationRewardBps: big(8),
        globalDebtCap: big(9),
        walletDebtCap: big(10),
        whitelistEnabled: v(11) as boolean,
        borrowPaused: v(12) as boolean,
      },
      oracle: {
        price,
        safe,
        spot: (v(14) as bigint | undefined) ?? price,
        twap: (v(15) as bigint | undefined) ?? price,
        lastObservation: big(16),
        maxStaleness: big(17),
      },
    }
    const u = user.data as Result[] | undefined
    if (address && u && !u.some((r) => r.status === 'failure')) {
      const uv = (i: number) => (u[i] as { result: unknown }).result
      const s = supplied.data?.[0] as Result | undefined
      snap.user = {
        address,
        ethBalance: eth.data?.value ?? 0n,
        shares: uv(0) as bigint,
        supplied: s?.status === 'success' ? (s.result as bigint) : 0n,
        wiredBalance: uv(1) as bigint,
        wiredAllowance: uv(2) as bigint,
        collateral: uv(3) as bigint,
        collateralValue: uv(4) as bigint,
        debt: uv(5) as bigint,
        ltvBps: uv(6) as bigint,
        maxBorrow: uv(7) as bigint,
        isWhitelisted: uv(8) as boolean,
        isLiquidatable: uv(9) as boolean,
      }
    }
    return { snapshot: snap, error: undefined }
  }, [global.data, global.error, user.data, supplied.data, eth.data, address])

  const refresh = useCallback(() => {
    void global.refetch()
    void user.refetch()
    void supplied.refetch()
    void eth.refetch()
  }, [global, user, supplied, eth])

  const { writeContractAsync } = useWriteContract()

  const actions: ProtocolActions = useMemo(
    () => ({
      deposit: (assets) =>
        writeContractAsync({ ...pool, functionName: 'deposit', value: assets }),
      withdraw: async (assets, all) => {
        if (!address) throw new Error('Connect a wallet first.')
        const shares = all
          ? await readContract(wagmiConfig, { ...pool, functionName: 'sharesOf', args: [address] })
          : await readContract(wagmiConfig, { ...pool, functionName: 'convertToShares', args: [assets] })
        if (shares === 0n) throw new Error('That amount is too small to withdraw.')
        return writeContractAsync({ ...pool, functionName: 'withdraw', args: [shares, address] })
      },
      approveWired: (amount) =>
        writeContractAsync({
          address: c.wired,
          abi: chimeraTokenAbi,
          chainId: ink.id,
          functionName: 'approve',
          args: [c.vault, amount],
        }),
      depositCollateral: (amount) =>
        writeContractAsync({ ...vault, functionName: 'depositCollateral', args: [amount] }),
      withdrawCollateral: (amount) => {
        if (!address) throw new Error('Connect a wallet first.')
        return writeContractAsync({ ...vault, functionName: 'withdrawCollateral', args: [amount, address] })
      },
      borrow: (amount) => writeContractAsync({ ...vault, functionName: 'borrow', args: [amount] }),
      repay: (value) => {
        if (!address) throw new Error('Connect a wallet first.')
        return writeContractAsync({ ...pool, functionName: 'repayFor', args: [address], value })
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [writeContractAsync, address, c.pool, c.vault, c.oracle, c.wired],
  )

  const wait = useCallback(async (hash: Hash) => {
    const receipt = await waitForTransactionReceipt(wagmiConfig, { hash, chainId: ink.id })
    if (receipt.status !== 'success') throw new Error('The transaction was mined but reverted.')
  }, [])

  return {
    mode: 'chain',
    snapshot,
    loading: global.isLoading,
    error,
    wrongChain,
    actions,
    wait,
    refresh,
  }
}
