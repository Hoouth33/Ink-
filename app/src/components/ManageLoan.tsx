import { m } from 'framer-motion'
import { useState, type ReactNode } from 'react'
import { useProtocol } from '../data/ProtocolProvider'
import {
  aprFromRate,
  fmtBps,
  fmtEth,
  fmtWadPct,
  fmt,
  GAS_RESERVE,
  maxBig,
  minBig,
  parseAmount,
  toInput,
} from '../lib/format'
import {
  maxBorrowAmount,
  maxCollateralWithdrawal,
  maxWithdrawableCollateral,
  repayAllValue,
} from '../lib/risk'
import { MIN_LOAN, priceCushionBps } from '../lib/loan'
import { tabTransition } from '../lib/motion'
import { useTx } from '../lib/useTx'
import { AmountInput } from './AmountInput'
import { Cushion } from './Cushion'
import { hasAckedNftWarning, NftWarningModal } from './NftWarning'
import { Alert, Row, Stat } from './Stat'
import { WalletButton } from './WalletButton'

type Tab = 'deposit' | 'borrow' | 'repay' | 'withdraw'
const tabs = (symbol: string): { id: Tab; label: string }[] => [
  { id: 'repay', label: 'Repay' },
  { id: 'deposit', label: `Add ${symbol}` },
  { id: 'borrow', label: 'More ETH' },
  { id: 'withdraw', label: `${symbol} back` },
]

