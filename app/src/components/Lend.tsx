import { useState } from 'react'
import { useProtocol } from '../data/ProtocolProvider'
import { aprFromRate, fmt, fmtEth, fmtWadPct, GAS_RESERVE, maxBig, parseAmount, toInput, WAD } from '../lib/format'
import { ratesAfter } from '../lib/rates'
import { maxDepositAmount, maxWithdrawal } from '../lib/risk'
import { useTx } from '../lib/useTx'
import { SliderField } from './SliderField'
import { Details, Row, Stat } from './Stat'
import { TxStatus } from './TxStatus'
import { WalletButton } from './WalletButton'

type Tab = 'deposit' | 'withdraw'

export function Lend() {
  const { snapshot, actions, market } = useProtocol()
  const { symbol } = market
  const tx = useTx()
  const [chosenTab, setTab] = useState<Tab>('deposit')
  const [input, setInput] = useState('0.5')
  const [all, setAll] = useState(false)

  if (!snapshot) return null
  const { pool, oracle, user } = snapshot
  // With nothing left here there is nothing to take out, and no tabs to leave that form.
  const tab: Tab = user && user.supplied > 0n ? chosenTab : 'deposit'
  // Loans cannot be secured or sold right now, so new ETH would only take over the risk of the people leaving.
  const unsafe = oracle.tokenPaused || !oracle.safe
  const closed = pool.depositCap === 0n
  const amount = parseAmount(input)
  const withdrawMax = maxWithdrawal(user?.supplied ?? 0n, pool)
  const lendRate = aprFromRate(pool.supplyRatePerSecond)
  const depositRoom = maxBig(0n, pool.depositCap - pool.totalAssets)

  // Without a wallet, or before opening, the slider still shows an example.
  const room = maxDepositAmount(pool, user ? maxBig(0n, user.ethBalance - GAS_RESERVE) : 2n * WAD)
  const full = !closed && depositRoom < WAD / 1000n
  const maxDeposit = closed || full ? 2n * WAD : room

  const switchTab = (t: Tab) => {
    setTab(t)
    setInput('')
    setAll(false)
    tx.reset()
  }

  let problem: string | undefined
  if (input.trim() && amount === undefined) problem = 'Enter a valid number, for example 1.25.'
  if (user && amount !== undefined && !closed) {
    if (tab === 'deposit') {
      if (full) problem = undefined
      else if (amount > user.ethBalance) problem = `You have ${fmtEth(user.ethBalance)} in your wallet.`
      else if (amount + GAS_RESERVE / 10n > user.ethBalance) problem = 'Keep at least 0.0001 ETH in your wallet for network fees.'
      else if (amount > depositRoom) problem = `The pool only has room for ${fmtEth(depositRoom)} more.`
    } else if (amount > user.supplied) problem = `You have ${fmtEth(user.supplied)} here.`
    else if (amount > pool.cash)
      problem = `Only ${fmtEth(pool.cash)} can be taken out right now, because the rest is lent out. Try less, or come back later.`
  }

  const submit = async () => {
    if (amount === undefined || amount === 0n) return
    const ok =
      tab === 'deposit'
        ? await tx.run('Lend ETH', () => actions.deposit(amount))
        : await tx.run('Take out ETH', () => actions.withdraw(amount, all))
    if (ok) {
      setInput('')
      setAll(false)
    }
  }

  const total = (user?.supplied ?? 0n) + (tab === 'deposit' && amount ? amount : 0n)
  // Lending more spreads the same interest over more ETH, so the rate falls.
  const rateAfter = ratesAfter(pool, { lend: tab === 'deposit' && amount ? amount : 0n }).lend
  const yearly = (total * rateAfter) / WAD

  return (
    <>
      <header className="page-head">
        <h1>Lend ETH</h1>
        <p>People borrow it against their {symbol} and pay you interest. Take it out whenever the pool has free ETH.</p>
      </header>
      <div className="split">
        <section className="panel">
          {user && user.supplied > 0n && (
            <div className="figures">
              <Stat label="Your ETH here, with interest" value={fmtEth(user.supplied)} />
              <Stat label="Earning today" value={`${fmtWadPct(lendRate)} a year`} />
            </div>
          )}
          {user && user.supplied > 0n && (
            <div className="tabs" role="tablist">
              {(['deposit', 'withdraw'] as Tab[]).map((t) => (
                <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} disabled={tx.busy} onClick={() => switchTab(t)}>
                  {t === 'deposit' ? 'Lend more' : 'Take out'}
                </button>
              ))}
            </div>
          )}
          <SliderField
            id={`${market.id}-lend`}
            label={tab === 'deposit' ? 'I lend' : 'I take out'}
            unit="ETH"
            value={input}
            onChange={(v) => {
              setInput(v)
              setAll(tab === 'withdraw' && user !== undefined && v === toInput(user.supplied))
            }}
            max={tab === 'deposit' ? maxDeposit : withdrawMax}
            decimals={3}
            disabled={tx.busy}
            problem={problem}
          />
          <div className="terms">
            {tab === 'deposit' ? (
              <>
                <Row label="You would earn" value={`about ${fmtEth(yearly)} a year`} />
                <Row label="Yearly rate with this ETH, then it varies" value={fmtWadPct(rateAfter)} />
              </>
            ) : (
              <Row label="Left here" value={fmtEth(all ? 0n : maxBig(0n, (user?.supplied ?? 0n) - (amount ?? 0n)))} />
            )}
          </div>
          {tab === 'deposit' && !closed && unsafe && (
            <p className="notice">
              {oracle.tokenPaused
                ? `${symbol} is paused by its team, so loans cannot be secured or sold. Lending is closed until that ends.`
                : `The ${symbol} market is not safe to lend on right now. Lending is closed until it is.`}{' '}
              You can take your ETH out as usual.
            </p>
          )}
          {tab === 'deposit' && !unsafe && full && <p className="notice">The pool is full right now. You can still see what you would earn.</p>}
          {tab === 'deposit' && closed && <p className="notice">Lending is not open yet. You can still see what you would earn.</p>}
          <WalletButton disabled={tx.busy || (tab === 'deposit' && (closed || full || unsafe)) || amount === undefined || amount === 0n || !!problem} onClick={() => void submit()}>
            {tab === 'deposit' ? 'Lend' : 'Take out'} {amount && !problem ? fmtEth(amount) : 'ETH'}
          </WalletButton>
          <TxStatus state={tx.state} onClose={tx.reset} />
        </section>

        <aside className="facts">
          <h2>How it works</h2>
          <ul>
            <li>
              <strong>You can lose money.</strong> If {symbol} falls very fast, selling it may not cover the loans, and lenders
              take the loss.
            </li>
            <li>{market.risks.lend}</li>
            <li>If most of the ETH is lent out, you may have to wait to take yours.</li>
            <li>The rate goes up when people borrow or take their ETH out, and down when people repay or lend.</li>
          </ul>
          <a href="#docs/lend">How lending works</a>
          <Details title="Pool details">
            <Row label="Total in the pool" value={fmtEth(pool.totalAssets, 3)} />
            <Row label="Lent out" value={`${fmtEth(pool.totalDebt, 3)} (${fmtWadPct(pool.utilization, 0)})`} />
            <Row label="Free to take out" value={fmtEth(pool.cash, 3)} />
            <Row label="Most the pool accepts" value={fmtEth(pool.depositCap, 2)} />
            <Row label="Borrowers pay" value={`${fmtWadPct(aprFromRate(pool.borrowRatePerSecond))} a year`} />
            {user && <Row label="Your pool shares" value={fmt(user.shares)} />}
          </Details>
        </aside>
      </div>
    </>
  )
}
