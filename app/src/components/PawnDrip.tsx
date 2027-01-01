import { useEffect, useState } from 'react'
import { m } from 'framer-motion'
import { Droplets } from 'lucide-react'
import { useAccount, useReadContracts, useWriteContract } from 'wagmi'
import { getPublicClient, simulateContract } from 'wagmi/actions'
import { pawnDripAbi } from '../abi/pawnDrip'
import { ink } from '../config/chain'
import { PAWN_DRIP, PAWN_DRIP_ALLOCATIONS_URL } from '../config/drip'
import { requireInkWallet, wagmiConfig, waitForInkTransaction } from '../config/wagmi'
import { fmt } from '../lib/format'
import { fadeUp, revealViewport } from '../lib/motion'
import { allocationsFor, parseAllocations, type DripAllocation } from '../lib/pawnDrip'
import { simulateEstimateAndSend } from '../lib/send'
import { useTx } from '../lib/useTx'
import { BusyButton } from './BusyButton'
import { Row } from './Stat'
import { SwitchNetworkButton } from './SwitchNetworkButton'

/**
 * PAWN drip card on the Points page. Renders only when VITE_PAWN_DRIP is configured; until the
 * distributor is deployed, funded and publishing epochs, the live site shows nothing here.
 *
 * Every figure is read from the contract. The connected wallet's allocations come from the
 * published allocation file (VITE_PAWN_DRIP_ALLOCATIONS_URL) and are only offered for claim
 * when the contract's own `claimable` read agrees, so a stale or wrong file can never invent
 * an amount. Without an allocation file the card says so plainly.
 */
