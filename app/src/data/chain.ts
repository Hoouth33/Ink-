import { useCallback, useMemo, useRef } from 'react'
import { isAddressEqual, type Abi, type Address, type Hash } from 'viem'
import { useAccount, useBalance, useReadContracts, useWriteContract } from 'wagmi'
import { getPublicClient, readContract, simulateContract } from 'wagmi/actions'
import { oracleAbi } from '../abi/oracle'
import { poolAbi } from '../abi/pool'
import { vaultAbi } from '../abi/vault'
import { chimeraTokenAbi } from '../abi/chimeraToken'
import type { Market } from '../config/markets'
import { ink } from '../config/chain'
import { wagmiConfig } from '../config/wagmi'
import type { AccountStatus, Protocol, ProtocolActions, Snapshot, UserState } from './types'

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

/** Calls that never use a price, so a new oracle does not affect them. */
const NEEDS_NO_PRICE = ['repayFor', 'withdraw', 'approve', 'depositCollateral']

/** Only on QUOTRON. */
const transfersOpenAbi = [
  { type: 'function', name: 'transfersOpen', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'bool' }] },
] as const

const REFETCH_MS = 15_000

const TX_TIMEOUT_MS = 120_000

type Result = { status: 'success'; result: unknown } | { status: 'failure'; error: Error }
type Call = { address: Address; abi: Abi; functionName: string; args?: readonly unknown[]; value?: bigint }

const allOk = (results: Result[]) => results.every((r) => r.status === 'success')

/** The newest defined value for `key`, so one failed refresh does not blank the screen. */
function useLastGood<T>(value: T | undefined, key: string): T | undefined {
  const last = useRef<{ key: string; value: T }>(undefined)
  if (value !== undefined) last.current = { key, value }
  return last.current?.key === key ? last.current.value : undefined
}

