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
import { Alert, Row, Stat } from './Stat'
import { TxStatus } from './TxStatus'

type Tab = 'deposit' | 'borrow' | 'repay' | 'withdraw'
const TABS: { id: Tab; label: string }[] = [
  { id: 'deposit', label: 'Add WIRED' },
  { id: 'borrow', label: 'Borrow' },
  { id: 'repay', label: 'Repay' },
  { id: 'withdraw', label: 'Withdraw WIRED' },
]

export function Borrow() {
  const { snapshot, actions } = useProtocol()
  const tx = useTx()
  const pokeTx = useTx()
  const [tab, setTab] = useState<Tab>('deposit')
  const [input, setInput] = useState('')
  const [repayAll, setRepayAll] = useState(false)
  const [showNftWarning, setShowNftWarning] = useState(false)

  if (!snapshot) return null
  const { pool, vault, oracle, user } = snapshot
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
    <div className="grid">
      <div className="stack">
        {!oracle.safe && !priceStale && (
          <Alert kind="err" title="Price oracle is not safe: borrowing is paused">
            WIRED's current price and its recent average are too far apart, the market has too little liquidity, or there
            is not enough price history yet.
            New borrows, and withdrawals by wallets with debt, are blocked until it recovers. Adding collateral and
            repaying still work, and unsafe positions can still be liquidated.
          </Alert>
        )}
        {priceStale && (
          <Alert kind="err" title="The WIRED price is out of date: borrowing is paused">
            Nobody has recorded a price since {fmtAge(oracle.lastObservation)}. Borrowing and
            liquidations resume after 30 minutes of new prices without a gap. Adding collateral and repaying still work.
            Anyone can record a price; it only costs gas.
            {user && (
              <button
                className="btn btn-sm"
                disabled={pokeTx.busy}
                onClick={() => void pokeTx.run('Record price', actions.poke)}
              >
                Record a price
              </button>
            )}
            <TxStatus state={pokeTx.state} onClose={pokeTx.reset} />
          </Alert>
        )}
        {vault.borrowPaused && (
          <Alert kind="warn" title="Borrowing is paused by the admin">
            You can still add collateral, repay, and withdraw collateral within the max LTV.
          </Alert>
        )}
        {notWhitelisted && (
          <Alert kind="warn" title="This wallet is not whitelisted">
            Inkwell is launching with a whitelist. You can add WIRED and repay, but cannot borrow until your wallet is
            added.
          </Alert>
        )}
        {user?.isLiquidatable && (
          <Alert kind="err" title="Your position can be liquidated">
            Your LTV is above the liquidation threshold. Anyone can sell <strong>all</strong> of your WIRED to repay the
            debt and keep a {fmtBps(vault.liquidationRewardBps, 0)} reward. Repay ETH or add WIRED now.
          </Alert>
        )}

        <section className="card">
          <h2>Your position</h2>
          <ConnectGate>
            {user && (
              <>
                <div className="stats">
                  <Stat label="Collateral" value={fmtWired(user.collateral)} sub={`≈ ${fmtEth(user.collateralValue)}`} />
                  <Stat label="Debt" value={fmtEth(user.debt, 5)} sub={`Borrow APR ${fmtWadPct(aprFromRate(pool.borrowRatePerSecond))}`} />
                  <Stat label="Can borrow now" value={fmtEth(user.maxBorrow)} />
                  <Stat
                    label="Liquidation price"
                    value={(() => {
                      const p = liquidationPrice(user, vault)
                      return p === undefined ? '—' : `${fmt(p)} ETH`
                    })()}
                    sub={`per WIRED · now ${fmt(oracle.liquidationPrice)}`}
                  />
                </div>
                <HealthBar
                  ltvBps={user.ltvBps}
                  maxLtvBps={vault.maxLtvBps}
                  liquidationLtvBps={vault.liquidationLtvBps}
                  isLiquidatable={user.isLiquidatable}
                  projectedBps={projectedLtv()}
                />
              </>
            )}
          </ConnectGate>
        </section>

        <section className="card">
          <h2>Market</h2>
          <Row
            label="WIRED price (oracle)"
            value={
              <>
                {fmt(oracle.price)} ETH <span className={oracle.safe ? 'pill pill-ok' : 'pill pill-err'}>{oracle.safe ? 'Safe' : 'Unsafe'}</span>
              </>
            }
          />
          <Row label="Spot / recent average" value={`${fmt(oracle.spot)} / ${fmt(oracle.twap)} ETH`} />
          <Row label="Price used for liquidations" value={`${fmt(oracle.liquidationPrice)} ETH`} />
          <Row label="Last price update" value={fmtAge(oracle.lastObservation)} />
          <Row label="Max LTV / liquidation LTV" value={`${fmtBps(vault.maxLtvBps, 0)} / ${fmtBps(vault.liquidationLtvBps, 0)}`} />
          <Row label="Global cap remaining" value={`${fmtEth(globalRemaining, 3)} of ${fmt(vault.globalDebtCap, 2)}`} />
          <Row label="Per-wallet cap" value={fmtEth(vault.walletDebtCap, 2)} />
          <Row label="Pool cash" value={fmtEth(pool.cash, 3)} />
          <Row
            label="Whitelist"
            value={
              !vault.whitelistEnabled
                ? 'Off (open to all)'
                : user === undefined
                  ? 'On'
                  : user.isWhitelisted
                    ? 'On · you are whitelisted'
                    : 'On · not whitelisted'
            }
          />
          <Row label="Borrowing" value={vault.borrowPaused ? 'Paused by admin' : oracle.safe ? 'Open' : 'Paused (oracle)'} />
        </section>
      </div>

      <section className="card">
        <ConnectGate>{user && renderActions()}</ConnectGate>
      </section>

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
    </div>
  )

  function projectedLtv(): bigint | undefined {
    if (!user || amount === undefined || amount === 0n) return undefined
    switch (tab) {
      case 'deposit':
        return ltvBps(user.collateral + amount, user.debt, oracle.price)
      case 'withdraw':
        return ltvBps(maxBig(0n, user.collateral - amount), user.debt, oracle.price)
      case 'borrow':
        return ltvBps(user.collateral, user.debt + amount, oracle.price)
      case 'repay':
        return ltvBps(user.collateral, maxBig(0n, user.debt - amount), oracle.price)
    }
  }

  async function depositFlow() {
    if (!user || amount === undefined || amount === 0n) return
    if (user.wiredAllowance < amount) {
      const ok = await tx.run('Approve WIRED', () => actions.approveWired(amount))
      if (!ok) return
    }
    if (await tx.run('Add WIRED', () => actions.depositCollateral(amount))) setInput('')
  }

  function renderActions() {
    if (!user) return null
    const withdrawable = maxWithdrawableCollateral(user, vault, oracle)
    const repayMax = user.debt === 0n ? 0n : minBig(repayAllValue(user.debt), maxBig(0n, user.ethBalance - GAS_RESERVE))

    let max: bigint
    let unit = 'ETH'
    let problem: string | undefined
    let button: string
    let onMax: (() => void) | undefined
    let note: ReactNode = null

    switch (tab) {
      case 'deposit': {
        unit = 'WIRED'
        max = user.wiredBalance
        const needsApproval = amount !== undefined && amount > 0n && user.wiredAllowance < amount
        button = needsApproval ? 'Approve and add WIRED' : 'Add WIRED'
        if (amount !== undefined && amount > user.wiredBalance) problem = 'Amount is above your WIRED balance.'
        note = (
          <p className="hint">
            Wallet: {fmtWired(user.wiredBalance)}. Moving WIRED dissolves the matching unactivated NFTs; new ones (maybe
            with different art) mint when tokens come back. Activated (earning) NFTs are not supported.
            {needsApproval && ' You will confirm two transactions: approve, then deposit.'}
          </p>
        )
        break
      }
      case 'borrow': {
        max = maxBorrowAmount(user, pool)
        button = 'Borrow ETH'
        if (vault.borrowPaused) problem = 'Borrowing is paused by the admin.'
        else if (!oracle.safe) problem = 'Borrowing is paused while the oracle is not safe.'
        else if (notWhitelisted) problem = 'This wallet is not whitelisted.'
        else if (user.collateral === 0n) problem = 'Add WIRED collateral first.'
        else if (amount !== undefined && amount > user.maxBorrow)
          problem = `You can borrow at most ${fmtEth(user.maxBorrow)} now (max LTV, wallet cap, global cap and pool cash).`
        note = (
          <p className="hint">
            Up to {fmtBps(vault.maxLtvBps, 0)} of your collateral value, within the {fmt(vault.walletDebtCap, 2)} ETH
            per-wallet cap and {fmt(globalRemaining, 3)} ETH left under the global cap. If your LTV reaches{' '}
            {fmtBps(vault.liquidationLtvBps, 0)}, all your WIRED can be sold. <a href="#risks">Read the risks</a>.
          </p>
        )
        break
      }
      case 'repay': {
        max = repayMax
        button = 'Repay ETH'
        onMax = () => {
          setInput(toInput(repayMax))
          setRepayAll(repayMax >= user.debt)
        }
        if (user.debt === 0n) problem = 'You have no debt.'
        else if (amount !== undefined && amount > user.ethBalance) problem = 'Amount is above your ETH balance.'
        note = (
          <p className="hint">
            Debt: {fmtEth(user.debt, 6)}. {repayAll && 'Max adds a small buffer for interest accrued until the transaction is mined. '}
            Anything above your debt is refunded. Repaying is never paused.
          </p>
        )
        break
      }
      case 'withdraw': {
        unit = 'WIRED'
        max = !oracle.safe && user.debt > 0n ? 0n : maxCollateralWithdrawal(user, vault, oracle)
        button = 'Withdraw WIRED'
        if (!oracle.safe && user.debt > 0n) problem = 'Collateral withdrawals are paused while the oracle is not safe.'
        else if (amount !== undefined && amount > withdrawable)
          problem = `You can withdraw at most ${fmtWired(withdrawable)} while staying under max LTV.`
        note = (
          <p className="hint">
            WIRED returns to your wallet. New NFTs mint for each whole token you hold, possibly with different artwork.
          </p>
        )
        break
      }
    }

    if (amount === 0n) problem = 'Enter an amount above zero.'
    else if (input.trim() && amount === undefined) problem = 'Enter a valid number, for example 1.25.'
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
          ok = await tx.run('Borrow', () => actions.borrow(amount))
          break
        case 'repay':
          ok = await tx.run('Repay', () => actions.repay(amount))
          break
        case 'withdraw':
          ok = await tx.run('Withdraw WIRED', () => actions.withdrawCollateral(amount))
          break
      }
      if (ok) {
        setInput('')
        setRepayAll(false)
      }
    }

    return (
      <>
        <div className="tabs-sm" role="tablist">
          {TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'on' : ''} disabled={tx.busy} onClick={() => switchTab(t.id)}>
              {t.label}
            </button>
          ))}
        </div>
        <label htmlFor="borrow-amount" className="field-label">
          {TABS.find((t) => t.id === tab)!.label} amount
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
        <button className="btn btn-block" disabled={disabled} onClick={submit}>
          {button}
        </button>
        <TxStatus state={tx.state} onClose={tx.reset} />
      </>
    )
  }
}
