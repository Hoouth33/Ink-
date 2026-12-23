import { useState } from 'react'
import { useProtocol } from '../data/ProtocolProvider'
import { aprFromRate, fmt, fmtEth, fmtWadPct, GAS_RESERVE, maxBig, minBig, parseAmount, toInput, WAD } from '../lib/format'
import { maxDepositAmount } from '../lib/risk'
import { useTx } from '../lib/useTx'
import { AmountInput } from './AmountInput'
import { ConnectGate } from './ConnectGate'
import { Alert, Details, Row, Stat } from './Stat'
import { TxStatus } from './TxStatus'

type Tab = 'deposit' | 'withdraw'

export function Lend() {
  const { snapshot, actions } = useProtocol()
  const tx = useTx()
  const [tab, setTab] = useState<Tab>('deposit')
  const [input, setInput] = useState('')
  const [all, setAll] = useState(false)

  if (!snapshot) return null
  const { pool, user } = snapshot
  const amount = parseAmount(input)
  const withdrawMax = minBig(user?.supplied ?? 0n, pool.cash)
  const lendRate = aprFromRate(pool.supplyRatePerSecond)
  const depositRoom = maxBig(0n, pool.depositCap - pool.totalAssets)

  const switchTab = (t: Tab) => {
    setTab(t)
    setInput('')
    setAll(false)
    tx.reset()
  }

  let problem: string | undefined
  if (input.trim() && amount === undefined) problem = 'Enter a valid number, for example 1.25.'
  if (user && amount !== undefined) {
    if (amount === 0n) problem = 'Enter an amount above zero.'
    else if (tab === 'deposit') {
      if (pool.depositCap === 0n) problem = 'Lending is not open yet.'
      else if (amount > user.ethBalance) problem = `You have ${fmtEth(user.ethBalance)} in your wallet.`
      else if (amount + GAS_RESERVE / 10n > user.ethBalance) problem = 'Keep at least 0.0001 ETH in your wallet for network fees.'
      else if (depositRoom === 0n) problem = 'The pool is full right now.'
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

  return (
    <>
      <header className="page-head">
        <h1>Lend ETH and earn interest</h1>
        <p>
          Right now you earn <strong>{fmtWadPct(lendRate)} a year</strong>. You can lose money if WIRED falls very fast.{' '}
          <a href="#risks">See the risks</a>
        </p>
      </header>
      <div className="grid">
        <section className="card action">
          <ConnectGate>
            {user && (
              <>
                <div className="tabs-sm" role="tablist">
                  {(['deposit', 'withdraw'] as Tab[]).map((t) => (
                    <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} disabled={tx.busy} onClick={() => switchTab(t)}>
                      {t === 'deposit' ? 'Lend' : 'Take out'}
                    </button>
                  ))}
                </div>
                <label htmlFor="lend-amount" className="field-label">
                  <span>{tab === 'deposit' ? 'How much do you want to lend?' : 'How much do you want to take out?'}</span>
                  <span>{tab === 'deposit' ? `Wallet: ${fmtEth(user.ethBalance)}` : `Here: ${fmtEth(user.supplied)}`}</span>
                </label>
                <AmountInput
                  id="lend-amount"
                  unit="ETH"
                  value={input}
                  onChange={(v) => {
                    setInput(v)
                    setAll(false)
                  }}
                  disabled={tx.busy}
                  max={tab === 'deposit' ? maxDepositAmount(pool, maxBig(0n, user.ethBalance - GAS_RESERVE)) : withdrawMax}
                  problem={problem}
                  onMax={
                    tab === 'withdraw'
                      ? () => {
                          setInput(toInput(withdrawMax))
                          setAll(withdrawMax === user.supplied)
                        }
                      : undefined
                  }
                />
                {problem && <Alert id="lend-amount-problem" kind="warn" title={problem} />}
                {!problem && amount !== undefined && (
                  <div className="preview">
                    <h3>After this</h3>
                    {tab === 'deposit' ? (
                      <>
                        <Row label="Your ETH here" value={fmtEth(user.supplied + amount)} />
                        <Row label="You would earn, at today's rate" value={`about ${fmtEth(((user.supplied + amount) * lendRate) / WAD)} a year`} />
                      </>
                    ) : (
                      <Row label="Your ETH here" value={fmtEth(all ? 0n : maxBig(0n, user.supplied - amount))} />
                    )}
                  </div>
                )}
                <button className="btn btn-block" disabled={tx.busy || amount === undefined || amount === 0n || !!problem} onClick={submit}>
                  {tab === 'deposit' ? 'Lend ETH' : 'Take out ETH'}
                </button>
                <TxStatus state={tx.state} onClose={tx.reset} />
              </>
            )}
          </ConnectGate>
        </section>

        <div className="stack">
          {user && (
            <section className="card">
              <h2>Your ETH here</h2>
              <Stat label="Balance, with interest" value={fmtEth(user.supplied)} sub={user.supplied > 0n ? `Earning ${fmtWadPct(lendRate)} a year today` : 'You have not lent anything yet'} />
            </section>
          )}
          <Details title="Pool details">
            <Row label="Total ETH in the pool" value={fmtEth(pool.totalAssets, 3)} />
            <Row label="Lent out" value={`${fmtEth(pool.totalDebt, 3)} (${fmtWadPct(pool.utilization, 0)})`} />
            <Row label="Free to take out" value={fmtEth(pool.cash, 3)} />
            <Row label="Most the pool accepts" value={fmtEth(pool.depositCap, 2)} />
            <Row label="Borrowers pay" value={`${fmtWadPct(aprFromRate(pool.borrowRatePerSecond))} a year`} />
            {user && <Row label="Your pool shares" value={fmt(user.shares)} />}
          </Details>
        </div>
      </div>
    </>
  )
}
