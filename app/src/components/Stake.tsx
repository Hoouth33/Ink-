import { useConnectModal } from '@rainbow-me/rainbowkit'
import { m } from 'framer-motion'
import { useEffect, useState } from 'react'
import { useAccount, useReadContracts, useWriteContract } from 'wagmi'
import { getPublicClient, simulateContract } from 'wagmi/actions'
import { pawnStakingAbi } from '../abi/pawnStaking'
import { addressUrl, ink } from '../config/chain'
import { PAWN, PAWN_STAKING } from '../config/markets'
import { requireInkWallet, wagmiConfig, waitForInkTransaction } from '../config/wagmi'
import { fmt, fmtBps, fmtEth, parseAmount, toInput } from '../lib/format'
import { PAWN_TIERS } from '../lib/metrics'
import { fadeUp, revealViewport, stagger, tabTransition } from '../lib/motion'
import { simulateEstimateAndSend } from '../lib/send'
import { useTx } from '../lib/useTx'
import { BusyButton } from './BusyButton'
import { Row } from './Stat'
import { SwitchNetworkButton } from './SwitchNetworkButton'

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

type StakeAction = 'stake' | 'unstake'

/**
 * Stake PAWN for a share of protocol fee revenue and a discount on loan interest, paid as a rebate.
 * Until VITE_PAWN_STAKING is set this only explains the planned tiers: staking is not live and no
 * transaction is offered, so nobody sends PAWN anywhere by mistake.
 */
export function Stake() {
  return (
    <section className="stake" id="stake" aria-labelledby="stake-title">
      <m.div
        className="wide stake-layout"
        variants={stagger}
        initial="hidden"
        whileInView="show"
        viewport={revealViewport}
      >
        <m.header className="stake-intro" variants={fadeUp}>
          <img className="stake-art" src={`${import.meta.env.BASE_URL}pawn-staking.webp`} alt="" width="1152" height="768" loading="lazy" />
          <h2 id="stake-title">Stake PAWN, pay less interest</h2>
          <p>Share in protocol fees paid in ETH and receive an interest rebate on loans in the fungible-token markets. NFT loans do not earn the rebate.</p>
        </m.header>
        <m.div className="stake-panel" variants={fadeUp}>
          {PAWN_STAKING ? (
            <StakeForm />
          ) : (
            <>
              <h3>Manage stake</h3>
              <p className="notice">This build has no staking vault configured. Use the official staking page to stake PAWN.</p>
            </>
          )}
        </m.div>
        <m.div className="stake-learning" variants={fadeUp}>
          <section className="stake-tier-guide" aria-labelledby="stake-tiers-title">
            <h3 id="stake-tiers-title">Loan interest discount</h3>
            <dl className="stake-tiers">
              {PAWN_TIERS.map(([threshold, bps]) => (
                <div key={threshold.toString()}>
                  <dt>{fmt(threshold, 0)} PAWN</dt>
                  <dd>{fmtBps(bps, 0)}</dd>
                </div>
              ))}
            </dl>
            <dl className="stake-timing">
              <div><dt>Tier activation</dt><dd>12 hours</dd></div>
              <div><dt>Unstake cooldown</dt><dd>3 days</dd></div>
            </dl>
          </section>
          <details className="details stake-fees">
            <summary>How fees and rebates work</summary>
            <p>
              Interest discounts are paid back as ETH rebates from protocol fees. Lenders still earn their full share.
              After funding rebates, the Safe splits fee revenue by policy. Stakers receive 50%, buybacks and burns get
              25%, and reserve and liquidity get 25%. Deposited rewards stream to stakers over 7 days, in proportion to stake and time staked, so rewards depend on what is deposited and how long you stay staked.
            </p>
            <a href="#docs/staking">Read the staking docs</a>
          </details>
        </m.div>
      </m.div>
    </section>
  )
}

