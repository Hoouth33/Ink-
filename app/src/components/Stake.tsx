import { useConnectModal } from '@rainbow-me/rainbowkit'
import { useState } from 'react'
import type { Hash } from 'viem'
import { useAccount, useReadContracts, useSwitchChain, useWriteContract } from 'wagmi'
import { getPublicClient, simulateContract } from 'wagmi/actions'
import { pawnStakingAbi } from '../abi/pawnStaking'
import { addressUrl, ink, txUrl } from '../config/chain'
import { PAWN, PAWN_STAKING } from '../config/markets'
import { wagmiConfig } from '../config/wagmi'
import { readableError } from '../lib/errors'
import { fmt, fmtBps, fmtEth, parseAmount } from '../lib/format'
import { PAWN_TIERS } from '../lib/metrics'
import { Row } from './Stat'

const erc20Abi = [
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'account', type: 'address' }], outputs: [{ name: '', type: 'uint256' }] },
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
  {
    type: 'function',
    name: 'approve',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'spender', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [{ name: '', type: 'bool' }],
  },
] as const

type Tx =
  | { status: 'idle' }
  | { status: 'busy'; label: string }
  | { status: 'success'; label: string; hash: Hash }
  | { status: 'error'; label: string; message: string }

/**
 * Stake PAWN for a share of protocol fee revenue and a discount on loan interest, paid as a rebate.
 * Until VITE_PAWN_STAKING is set this only explains the planned tiers: staking is not live and no
 * transaction is offered, so nobody sends PAWN anywhere by mistake.
 */
export function Stake() {
  const live = PAWN_STAKING !== undefined
  return (
    <section className="stake" id="stake">
      <div className="wide">
        <h2>Stake PAWN, pay less interest</h2>
        <div>
          <p>
            Stake PAWN to share protocol fee revenue paid in ETH, and to get a discount on the interest of a loan in
            either market. The discount comes back as a rebate paid from protocol fees, so lenders still earn their
            full share. It counts after 12 hours of staking, and unstaking takes a 3 day cooldown.
          </p>
          <p>
            Protocol fee revenue is split by policy, executed by the Safe: 50% to stakers, 25% to buying PAWN back
            and burning it, and 25% to reserve and liquidity. Rebate funding comes out of fee revenue before the
            split, and stakers earn only what is actually deposited: there is no promised rate.
          </p>
          <div className="stake-tiers">
            {PAWN_TIERS.map(([threshold, bps]) => (
              <Row key={threshold.toString()} label={`${fmt(threshold, 0)} PAWN`} value={`${fmtBps(bps, 0)} off the interest`} />
            ))}
          </div>
          {live ? (
            <StakeForm />
          ) : (
            <p className="notice">
              <strong>Staking is not live yet.</strong> The vault is not deployed, so there is nowhere to stake. Do not
              send PAWN to the token address or to any address claiming to be the staking vault. This page will offer
              staking here once the real vault is deployed and configured.
            </p>
          )}
          <p className="fine">
            <a href="#docs/staking">How staking and the rebate work</a>
          </p>
        </div>
      </div>
    </section>
  )
}

