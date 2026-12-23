import { useState } from 'react'
import { useProtocol } from '../data/ProtocolProvider'
import { aprFromRate, fmt, fmtEth, fmtWadPct, GAS_RESERVE, maxBig, minBig, parseAmount, toInput } from '../lib/format'
import { useTx } from '../lib/useTx'
import { AmountInput } from './AmountInput'
import { maxDepositAmount } from '../lib/risk'
import { ConnectGate } from './ConnectGate'
import { Alert, Row, Stat } from './Stat'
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
  const supplyApr = aprFromRate(pool.supplyRatePerSecond)
  const borrowApr = aprFromRate(pool.borrowRatePerSecond)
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
    else if (tab === 'deposit' && amount > user.ethBalance) problem = 'Amount is above your ETH balance.'
    else if (tab === 'deposit' && amount + GAS_RESERVE / 10n > user.ethBalance) problem = 'Leave at least 0.0001 ETH in your wallet for gas.'
    else if (tab === 'deposit' && amount > depositRoom)
      problem = depositRoom === 0n ? 'The pool has reached its deposit cap.' : `The pool can take ${fmtEth(depositRoom)} more before it reaches its deposit cap.`
    else if (tab === 'withdraw' && amount > user.supplied) problem = 'Amount is above your supplied balance.'
    else if (tab === 'withdraw' && amount > pool.cash)
      problem = `Only ${fmtEth(pool.cash)} is idle in the pool right now; the rest is lent out. Try a smaller amount or wait for repayments.`
  }

  const submit = async () => {
    if (amount === undefined || amount === 0n) return
    const ok =
      tab === 'deposit'
        ? await tx.run('Deposit', () => actions.deposit(amount))
        : await tx.run('Withdraw', () => actions.withdraw(amount, all))
    if (ok) {
      setInput('')
      setAll(false)
    }
  }

  return (
    <div className="grid">
      <section className="card">
        <h2>Lend ETH</h2>
        <p className="muted">
          Deposit ETH, earn interest paid by WIRED-backed borrowers. You can withdraw whenever the
          pool has idle ETH. <strong>You can lose money:</strong> if WIRED falls too fast for liquidations to cover a
          loan, lenders take the loss. <a href="#risks">Read the risks</a>.
        </p>
        <div className="stats">
          <Stat label="Supply APR" value={fmtWadPct(supplyApr)} sub={`Borrow APR ${fmtWadPct(borrowApr)}`} />
          <Stat label="Utilization" value={fmtWadPct(pool.utilization, 1)} />
          <Stat label="Pool cash" value={fmtEth(pool.cash, 3)} sub="Available to withdraw or borrow" />
          <Stat label="Total supplied" value={fmtEth(pool.totalAssets, 3)} sub={`Borrowed ${fmt(pool.totalDebt, 3)} · Cap ${fmt(pool.depositCap, 2)}`} />
        </div>
        <div className="util-track" aria-hidden>
          <div className="util-fill" style={{ width: `${Math.min(100, Number(pool.utilization) / 1e16)}%` }} />
        </div>
      </section>

      <section className="card">
        <ConnectGate>
          {user && (
            <>
              <div className="stats stats-2">
                <Stat label="Your supplied balance" value={fmtEth(user.supplied)} sub={`${fmt(user.shares)} shares`} />
                <Stat label="Wallet" value={fmtEth(user.ethBalance)} />
              </div>
              <div className="tabs-sm" role="tablist">
                {(['deposit', 'withdraw'] as Tab[]).map((t) => (
                  <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} disabled={tx.busy} onClick={() => switchTab(t)}>
                    {t === 'deposit' ? 'Deposit' : 'Withdraw'}
                  </button>
                ))}
              </div>
              <label htmlFor="lend-amount" className="field-label">
                {tab === 'deposit' ? 'Amount to deposit' : 'Amount to withdraw'}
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
              {tab === 'deposit' && <p className="hint">Leave some ETH in your wallet for gas.</p>}
              {tab === 'withdraw' && all && <p className="hint">Withdrawing your whole balance (all shares).</p>}
              {problem && <Alert id="lend-amount-problem" kind="warn" title={problem} />}
              <button className="btn btn-block" disabled={tx.busy || amount === undefined || amount === 0n || !!problem} onClick={submit}>
                {tab === 'deposit' ? 'Deposit ETH' : 'Withdraw ETH'}
              </button>
              <TxStatus state={tx.state} onClose={tx.reset} />
              <Row label="Pool cash" value={fmtEth(pool.cash)} />
            </>
          )}
        </ConnectGate>
      </section>
    </div>
  )
}