/** On-chain data layer. Only mounted when all contract addresses are configured. */
export function useChainProtocol(market: Market): Protocol {
  const c = { ...market.contracts!, token: market.token }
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
      { ...oracle, functionName: 'liquidationPrice' },
      { ...vault, functionName: 'oracle' },
      { ...vault, functionName: 'pool' },
      { ...vault, functionName: 'collateralPaused' },
      { ...pool, functionName: 'baseRateApr' },
      { ...pool, functionName: 'kinkRateApr' },
      { ...pool, functionName: 'maxRateApr' },
      { ...pool, functionName: 'kinkUtilization' },
      { ...pool, functionName: 'reserveFactorBps' },
      { ...vault, functionName: 'WIRED' },
      { address: c.token, abi: transfersOpenAbi, chainId: ink.id, functionName: 'transfersOpen' },
      { ...vault, functionName: 'totalCollateral' },
    ],
    query: { refetchInterval: REFETCH_MS },
  })

  const who = address ?? '0x0000000000000000000000000000000000000000'
  const user = useReadContracts({
    allowFailure: true,
    contracts: [
      { ...pool, functionName: 'sharesOf', args: [who] },
      { address: c.token, abi: chimeraTokenAbi, chainId: ink.id, functionName: 'balanceOf', args: [who] },
      { address: c.token, abi: allowanceAbi, chainId: ink.id, functionName: 'allowance', args: [who, c.vault] },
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

  const freshGlobal = useMemo(() => {
    const g = global.data as Result[] | undefined
    // spotPrice/twapPrice (14, 15) are informative only, and only QUOTRON has transfersOpen (29).
    if (!g || !allOk(g.filter((_, i) => i !== 14 && i !== 15 && i !== 29))) return undefined
    const v = <T,>(i: number) => (g[i].status === 'success' ? (g[i].result as T) : undefined)
    const big = (i: number) => v<bigint>(i)!
    const [price, safe] = v<readonly [bigint, boolean]>(13)!
    const state: Omit<Snapshot, 'user'> = {
      pool: {
        cash: big(0),
        totalDebt: big(1),
        totalAssets: big(2),
        depositCap: big(18),
        utilization: big(3),
        supplyRatePerSecond: big(4),
        borrowRatePerSecond: big(5),
        rateModel: { base: big(23), atKink: big(24), max: big(25), kink: big(26), reserveBps: big(27) },
      },
      vault: {
        maxLtvBps: big(6),
        liquidationLtvBps: big(7),
        liquidationRewardBps: big(8),
        globalDebtCap: big(9),
        walletDebtCap: big(10),
        whitelistEnabled: v<boolean>(11)!,
        borrowPaused: v<boolean>(12)!,
        collateralPaused: v<boolean>(22)!,
        totalCollateral: big(30),
      },
      oracle: {
        price,
        safe,
        spot: v<bigint>(14) ?? price,
        twap: v<bigint>(15) ?? price,
        lastObservation: big(16),
        maxStaleness: big(17),
        liquidationPrice: v<readonly [bigint, boolean]>(19)![0],
        tokenPaused: v<boolean>(29) === false,
      },
    }
    return {
      state,
      oracleMatches: isAddressEqual(v<Address>(20)!, c.oracle),
      // A vault for another token would take the wrong approvals, so it counts as another pool.
      poolMatches: isAddressEqual(v<Address>(21)!, c.pool) && isAddressEqual(v<Address>(28)!, c.token),
    }
  }, [global.data, c.oracle, c.pool, c.token])

  const freshUser = useMemo((): UserState | undefined => {
    const u = user.data as Result[] | undefined
    const s = supplied.data?.[0] as Result | undefined
    // Wait for every read: a missing balance must never be shown as zero.
    if (!address || !u || !allOk(u) || s?.status !== 'success' || !eth.data) return undefined
    const v = <T,>(i: number) => (u[i] as { result: unknown }).result as T
    return {
      address,
      ethBalance: eth.data.value,
      shares: v(0),
      supplied: s.result as bigint,
      wiredBalance: v(1),
      wiredAllowance: v(2),
      collateral: v(3),
      collateralValue: v(4),
      debt: v(5),
      ltvBps: v(6),
      maxBorrow: v(7),
      isWhitelisted: v(8),
      isLiquidatable: v(9),
    }
  }, [address, user.data, supplied.data, eth.data])

  const goodGlobal = useLastGood(freshGlobal, 'global')
  const goodUser = useLastGood(freshUser, address ?? '')
  const snapshot = useMemo<Snapshot | undefined>(
    () => goodGlobal && { ...goodGlobal.state, user: address ? goodUser : undefined },
    [goodGlobal, goodUser, address],
  )

  const globalFailed = global.isError || (!!global.data && !freshGlobal)
  const userFailed =
    !!address &&
    (user.isError || supplied.isError || eth.isError || [user.data, supplied.data].some((d) => d && !allOk(d as Result[])))
  const account: AccountStatus = !address ? 'disconnected' : goodUser ? 'ready' : userFailed ? 'error' : 'loading'
  let error: string | undefined
  const poolMatches = goodGlobal?.poolMatches ?? false
  const oracleMatches = goodGlobal?.oracleMatches ?? false
  if (goodGlobal && !(poolMatches && oracleMatches))
    error = `This site is out of date with the contracts. ${poolMatches ? 'You can repay, add collateral and take ETH out, but nothing else' : 'Nothing can be sent'} until it is updated.`
  else if (!goodGlobal && globalFailed)
    error = 'Could not reach the Inkpawn contracts on Ink. Retrying every few seconds.'

  const refresh = useCallback(() => {
    void global.refetch()
    void user.refetch()
    void supplied.refetch()
    void eth.refetch()
  }, [global, user, supplied, eth])

  const { writeContractAsync } = useWriteContract()

  const actions: ProtocolActions = useMemo(() => {
    /**
     * Simulates first, so a call that would revert shows its reason and costs nothing. `account` ties the
     * transaction to the wallet on screen: it fails if the user has switched to another one.
     */
    const send = async (call: Call): Promise<Hash> => {
      if (!address) throw new Error('Connect a wallet first.')
      // With another pool even a repayment could go to the wrong place.
      if (!poolMatches || (!oracleMatches && !NEEDS_NO_PRICE.includes(call.functionName)))
        throw new Error('This site is out of date with the contracts, so nothing was sent.')
      const full = { ...call, account: address, chainId: ink.id }
      await simulateContract(wagmiConfig, full)
      // Token transfers mint NFTs whose gas cost changes from block to block; unused gas is not charged.
      const gas = await getPublicClient(wagmiConfig, { chainId: ink.id }).estimateContractGas(full)
      return writeContractAsync({ ...full, gas: (gas * 3n) / 2n })
    }
    const poolCall = { address: c.pool, abi: poolAbi as Abi }
    const vaultCall = { address: c.vault, abi: vaultAbi as Abi }
    return {
      deposit: (assets) => send({ ...poolCall, functionName: 'deposit', value: assets }),
      withdraw: async (assets, all) => {
        if (!address) throw new Error('Connect a wallet first.')
        const shares = all
          ? await readContract(wagmiConfig, { ...pool, functionName: 'sharesOf', args: [address] })
          : await readContract(wagmiConfig, { ...pool, functionName: 'convertToShares', args: [assets] })
        if (shares === 0n) throw new Error('That amount is too small to withdraw.')
        return send({ ...poolCall, functionName: 'withdraw', args: [shares, address] })
      },
      approveWired: (amount) =>
        send({ address: c.token, abi: chimeraTokenAbi as Abi, functionName: 'approve', args: [c.vault, amount] }),
      depositCollateral: async (amount) => {
        if (!address) throw new Error('Connect a wallet first.')
        // The RPC node that answers next may not have seen the approval yet.
        for (let i = 0; i < 5; i++) {
          const allowed = await readContract(wagmiConfig, {
            address: c.token,
            abi: allowanceAbi,
            chainId: ink.id,
            functionName: 'allowance',
            args: [address, c.vault],
          })
          if (allowed >= amount) break
          await new Promise((done) => setTimeout(done, 1000))
        }
        return send({ ...vaultCall, functionName: 'depositCollateral', args: [amount] })
      },
      withdrawCollateral: (amount) => send({ ...vaultCall, functionName: 'withdrawCollateral', args: [amount, address] }),
      borrow: async (amount, collateral = 0n) => {
        // Same as above: the next RPC node may not have seen the deposit yet.
        for (let i = 0; address && collateral > 0n && i < 5; i++) {
          if ((await readContract(wagmiConfig, { ...vault, functionName: 'collateralOf', args: [address] })) >= collateral) break
          await new Promise((done) => setTimeout(done, 1000))
        }
        return send({ ...vaultCall, functionName: 'borrow', args: [amount] })
      },
      repay: (value) => send({ ...poolCall, functionName: 'repayFor', args: [address], value }),
      poke: () => send({ address: c.oracle, abi: oracleAbi as Abi, functionName: 'poke' }),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [writeContractAsync, address, poolMatches, oracleMatches, c.pool, c.vault, c.oracle, c.token])

  const wait = useCallback(async (hash: Hash) => {
    let replaced = false
    const receipt = await getPublicClient(wagmiConfig, { chainId: ink.id }).waitForTransactionReceipt({
      hash,
      timeout: TX_TIMEOUT_MS,
      // "repriced" is the same transaction with a higher fee; anything else means ours never ran.
      onReplaced: ({ reason }) => (replaced = reason !== 'repriced'),
    })
    if (replaced) throw new Error('The transaction was cancelled or replaced in your wallet.')
    if (receipt.status !== 'success') throw new Error('The transaction was mined but reverted.')
  }, [])

  return {
    market,
    mode: 'chain',
    snapshot,
    loading: global.isLoading,
    error,
    stale: !!goodGlobal && (globalFailed || (!!goodUser && userFailed)),
    account,
    wrongChain,
    actions,
    wait,
    refresh,
  }
}