/** An open position: what you owe, how far the collateral can fall, and the four things you can do. */
export function ManageLoan({ startWith, onNewLoan, onEmptied }: { startWith: Tab; onNewLoan: () => void; onEmptied: () => void }) {
  const { snapshot, actions, market } = useProtocol()
  const { symbol } = market
  const tx = useTx()
  const [tab, setTab] = useState<Tab>(startWith)
  const [input, setInput] = useState('')
  const [repayAll, setRepayAll] = useState(false)
  const [showNftWarning, setShowNftWarning] = useState(false)

  if (!snapshot?.user) return null
  const token = (x: bigint) => `${fmt(x)} ${symbol}`
  const { pool, vault, oracle, user } = snapshot
  const amount = parseAmount(input)
  const notWhitelisted = vault.whitelistEnabled && !user.isWhitelisted
  const borrowBlocked = vault.borrowPaused || !oracle.safe || oracle.tokenPaused || notWhitelisted

  const switchTab = (t: Tab) => {
    setTab(t)
    setInput('')
    setRepayAll(false)
  }

  return (
    <>
      <div className="figures">
        <Stat label="You owe" value={fmtEth(user.debt, 5)} sub={user.debt > 0n ? `Costs ${fmtWadPct(aprFromRate(pool.borrowRatePerSecond))} a year today` : 'Nothing to repay'} />
        <Stat label={`${symbol} you left`} value={token(user.collateral)} sub={`Worth about ${fmtEth(user.collateralValue)}`} />
      </div>
      {user.debt > 0n && <Cushion debt={user.debt} collateral={user.collateral} vault={vault} oracle={oracle} />}
      {renderActions()}
      {user.debt === 0n && !tx.busy && (
        <button className="link" onClick={onNewLoan}>
          Get a loan instead
        </button>
      )}
      {showNftWarning && (
        <NftWarningModal
          key={user.address}
          address={user.address}
          onCancel={() => setShowNftWarning(false)}
          onAccept={() => {
            setShowNftWarning(false)
            void depositFlow()
          }}
        />
      )}
    </>
  )

  async function depositFlow() {
    if (tx.busy || !user || amount === undefined || amount === 0n || amount > user.wiredBalance ||
      oracle.tokenPaused || (vault.collateralPaused && user.debt === 0n)) return
    const deposit = { label: `Add ${symbol}`, send: () => actions.depositCollateral(amount) }
    const steps = user.wiredAllowance < amount
      ? [{ label: `Allow ${symbol}`, send: () => actions.approveWired(amount) }, deposit]
      : [deposit]
    if (await tx.runSteps(deposit.label, steps)) setInput('')
  }

  /** The position after the typed amount, for the preview. */
  function after(): { collateral: bigint; debt: bigint } | undefined {
    if (!user || amount === undefined || amount === 0n) return undefined
    const { collateral, debt } = user
    if (tab === 'deposit') return { collateral: collateral + amount, debt }
    if (tab === 'withdraw') return { collateral: maxBig(0n, collateral - amount), debt }
    if (tab === 'borrow') return { collateral, debt: debt + amount }
    return { collateral, debt: maxBig(0n, debt - amount) }
  }

  function renderActions() {
    if (!user) return null
    const withdrawable = maxWithdrawableCollateral(user, vault, oracle)
    const repayMax = user.debt === 0n ? 0n : minBig(repayAllValue(user.debt), maxBig(0n, user.ethBalance - GAS_RESERVE))

    let max: bigint
    let unit = 'ETH'
    let problem: string | undefined
    let button: string
    let question: string
    let balance: string
    let onMax: (() => void) | undefined
    let note: ReactNode = null

    switch (tab) {
      case 'deposit': {
        unit = `${symbol}`
        max = user.wiredBalance
        question = `How much ${symbol} do you want to leave as a guarantee?`
        balance = `Wallet: ${token(user.wiredBalance)}`
        button = `Add ${symbol}`
        if (oracle.tokenPaused || (vault.collateralPaused && user.debt === 0n)) problem = `Adding ${symbol} is not open right now.`
        else if (user.wiredBalance === 0n) problem = `You have no ${symbol} in this wallet.`
        else if (amount !== undefined && amount > user.wiredBalance) problem = `You have ${token(user.wiredBalance)} in your wallet.`
        note = (
          <p className="hint">
            {amount !== undefined && amount > 0n && user.wiredAllowance < amount && 'Your wallet will ask you to confirm twice. '}
            {market.nftLinked
              ? `Your ${market.nft.many} may come back with different art.`
              : `Only the fungible ${symbol} coin moves; your ${market.nft.many} stay in your wallet.`}
          </p>
        )
        break
      }
      case 'borrow': {
        max = maxBorrowAmount(user, pool)
        question = 'How much ETH do you want?'
        balance = `You can take: ${fmtEth(user.maxBorrow)}`
        button = 'Get ETH'
        if (vault.borrowPaused) problem = 'New loans are closed right now.'
        else if (!oracle.safe || oracle.tokenPaused) problem = 'New loans are paused for now.'
        else if (notWhitelisted) problem = 'This wallet cannot borrow yet.'
        else if (user.collateral === 0n) problem = `Add ${symbol} first.`
        else if (user.maxBorrow === 0n) problem = `You cannot take more ETH now. Add ${symbol}, repay a part, or wait for free ETH.`
        else if (amount !== undefined && amount > user.maxBorrow) problem = `You can take up to ${fmtEth(user.maxBorrow)} now.`
        else if (amount !== undefined && user.debt + amount < MIN_LOAN) problem = 'The smallest loan is 0.01 ETH.'
        break
      }
      case 'repay': {
        max = repayMax
        question = 'How much do you want to repay?'
        balance = `You owe: ${fmtEth(user.debt, 5)}`
        button = 'Repay ETH'
        onMax = () => {
          setInput(toInput(repayMax))
          setRepayAll(repayMax >= user.debt)
        }
        if (user.debt === 0n) problem = 'You have no loan to repay.'
        else if (amount !== undefined && amount > user.ethBalance) problem = `You have ${fmtEth(user.ethBalance)} in your wallet.`
        note = repayAll && <p className="hint">This includes a little extra for interest. What is not needed comes back to you.</p>
        break
      }
      case 'withdraw': {
        unit = `${symbol}`
        max = !oracle.safe && user.debt > 0n ? 0n : maxCollateralWithdrawal(user, vault, oracle)
        question = `How much ${symbol} do you want back?`
        balance = `Here: ${token(user.collateral)}`
        button = `Get ${symbol} back`
        if (oracle.tokenPaused) problem = `${symbol} cannot be moved right now.`
        else if (user.collateral === 0n) problem = `You have no ${symbol} here.`
        else if (!oracle.safe && user.debt > 0n) problem = `You have a loan, so ${symbol} cannot be taken out while loans are paused.`
        else if (amount !== undefined && amount > withdrawable)
          problem = user.debt > 0n ? `With your loan open, you can take back up to ${token(withdrawable)}. Repay more to get more.` : `You have ${token(user.collateral)} here.`
        break
      }
    }

    if (amount === 0n) problem = 'Enter an amount above zero.'
    else if (input.trim() && amount === undefined) problem = 'Enter a valid number, for example 1.25.'
    const next = after()
    const disabled = tx.busy || amount === undefined || amount === 0n || !!problem

    const submit = async () => {
      if (disabled || amount === undefined || amount === 0n) return
      let ok = false
      switch (tab) {
        case 'deposit':
          if (user.collateral === 0n && !hasAckedNftWarning(market.id, user.address)) {
            setShowNftWarning(true)
            return
          }
          return depositFlow()
        case 'borrow':
          ok = await tx.run('Get more ETH', () => actions.borrow(amount))
          break
        case 'repay':
          ok = await tx.run('Repay', () => actions.repay(amount))
          break
        case 'withdraw':
          ok = await tx.run(`Get ${symbol} back`, () => actions.withdrawCollateral(amount))
          break
      }
      if (ok) {
        setInput('')
        setRepayAll(false)
        // Everything repaid: the next step is taking the collateral back. Keep the success message on screen.
        if (tab === 'repay' && amount >= user.debt) setTab('withdraw')
        if (tab === 'withdraw' && amount >= user.collateral) onEmptied()
      }
    }

    return (
      <>
        <div className="tabs" role="tablist" aria-label="Loan steps">
          {tabs(symbol).map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'on' : ''} disabled={tx.busy} onClick={() => switchTab(t.id)}>
              {tab === t.id && (
                <m.span layoutId={`loan-tab-${market.id}`} className="tab-indicator" aria-hidden="true" transition={tabTransition} />
              )}
              {t.label}
            </button>
          ))}
        </div>
        <label htmlFor={`${market.id}-change`} className="field-label">
          <span>{question}</span>
          <span>{balance}</span>
        </label>
        <AmountInput
          id={`${market.id}-change`}
          unit={unit}
          value={input}
          onChange={(v) => {
            setInput(v)
            setRepayAll(false)
          }}
          disabled={tx.busy}
          max={max}
          onMax={onMax}
          problem={problem}
        />
        {note}
        {problem && <Alert id={`${market.id}-change-problem`} kind={tab === 'borrow' && borrowBlocked ? 'err' : 'warn'} title={problem} />}
        {!problem && next && (
          <div className="terms">
            <Row label="You will owe" value={fmtEth(next.debt, 5)} />
            <Row label={`${symbol} left here`} value={token(next.collateral)} />
            {next.debt > 0n && <Row label={`${symbol} can fall`} value={fmtBps(priceCushionBps(next.debt, next.collateral, vault, oracle), 0)} />}
          </div>
        )}
        <WalletButton pending={!!tx.progress} disabled={disabled} onClick={() => void submit()}>
          {button}
        </WalletButton>
      </>
    )
  }
}
