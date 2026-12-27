import { useState } from 'react'
import { useProtocol } from '../data/ProtocolProvider'
import { fmt, fmtEth, fmtWadPct, maxBig, minBig, parseAmount, toInput, WAD } from '../lib/format'
import { loanFor, MIN_LOAN, nftsLost } from '../lib/loan'
import { ratesAfter } from '../lib/rates'
import { useTx } from '../lib/useTx'
import { Cushion } from './Cushion'
import { hasAckedNftWarning, NftWarningModal } from './NftWarning'
import { NftPicker } from './NftPicker'
import { SliderField } from './SliderField'
import { Row } from './Stat'
import { TxStatus } from './TxStatus'
import { WalletButton } from './WalletButton'

/** What someone without a wallet can play with. */
const EXAMPLE_WIRED = 5n * WAD

type Step = { label: string; send: () => Promise<`0x${string}`> }

type Props = { blocked?: string; onStart: () => void; onDone: (eth: bigint) => void; onWithdraw: () => void }

/** One screen: how much WIRED to leave, how much ETH to get. Works as a simulator before a wallet is connected. */
export function NewLoan({ blocked, onStart, onDone, onWithdraw }: Props) {
  const { snapshot, actions, market } = useProtocol()
  const { symbol } = market
  const tx = useTx()
  const [wiredInput, setWiredInput] = useState<string>()
  const [ethInput, setEthInput] = useState<string>()
  const [run, setRun] = useState<{ labels: string[]; current: number }>()
  const [showNftWarning, setShowNftWarning] = useState(false)

  if (!snapshot) return null
  const { user, pool, oracle, vault } = snapshot
  const inVault = user?.collateral ?? 0n
  const owned = user ? inVault + user.wiredBalance : EXAMPLE_WIRED
  const hasWired = owned > 0n
  const top = hasWired ? owned : EXAMPLE_WIRED

  const wiredText = wiredInput ?? toInput(maxBig(inVault, minBig(top, WAD)))
  const wired = parseAmount(wiredText)
  const { max: maxEth, available } = loanFor(wired ?? 0n, snapshot)
  const half = (x: bigint) => toInput((x / 2n / 10n ** 15n) * 10n ** 15n)
  const ethText = ethInput ?? half(maxEth)
  const eth = parseAmount(ethText)

  const setWired = (v: string) => {
    setWiredInput(v)
    const next = loanFor(parseAmount(v) ?? 0n, snapshot).max
    // Keep the loan inside what the new amount allows.
    if (ethInput !== undefined && (parseAmount(ethInput) ?? 0n) > next) setEthInput(toInput(next))
  }

  let wiredProblem: string | undefined
  if (wired === undefined) wiredProblem = 'Enter a valid number, for example 1.25.'
  else if (wired > top) wiredProblem = user ? `You have ${fmt(owned)} ${symbol}.` : `This example goes up to ${fmt(top)} ${symbol}.`
  else if (wired < inVault) wiredProblem = `You already left ${fmt(inVault)} ${symbol} here.`

  let ethProblem: string | undefined
  if (eth === undefined) ethProblem = 'Enter a valid number, for example 0.25.'
  else if (!wiredProblem && maxEth < MIN_LOAN) ethProblem = `Leave a little more ${symbol}: the smallest loan is 0.01 ETH.`
  else if (eth < MIN_LOAN) ethProblem = 'The smallest loan is 0.01 ETH.'
  else if (eth > maxEth) ethProblem = `This ${symbol} allows up to ${fmtEth(maxEth)}.`

  const cannot =
    blocked ??
    (!available
      ? `${pool.cash >= MIN_LOAN * 2n ? 'The limit for all loans together has been reached' : pool.totalAssets < MIN_LOAN ? 'Nobody has lent ETH here yet, so there is nothing to borrow' : 'All the ETH is lent out'} right now. You can still see how a loan would look.`
      : undefined) ??
    (user && !hasWired ? `This wallet has no ${symbol}. The numbers below are an example.` : undefined)

  const adding = wired === undefined ? 0n : maxBig(0n, wired - inVault)
  const lost = user && adding <= user.wiredBalance ? nftsLost(user.wiredBalance, adding) : 0n
  const rate = ratesAfter(pool, { borrow: eth }).borrow
  const busy = run !== undefined

  const start = async () => {
    if (!user || wired === undefined || eth === undefined) return
    onStart()
    const steps: Step[] = []
    if (adding > 0n) {
      if (user.wiredAllowance < adding) steps.push({ label: `Allow Inkpawn to use this ${symbol}`, send: () => actions.approveWired(adding) })
      steps.push({ label: `Leave the ${symbol}`, send: () => actions.depositCollateral(adding) })
    }
    steps.push({ label: `Get ${fmtEth(eth)}`, send: () => actions.borrow(eth, adding > 0n ? wired : 0n) })
    const labels = steps.map((s) => s.label)
    for (const [i, step] of steps.entries()) {
      setRun({ labels, current: i })
      if (!(await tx.run(step.label, step.send))) return setRun(undefined)
    }
    setRun(undefined)
    onDone(eth)
  }

  return (
    <>
      <SliderField
        id={`${market.id}-amount`}
        label="I leave"
        unit={`${symbol}`}
        value={wiredText}
        onChange={setWired}
        min={inVault}
        max={top}
        decimals={2}
        disabled={busy}
        problem={wiredProblem}
      />
      <NftPicker value={wired} onPick={setWired} disabled={busy} />
      <SliderField
        id={`${market.id}-eth`}
        label="I get now"
        unit="ETH"
        value={ethText}
        onChange={setEthInput}
        min={minBig(MIN_LOAN, maxEth)}
        max={maxEth}
        decimals={3}
        disabled={busy}
        problem={wiredProblem ? undefined : ethProblem}
      />

      {!wiredProblem && !ethProblem && wired !== undefined && eth !== undefined && (
        <>
          <Cushion debt={eth} collateral={wired} vault={vault} oracle={oracle} />
          <div className="terms">
            {/* A loan the pool cannot make has no rate: it would only show the maximum. */}
            {eth <= pool.cash && (
              <>
                <Row label="Cost" value={`about ${fmtEth((eth * rate) / WAD / 12n)} a month`} />
                <Row label="Yearly rate with this loan, then it varies" value={fmtWadPct(rate)} />
              </>
            )}
            <Row label="The rate can go up to" value={`${fmtWadPct(pool.rateModel.max, 0)} a year`} />
            <Row label="Repay" value="Whenever you want" />
            {lost > 0n && <Row label="NFTs that disappear from your wallet" value={`up to ${lost}`} />}
          </div>
        </>
      )}

      {cannot && <p className="notice">{cannot}</p>}
      {run && (
        <ol className="steps" aria-label="Wallet steps">
          {run.labels.map((label, i) => (
            <li key={label} className={i < run.current ? 'done' : i === run.current ? 'now' : ''} aria-current={i === run.current ? 'step' : undefined}>
              {label}
            </li>
          ))}
        </ol>
      )}
      <WalletButton
        disabled={busy || !!cannot || !!wiredProblem || !!ethProblem}
        onClick={() => (adding > 0n && user && !hasAckedNftWarning(market.id, user.address) ? setShowNftWarning(true) : void start())}
      >
        {eth !== undefined && !ethProblem ? `Get ${fmtEth(eth)}` : 'Get ETH'}
      </WalletButton>
      <TxStatus state={tx.state} onClose={tx.reset} />
      {user && inVault > 0n && !busy && (
        <button className="link" onClick={onWithdraw}>
          Take back the {fmt(inVault)} {symbol} you left
        </button>
      )}

      {showNftWarning && user && (
        <NftWarningModal
          address={user.address}
          onCancel={() => setShowNftWarning(false)}
          onAccept={() => {
            setShowNftWarning(false)
            void start()
          }}
        />
      )}
    </>
  )
}