function StakeForm() {
  const vault = PAWN_STAKING!
  const { address, chainId, isConnected } = useAccount()
  const wrongChain = isConnected && chainId !== ink.id
  const { openConnectModal } = useConnectModal()
  const { writeContractAsync } = useWriteContract()
  const [action, setAction] = useState<StakeAction>('stake')
  const [input, setInput] = useState('')
  const [cooldownCompleted, setCooldownCompleted] = useState<bigint>()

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
  const tx = useTx({ mode: 'chain', wait: waitForInkTransaction, refresh: reads.refetch })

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
    cooling: bigint
    cooldownEnds: bigint
    pendingRewards: bigint
    claimableRebate: bigint
  }>(2)
  const discount = result<bigint>(3)
  const balance = result<bigint>(4)
  const allowance = result<bigint>(5)
  const amount = parseAmount(input)
  const cooldownEnds = position?.cooldownEnds
  const cooldownReady = cooldownEnds !== undefined && (
    cooldownEnds === cooldownCompleted || cooldownEnds <= BigInt(Math.floor(Date.now() / 1000))
  )

  useEffect(() => {
    if (cooldownEnds === undefined) return
    const ms = Number(cooldownEnds) * 1000 - Date.now()
    if (ms <= 0) return
    const timer = setTimeout(() => setCooldownCompleted(cooldownEnds), ms)
    return () => clearTimeout(timer)
  }, [cooldownEnds])
  const { busy, progress } = tx
  const staking = action === 'stake'
  const available = staking ? balance : position?.staked
  const tooMuch = amount !== undefined && available !== undefined && amount > available
  const problem = input.trim() && amount === undefined
    ? 'Enter a valid PAWN amount.'
    : tooMuch ? staking ? 'This amount exceeds your PAWN balance.' : 'This amount exceeds your stake.' : undefined
  const needsApproval = staking && amount !== undefined && allowance !== undefined && allowance < amount
  const canSend = !busy && !problem && available !== undefined && amount !== undefined && amount > 0n
    && (staking ? paused === false && allowance !== undefined : position !== undefined)
  const accountIncomplete = isConnected && (!position || balance === undefined || allowance === undefined || discount === undefined)
  const readsIncomplete = reads.isError || (reads.data && (totalStaked === undefined || paused === undefined || accountIncomplete))

  const send = async (label: string, call: Parameters<typeof simulateContract>[1]) => {
    if (!address || wrongChain) return
    const ok = await tx.run(label, async () => {
      requireInkWallet(address)
      const full = { ...call, account: address, chainId: ink.id }
      return simulateEstimateAndSend({
        simulate: () => simulateContract(wagmiConfig, full),
        estimateGas: () => getPublicClient(wagmiConfig, { chainId: ink.id }).estimateContractGas(full),
        beforeWrite: () => requireInkWallet(address),
        write: (gas) => writeContractAsync({ ...full, gas }),
      })
    })
    if (ok && (call.functionName === 'stake' || call.functionName === 'requestUnstake')) setInput('')
  }

  const vaultCall = (functionName: string, args?: readonly unknown[]) =>
    ({ address: vault, abi: pawnStakingAbi, functionName, args }) as Parameters<typeof simulateContract>[1]

  const submit = () => {
    if (!canSend || amount === undefined) return
    if (!staking) {
      void send('Request unstake', vaultCall('requestUnstake', [amount]))
    } else if (needsApproval) {
      void send('Allow PAWN', {
        address: PAWN,
        abi: erc20Abi,
        functionName: 'approve',
        args: [vault, amount],
      } as Parameters<typeof simulateContract>[1])
    } else {
      void send('Stake PAWN', vaultCall('stake', [amount]))
    }
  }

  return (
    <div className="stake-form">
      <header>
        <h3>Manage stake</h3>
        <a href={addressUrl(vault)} target="_blank" rel="noreferrer">View vault on explorer</a>
      </header>
      <dl className="stake-total">
        <dt>Total staked</dt>
        <dd>{totalStaked === undefined ? '—' : <>{fmt(totalStaked, 0)}<span className="unit"> PAWN</span></>}</dd>
      </dl>
      {paused && <p className="notice">New stakes are paused right now. Unstaking and claiming still work.</p>}
      {readsIncomplete && (
        <p className="notice" role="status">Some staking data is unavailable. Retrying every few seconds.</p>
      )}

      <div className="tabs stake-tabs" role="group" aria-label="Staking action">
        {(['stake', 'unstake'] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            className={action === mode ? 'on' : ''}
            aria-pressed={action === mode}
            disabled={busy}
            onClick={() => setAction(mode)}
          >
            {action === mode && (
              <m.span layoutId="stake-tab" className="tab-indicator" aria-hidden="true" transition={tabTransition} />
            )}
            {mode === 'stake' ? 'Stake' : 'Unstake'}
          </button>
        ))}
      </div>

      <div className="stake-field">
        <label className="field-label" htmlFor="stake-amount">
          {staking ? 'Amount to stake' : 'Amount to unstake'}
        </label>
        <div className="amount">
          <input
            id="stake-amount"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={busy}
            aria-invalid={!!problem}
            aria-describedby={problem ? 'stake-amount-problem' : 'stake-balance'}
          />
          <span className="amount-unit">PAWN</span>
          {isConnected && available !== undefined && available > 0n && (
            <button className="stake-max" type="button" disabled={busy} onClick={() => setInput(toInput(available))}>Max</button>
          )}
        </div>
        <p id="stake-balance" className="hint">
          {staking ? 'Wallet balance' : 'Available to unstake'} · {isConnected && available !== undefined ? `${fmt(available)} PAWN` : '—'}
        </p>
        {!staking && position && position.cooling > 0n && (
          <p className="hint">A new unstake request restarts the cooldown for all PAWN already cooling.</p>
        )}
        {problem && <p id="stake-amount-problem" className="problem">{problem}</p>}
      </div>
      {!isConnected ? (
        <button type="button" className="btn btn-block" disabled={busy} onClick={openConnectModal}>Connect wallet to stake</button>
      ) : wrongChain ? (
        <SwitchNetworkButton className="btn btn-block" />
      ) : (
        <BusyButton
          className="btn btn-block"
          pending={!!progress && ['Stake PAWN', 'Request unstake', 'Allow PAWN'].includes(progress.label)}
          pendingLabel="Transaction in progress…"
          disabled={!canSend}
          onClick={submit}
        >
          {staking ? needsApproval ? 'Approve PAWN' : 'Stake PAWN' : 'Request unstake'}
        </BusyButton>
      )}
      {isConnected && position && (
        <section className="stake-position" aria-labelledby="stake-position-title">
          <h4 id="stake-position-title">Your position</h4>
          <Row label="Your stake" value={`${fmt(position.staked, 0)} PAWN`} />
          <Row
            label="Counting toward your tier"
            value={`${fmt(position.mature, 0)} PAWN${position.maturing > 0n ? ` (${fmt(position.maturing, 0)} still activating)` : ''}`}
          />
          <Row label="Your interest discount" value={discount === undefined ? '—' : fmtBps(discount, 0)} />
          {position.cooling > 0n && (
            <Row
              label="In cooldown"
              value={`${fmt(position.cooling, 0)} PAWN, withdrawable ${cooldownReady ? 'now' : `from ${new Date(Number(position.cooldownEnds) * 1000).toLocaleString()}`}`}
            />
          )}
          <Row label="ETH rewards to claim" value={fmtEth(position.pendingRewards)} />
          <Row label="ETH rebate to claim" value={fmtEth(position.claimableRebate)} />
          {!wrongChain && (
            <div className="stake-claims">
              {position.cooling > 0n && (!cooldownReady ? (
                <BusyButton className="btn btn-quiet" pending={progress?.label === 'Cancel unstake'} disabled={busy} onClick={() => void send('Cancel unstake', vaultCall('cancelUnstake'))}>
                  Cancel unstake
                </BusyButton>
              ) : (
                <BusyButton className="btn btn-quiet" pending={progress?.label === 'Withdraw PAWN'} disabled={busy} onClick={() => void send('Withdraw PAWN', vaultCall('withdraw'))}>
                  Withdraw {fmt(position.cooling, 0)} PAWN
                </BusyButton>
              ))}
              {position.pendingRewards > 0n && (
                <BusyButton className="btn btn-quiet" pending={progress?.label === 'Claim rewards'} disabled={busy} onClick={() => void send('Claim rewards', vaultCall('claimRewards'))}>
                  Claim {fmtEth(position.pendingRewards)} rewards
                </BusyButton>
              )}
              {position.claimableRebate > 0n && (
                <BusyButton className="btn btn-quiet" pending={progress?.label === 'Claim rebate'} disabled={busy} onClick={() => void send('Claim rebate', vaultCall('claimRebate'))}>
                  Claim {fmtEth(position.claimableRebate)} rebate
                </BusyButton>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  )
}