export function PawnDrip() {
  const distributor = PAWN_DRIP
  const { address, chainId, isConnected } = useAccount()
  const wrongChain = isConnected && chainId !== ink.id
  const { writeContractAsync } = useWriteContract()
  const [allocations, setAllocations] = useState<DripAllocation[]>()
  const [allocationsError, setAllocationsError] = useState(false)

  useEffect(() => {
    if (!distributor || !PAWN_DRIP_ALLOCATIONS_URL) return
    let cancelled = false
    fetch(PAWN_DRIP_ALLOCATIONS_URL)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((json) => {
        if (!cancelled) setAllocations(parseAllocations(json))
      })
      .catch(() => {
        if (!cancelled) setAllocationsError(true)
      })
    return () => {
      cancelled = true
    }
  }, [distributor])

  const mine = address && allocations ? allocationsFor(allocations, address) : []

  const stats = useReadContracts({
    allowFailure: true,
    contracts: distributor
      ? ([
          { address: distributor, abi: pawnDripAbi, chainId: ink.id, functionName: 'epochCount' },
          { address: distributor, abi: pawnDripAbi, chainId: ink.id, functionName: 'unallocatedBudget' },
          { address: distributor, abi: pawnDripAbi, chainId: ink.id, functionName: 'allocatedOutstanding' },
          { address: distributor, abi: pawnDripAbi, chainId: ink.id, functionName: 'totalClaimed' },
        ] as const)
      : [],
    query: { enabled: !!distributor, refetchInterval: 15_000 },
  })

  const allocationReads = useReadContracts({
    allowFailure: true,
    contracts: distributor
      ? mine.flatMap((a) => [
          {
            address: distributor,
            abi: pawnDripAbi,
            chainId: ink.id,
            functionName: 'claimable',
            args: [a.epochId, a.account, a.amount, a.proof],
          } as const,
          {
            address: distributor,
            abi: pawnDripAbi,
            chainId: ink.id,
            functionName: 'claimedOf',
            args: [a.epochId, a.account],
          } as const,
          {
            address: distributor,
            abi: pawnDripAbi,
            chainId: ink.id,
            functionName: 'vestedAmount',
            args: [a.epochId, a.amount],
          } as const,
        ])
      : [],
    query: { enabled: !!distributor && mine.length > 0, refetchInterval: 15_000 },
  })

  const tx = useTx({
    mode: 'chain',
    wait: waitForInkTransaction,
    refresh: async () => {
      await Promise.all([stats.refetch(), allocationReads.refetch()])
    },
  })

  if (!distributor) return null

  const stat = (index: number) => {
    const read = stats.data?.[index]
    return read?.status === 'success' ? (read.result as bigint) : undefined
  }
  const allocationValue = (index: number) => {
    const read = allocationReads.data?.[index]
    return read?.status === 'success' ? (read.result as bigint) : undefined
  }
  const epochCount = stat(0)

  // Same send path as the rest of the site: simulate and estimate gas through the site RPC,
  // so the wallet only signs and broadcasts (mobile wallets estimate through their own RPC).
  const claim = (allocation: DripAllocation) => {
    if (!address || wrongChain) return
    void tx.run(`Claim PAWN drip, epoch ${allocation.epochId}`, async () => {
      requireInkWallet(address)
      const call = {
        address: distributor,
        abi: pawnDripAbi,
        functionName: 'claim',
        args: [allocation.epochId, allocation.account, allocation.amount, allocation.proof],
        account: address,
        chainId: ink.id,
      } as const
      return simulateEstimateAndSend({
        simulate: () => simulateContract(wagmiConfig, call),
        estimateGas: () => getPublicClient(wagmiConfig, { chainId: ink.id }).estimateContractGas(call),
        beforeWrite: () => requireInkWallet(address),
        write: (gas) => writeContractAsync({ ...call, gas }),
      })
    })
  }

  return (
    <m.section
      className="leaderboard-formula pawn-drip"
      aria-labelledby="pawn-drip-title"
      variants={fadeUp}
      initial="hidden"
      whileInView="show"
      viewport={revealViewport}
    >
      <h2 id="pawn-drip-title">
        <Droplets size={20} aria-hidden="true" /> PAWN drip
      </h2>
      <p>
        Lenders and borrowers earn PAWN for using Inkpawn, in published epochs that vest linearly. Wallets with
        mature PAWN staked earn a multiplier. Allocations are computed from on-chain use and published with each
        epoch; there is no promised rate and no promised next epoch.
      </p>
      <div className="pawn-drip-figures">
        <Row label="Epochs published" value={epochCount === undefined ? '—' : epochCount.toLocaleString('en-US')} />
        <Row label="Budget waiting for an epoch" value={`${fmt(stat(1), 0)} PAWN`} />
        <Row label="Allocated, still vesting or unclaimed" value={`${fmt(stat(2), 0)} PAWN`} />
        <Row label="Claimed so far" value={`${fmt(stat(3), 0)} PAWN`} />
      </div>

      {!PAWN_DRIP_ALLOCATIONS_URL ? (
        <p className="leaderboard-note">
          The allocation list for claiming is not published in the app yet, so there is nothing to claim here.
        </p>
      ) : allocationsError ? (
        <p className="leaderboard-note">The published allocation list could not be loaded. Try again later.</p>
      ) : !isConnected ? (
        <p className="leaderboard-note">Connect your wallet to see your allocations and claim what has vested.</p>
      ) : allocations === undefined ? (
        <p className="leaderboard-note" role="status">
          Loading the published allocations…
        </p>
      ) : mine.length === 0 ? (
        <p className="leaderboard-note">
          Your wallet has no allocation in the published epochs. Lend ETH, borrow ETH and stake PAWN to earn in
          future epochs.
        </p>
      ) : (
        <div className="pawn-drip-allocations">
          {mine.map((allocation, i) => {
            const claimable = allocationValue(i * 3)
            const claimed = allocationValue(i * 3 + 1)
            const vested = allocationValue(i * 3 + 2)
            return (
              <div key={allocation.epochId.toString()} className="pawn-drip-allocation">
                <div>
                  <strong>Epoch {allocation.epochId.toString()}</strong>
                  <span>
                    {fmt(allocation.amount, 0)} PAWN allocated · {fmt(vested, 0)} vested · {fmt(claimed, 0)} claimed
                  </span>
                </div>
                {wrongChain ? (
                  <SwitchNetworkButton className="btn btn-quiet" />
                ) : (
                  <BusyButton
                    pending={tx.busy}
                    disabled={claimable === undefined || claimable === 0n}
                    onClick={() => claim(allocation)}
                  >
                    {claimable !== undefined && claimable > 0n ? `Claim ${fmt(claimable, 0)} PAWN` : 'Nothing vested yet'}
                  </BusyButton>
                )}
              </div>
            )
          })}
        </div>
      )}
    </m.section>
  )
}
