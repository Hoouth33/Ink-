import { useState, type ReactNode } from 'react'
import { useProtocol } from '../data/ProtocolProvider'
import {
  aprFromRate,
  fmt,
  fmtAge,
  fmtBps,
  fmtEth,
  fmtWadPct,
  fmtWired,
  GAS_RESERVE,
  maxBig,
  minBig,
  parseAmount,
  toInput,
} from '../lib/format'
import {
  liquidationPrice,
  ltvBps,
  maxBorrowAmount,
  maxCollateralWithdrawal,
  maxWithdrawableCollateral,
  repayAllValue,
} from '../lib/risk'
import { useTx } from '../lib/useTx'
import { AmountInput } from './AmountInput'
import { ConnectGate } from './ConnectGate'
import { HealthBar } from './HealthBar'
import { hasAckedNftWarning, NftWarningModal } from './NftWarning'
import { Alert, Details, Row, Stat } from './Stat'
import { TxStatus } from './TxStatus'

/** InkpawnVault.MIN_DEBT, fixed in the contract. */
const MIN_LOAN = 10n ** 16n

type Tab = 'deposit' | 'borrow' | 'repay' | 'withdraw'
const TABS: { id: Tab; label: string }[] = [
  { id: 'deposit', label: 'Add WIRED' },
  { id: 'borrow', label: 'Take ETH' },
  { id: 'repay', label: 'Repay' },
  { id: 'withdraw', label: 'Get WIRED back' },
]