function StakeForm() {
  const vault = PAWN_STAKING!
  const { address, chainId, isConnected } = useAccount()
  const wrongChain = isConnected && chainId !== ink.id
  const { openConnectModal } = useConnectModal()
  const { switchChain, isPending: switching } = useSwitchChain()
  const { writeContractAsync } = useWriteContract()
  const [input, setInput] = useState('')
  const [tx, setTx] = useState<Tx>({ status: 'idle' })

  const who = address ?? '0x0000000000000000000000000000000000000000'
  const reads = useReadContracts({
    allowFailure: true,
    contracts: [
      { address: vault, abi: pawnStakingAbi, chainId: ink.id, functionName: 'totalStaked' },
      { address: vault, abi: pawnStakingAbi, chainId: ink.id, functionName: 'stakingPaused' },
      { address: vault, abi: pawnStakingAbi, chainId: ink.id, functionName: 'positionOf', args: [who] },
      { address: vault, abi: pawnStakingAbi, chainId: ink.id, functionName: 'discountBps', args: [who] },
      { address: PAWN, abi: erc20Abi, chainId: ink.id, functionName: 'balanceOf', args: [who] },
      { address: PAWN, abi: erc20Abi, chainId: ink.id, functionName: 'allowance', args: [who, vault] },
    ],
    query: { refetchInterval: 15_000 },
  })

  const result = <T,>(i: number): T | undefined => {
    const r = reads.data?.[i] as { status: string; result?: T } | undefined
    return r?.status === 'success' ? r.result : undefined
  }
  const totalStaked = result<bigint>(0)
  const paused = result<boolean>(1)
  const position = result<{
    staked: bigint
    mature: bigint
    maturing: bigint
    maturesAt: bigint
    cooling: bigint
    cooldownEnds: bigint
    pendingRewards: bigint
    claimableRebate: bigint
  }>(2)
  const discount = result<bigint>(3)
  const balance = result<bigint>(4)
  const allowance = result<bigint>(5)
  const amount = parseAmount(input)
  const now = BigInt(Math.floor(Date.now() / 1000))
  const busy = tx.status === 'busy'

  const send = async (label: string, call: Parameters<typeof simulateContract>[1]) => {
    if (!address) return
    setTx({ status: 'busy', label })
    try {
      const full = { ...call, account: address, chainId: ink.id }
      await simulateContract(wagmiConfig, full)
      const hash = await writeContractAsync(full)
      const receipt = await getPublicClient(wagmiConfig, { chainId: ink.id }).waitForTransactionReceipt({
        hash,
        timeout: 120_000,
      })
      if (receipt.status !== 'success') throw new Error('The transaction was mined but reverted.')
      setTx({ status: 'success', label, hash })
      setInput('')
    } catch (err) {
      setTx({ status: 'error', label, message: readableError(err) })
    } finally {
      void reads.refetch()
    }
  }

  const vaultCall = (functionName: string, args?: readonly unknown[]) =>
    ({ address: vault, abi: pawnStakingAbi, functionName, args }) as Parameters<typeof simulateContract>[1]

  return (
    <div className="stake-form">
      <Row label="Total staked" value={totalStaked === undefined ? '…' : `${fmt(totalStaked, 0)} PAWN`} />
      <Row label="Staking vault" value={<a href={addressUrl(vault)} target="_blank" rel="noreferrer">View on explorer</a>} />
      {paused && <p className="notice">New stakes are paused right now. Unstaking and claiming still work.</p>}
      {address && position && (
        <>
          <Row label="Your stake" value={`${fmt(position.staked, 0)} PAWN`} />
          <Row
            label="Counting toward your tier"
            value={`${fmt(position.mature, 0)} PAWN${position.maturing > 0n ? ` (${fmt(position.maturing, 0)} still activating)` : ''}`}
          />
          <Row label="Your interest discount" value={discount === undefined ? '…' : fmtBps(discount, 0)} />
          {position.cooling > 0n && (
            <Row
              label="In cooldown"
              value={`${fmt(position.cooling, 0)} PAWN, withdrawable ${position.cooldownEnds <= now ? 'now' : `from ${new Date(Number(position.cooldownEnds) * 1000).toLocaleString()}`}`}
            />
          )}
          <Row label="ETH rewards to claim" value={fmtEth(position.pendingRewards)} />
          <Row label="ETH rebate to claim" value={fmtEth(position.claimableRebate)} />
          <Row label="PAWN in your wallet" value={balance === undefined ? '…' : `${fmt(balance, 0)} PAWN`} />
        </>
      )}
      <label className="stake-amount">
        <span>Amount of PAWN</span>
        <input
          inputMode="decimal"
          placeholder="250000"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          disabled={busy}
        />
      </label>
      <div className="stake-actions">
        {!isConnected ? (
          <button className="btn" onClick={openConnectModal}>
            Connect wallet to stake
          </button>
        ) : wrongChain ? (
          <button className="btn" disabled={switching} onClick={() => switchChain({ chainId: ink.id })}>
            Switch to the Ink network
          </button>
        ) : (
          <>
            {amount !== undefined && amount > 0n && (allowance ?? 0n) < amount ? (
              <button
                className="btn"
                disabled={busy}
                onClick={() =>
                  void send('Allow PAWN', {
                    address: PAWN,
                    abi: erc20Abi,
                    functionName: 'approve',
                    args: [vault, amount],
                  } as Parameters<typeof simulateContract>[1])
                }
              >
                Allow Inkpawn to use {fmt(amount, 0)} PAWN
              </button>
            ) : (
              <button
                className="btn"
                disabled={busy || paused || amount === undefined || amount === 0n}
                onClick={() => amount && void send('Stake PAWN', vaultCall('stake', [amount]))}
              >
                Stake PAWN
              </button>
            )}
            <button
              className="btn"
              disabled={busy || amount === undefined || amount === 0n || !position || amount > position.staked}
              onClick={() => amount && void send('Request unstake', vaultCall('requestUnstake', [amount]))}
            >
              Request unstake
            </button>
            {position && position.cooling > 0n && position.cooldownEnds > now && (
              <button className="btn" disabled={busy} onClick={() => void send('Cancel unstake', vaultCall('cancelUnstake'))}>
                Cancel unstake
              </button>
            )}
            {position && position.cooling > 0n && position.cooldownEnds <= now && (
              <button className="btn" disabled={busy} onClick={() => void send('Withdraw PAWN', vaultCall('withdraw'))}>
                Withdraw {fmt(position.cooling, 0)} PAWN
              </button>
            )}
            {position && position.pendingRewards > 0n && (
              <button className="btn" disabled={busy} onClick={() => void send('Claim rewards', vaultCall('claimRewards'))}>
                Claim {fmtEth(position.pendingRewards)} rewards
              </button>
            )}
            {position && position.claimableRebate > 0n && (
              <button className="btn" disabled={busy} onClick={() => void send('Claim rebate', vaultCall('claimRebate'))}>
                Claim {fmtEth(position.claimableRebate)} rebate
              </button>
            )}
          </>
        )}
      </div>
      {tx.status === 'busy' && (
        <div className="tx tx-info" role="status">
          <span className="spinner" /> {tx.label}: confirm in your wallet…
        </div>
      )}
      {tx.status === 'success' && (
        <div className="tx tx-ok" role="status">
          ✓ {tx.label}: done.{' '}
          <a href={txUrl(tx.hash)} target="_blank" rel="noreferrer">
            View on explorer ↗
          </a>
        </div>
      )}
      {tx.status === 'error' && (
        <div className="tx tx-err" role="alert">
          ✕ {tx.label} did not go through. {tx.message}
        </div>
      )}
    </div>
  )
}