export function Borrow() {
  const { snapshot, actions } = useProtocol()
  const tx = useTx()
  const pokeTx = useTx()
  const [chosenTab, setTab] = useState<Tab>()
  const [input, setInput] = useState('')
  const [repayAll, setRepayAll] = useState(false)
  const [showNftWarning, setShowNftWarning] = useState(false)

  if (!snapshot) return null
  const { pool, vault, oracle, user } = snapshot
  // Until the user picks one, show the step that makes sense for them now.
  const tab: Tab = chosenTab ?? (!user || user.collateral === 0n ? 'deposit' : user.debt === 0n ? 'borrow' : 'repay')
  const amount = parseAmount(input)
  const globalRemaining = maxBig(0n, vault.globalDebtCap - pool.totalDebt)
  const notWhitelisted = vault.whitelistEnabled && user !== undefined && !user.isWhitelisted
  const borrowBlocked = vault.borrowPaused || !oracle.safe || notWhitelisted
  const priceStale = !oracle.safe && BigInt(Math.floor(Date.now() / 1000)) - oracle.lastObservation > oracle.maxStaleness

  const switchTab = (t: Tab) => {
    setTab(t)
    setInput('')
    setRepayAll(false)
    tx.reset()
  }

  return (
    <>
      <header className="page-head">
        <h1>Borrow ETH with your WIRED</h1>
        <p>
          Costs <strong>{fmtWadPct(aprFromRate(pool.borrowRatePerSecond))} a year</strong> at today's rate. Repay whenever you
          want. If WIRED falls too much, all the WIRED you left can be sold. <a href="#risks">See the risks</a>
        </p>
      </header>

      {!oracle.safe && !priceStale && (
        <Alert kind="err" title="New loans are paused for now">
          The WIRED price is moving too fast, or there is not enough price history yet. If you have a loan, you can repay
          or add WIRED, but not take WIRED out. Your WIRED can still be sold if your loan gets too big.
        </Alert>
      )}
      {priceStale && (
        <Alert kind="err" title="New loans are paused: the WIRED price is out of date">
          Last update: {fmtAge(oracle.lastObservation)}. Loans come back after 30 minutes of new prices. You can still repay or
          add WIRED. Anyone can help by sending a price update; it only costs the network fee.
          {user && (
            <button className="btn btn-sm" disabled={pokeTx.busy} onClick={() => void pokeTx.run('Update the price', actions.poke)}>
              Update the price
            </button>
          )}
          <TxStatus state={pokeTx.state} onClose={pokeTx.reset} />
        </Alert>
      )}
      {vault.borrowPaused && (
        <Alert kind="info" title="New loans are closed right now">
          If you already have a loan, you can repay it or add WIRED to it at any time.
        </Alert>
      )}
      {notWhitelisted && (
        <Alert kind="warn" title="This wallet cannot borrow yet">
          Loans are open only to invited wallets for now.
        </Alert>
      )}
      {user?.isLiquidatable && (
        <Alert kind="err" title="Act now: your WIRED can be sold">
          Your loan is too big for what your WIRED is worth today. Repay ETH or add WIRED now. Otherwise anyone can sell{' '}
          <strong>all</strong> of your WIRED to pay the loan and keep {fmtBps(vault.liquidationRewardBps, 0)} of it as a
          reward.
        </Alert>
      )}

      <div className="grid">
        <section className="card action">
          <ConnectGate>{user && renderActions()}</ConnectGate>
        </section>

        <div className="stack">
          {user && (user.collateral > 0n || user.debt > 0n) && (
            <section className="card">
              <h2>Your loan</h2>
              <div className="stats">
                <Stat label="WIRED you left" value={fmtWired(user.collateral)} sub={`Worth about ${fmtEth(user.collateralValue)}`} />
                <Stat label="You owe" value={fmtEth(user.debt, 5)} sub={user.debt > 0n ? 'Grows with interest' : 'Nothing to repay'} />
              </div>
              <HealthBar
                ltvBps={user.ltvBps}
                maxLtvBps={vault.maxLtvBps}
                liquidationLtvBps={vault.liquidationLtvBps}
                isLiquidatable={user.isLiquidatable}
                projectedBps={projectedLtv()}
              />
              {user.debt > 0n && (
                <p className="hint">
                  Your WIRED can be sold if 1 WIRED falls below <strong>{fmtEth(liquidationPrice(user, vault))}</strong>. Its average
                  price now is {fmtEth(oracle.liquidationPrice)}.
                </p>
              )}
            </section>
          )}
          <Details title="Prices and limits">
            <Row
              label="1 WIRED counts as"
              value={
                <>
                  {fmtEth(oracle.price)} <span className={oracle.safe ? 'pill pill-ok' : 'pill pill-err'}>{oracle.safe ? 'Price OK' : 'Paused'}</span>
                </>
              }
            />
            <Row label="Price now / 30-minute average" value={`${fmt(oracle.spot)} / ${fmt(oracle.twap)} ETH`} />
            <Row label="Last price update" value={fmtAge(oracle.lastObservation)} />
            <Row label="Borrow up to" value={`${fmtBps(vault.maxLtvBps, 0)} of your WIRED's value`} />
            <Row label="WIRED is sold at" value={`${fmtBps(vault.liquidationLtvBps, 0)} of its value`} />
            <Row label="Most for one wallet" value={fmtEth(vault.walletDebtCap, 2)} />
            <Row label="Left for everyone" value={`${fmtEth(minBig(globalRemaining, pool.cash), 3)} of ${fmt(vault.globalDebtCap, 2)}`} />
          </Details>
        </div>
      </div>

      {showNftWarning && user && (
        <NftWarningModal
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

  function projectedLtv(): bigint | undefined {
    const next = after()
    return next && ltvBps(next.collateral, next.debt, oracle.price)
  }

  async function depositFlow() {
    if (!user || amount === undefined || amount === 0n) return
    const twoSteps = user.wiredAllowance < amount
    if (twoSteps) {
      const ok = await tx.run('Step 1 of 2, allow WIRED', () => actions.approveWired(amount))
      if (!ok) return
    }
    if (await tx.run(twoSteps ? 'Step 2 of 2, add WIRED' : 'Add WIRED', () => actions.depositCollateral(amount))) {
      setInput('')
      // First time: move on to the next step, keeping the success message on screen.
      setTab(user.debt === 0n ? 'borrow' : 'deposit')
    }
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
        unit = 'WIRED'
        max = user.wiredBalance
        question = 'How much WIRED do you want to leave as a guarantee?'
        balance = `Wallet: ${fmtWired(user.wiredBalance)}`
        button = 'Add WIRED'
        if (vault.collateralPaused && user.debt === 0n) problem = 'Adding WIRED is not open right now.'
        else if (user.wiredBalance === 0n) problem = 'You have no WIRED in this wallet.'
        else if (amount !== undefined && amount > user.wiredBalance) problem = `You have ${fmtWired(user.wiredBalance)} in your wallet.`
        note = (
          <p className="hint">
            {amount !== undefined && amount > 0n && user.wiredAllowance < amount && 'Your wallet will ask you to confirm twice. '}
            Your WIRED NFTs may come back with different art.
          </p>
        )
        break
      }
      case 'borrow': {
        max = maxBorrowAmount(user, pool)
        question = 'How much ETH do you want?'
        balance = `You can take: ${fmtEth(user.maxBorrow)}`
        button = 'Take ETH'
        if (vault.borrowPaused) problem = 'New loans are closed right now.'
        else if (!oracle.safe) problem = 'New loans are paused for now.'
        else if (notWhitelisted) problem = 'This wallet cannot borrow yet.'
        else if (user.collateral === 0n) problem = 'Add WIRED first.'
        else if (user.maxBorrow === 0n) problem = 'You cannot take more ETH now. Add WIRED, repay a part, or wait for free ETH.'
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
        unit = 'WIRED'
        max = !oracle.safe && user.debt > 0n ? 0n : maxCollateralWithdrawal(user, vault, oracle)
        question = 'How much WIRED do you want back?'
        balance = `Here: ${fmtWired(user.collateral)}`
        button = 'Get WIRED back'
        if (user.collateral === 0n) problem = 'You have no WIRED here.'
        else if (!oracle.safe && user.debt > 0n) problem = 'You have a loan, so WIRED cannot be taken out while loans are paused.'
        else if (amount !== undefined && amount > withdrawable)
          problem = user.debt > 0n ? `With your loan open, you can take back up to ${fmtWired(withdrawable)}. Repay more to get more.` : `You have ${fmtWired(user.collateral)} here.`
        break
      }
    }

    if (amount === 0n) problem = 'Enter an amount above zero.'
    else if (input.trim() && amount === undefined) problem = 'Enter a valid number, for example 1.25.'
    const next = after()
    const disabled = tx.busy || amount === undefined || amount === 0n || !!problem

    const submit = async () => {
      if (amount === undefined || amount === 0n) return
      let ok = false
      switch (tab) {
        case 'deposit':
          if (user.collateral === 0n && !hasAckedNftWarning(user.address)) {
            setShowNftWarning(true)
            return
          }
          return depositFlow()
        case 'borrow':
          ok = await tx.run('Take ETH', () => actions.borrow(amount))
          break
        case 'repay':
          ok = await tx.run('Repay', () => actions.repay(amount))
          break
        case 'withdraw':
          ok = await tx.run('Get WIRED back', () => actions.withdrawCollateral(amount))
          break
      }
      if (ok) {
        setInput('')
        setRepayAll(false)
      }
    }

    return (
      <>
        <div className="tabs-sm" role="tablist" aria-label="Loan steps">
          {TABS.map((t, i) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'on' : ''} disabled={tx.busy} onClick={() => switchTab(t.id)}>
              {i < 2 && <span className="step">{i + 1}</span>}
              {t.label}
            </button>
          ))}
        </div>
        <label htmlFor="borrow-amount" className="field-label">
          <span>{question}</span>
          <span>{balance}</span>
        </label>
        <AmountInput
          id="borrow-amount"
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
        {problem && <Alert id="borrow-amount-problem" kind={tab === 'borrow' && borrowBlocked ? 'err' : 'warn'} title={problem} />}
        {!problem && next && (
          <div className="preview">
            <h3>After this</h3>
            <Row label="WIRED you left" value={fmtWired(next.collateral)} />
            <Row label="You owe" value={fmtEth(next.debt, 5)} />
            {next.debt > 0n && next.collateral > 0n && (
              <Row
                label="WIRED is sold if 1 WIRED falls below"
                value={`${fmtEth(liquidationPrice({ ...user, ...next }, vault), 3)} (now ${fmt(oracle.liquidationPrice, 3)})`}
              />
            )}
          </div>
        )}
        <button className="btn btn-block" disabled={disabled} onClick={submit}>
          {button}
        </button>
        <TxStatus state={tx.state} onClose={tx.reset} />
      </>
    )
  }
}
