import { useState } from 'react'
import { useProtocol } from '../data/ProtocolProvider'
import type { PoolState } from '../data/types'
import { ratesAfter } from '../lib/rates'
import { aprFromRate, fmt, fmtBps, fmtEth, fmtWadPct, maxBig, minBig, parseAmount, WAD } from '../lib/format'

/** First page: what it is, what it does, how to use it and what you get. Plain words, no jargon. */
export function Home() {
  const { snapshot } = useProtocol()
  const lendRate = snapshot && aprFromRate(snapshot.pool.supplyRatePerSecond)
  const borrowRate = snapshot && aprFromRate(snapshot.pool.borrowRatePerSecond)
  const price = snapshot?.oracle.price
  const free = snapshot && minBig(maxBig(0n, snapshot.vault.globalDebtCap - snapshot.pool.totalDebt), snapshot.pool.cash)
  const loanFor1 = snapshot && minBig((snapshot.oracle.price * snapshot.vault.maxLtvBps) / 10_000n, snapshot.vault.walletDebtCap, snapshot.vault.globalDebtCap)

  return (
    <div className="home">
      <section className="hero">
        <div>
          <h1>Get ETH without selling your WIRED</h1>
          <p>Leave your WIRED, take ETH now, and get your WIRED back when you repay. Have ETH instead? Lend it and earn interest.</p>
          <div className="hero-actions">
            <a className="btn" href="#borrow">Borrow ETH</a>
            <a className="btn btn-quiet" href="#lend">Lend ETH</a>
          </div>
        </div>
        {snapshot && (
          <dl className="board">
            <div><dt>Borrow for</dt><dd>{fmtWadPct(borrowRate)}<small> a year</small></dd></div>
            <div><dt>Lend and earn</dt><dd>{fmtWadPct(lendRate)}<small> a year</small></dd></div>
            <div><dt>1 WIRED is worth</dt><dd>{fmt(price, 2)}<small> ETH</small></dd></div>
            <div><dt>Free to borrow</dt><dd>{fmt(free, 3)}<small> ETH</small></dd></div>
          </dl>
        )}
      </section>

      <section className="block">
        <h2>What is InkVault?</h2>
        <p className="lead">
          A place to borrow and lend ETH. Every loan is backed by WIRED, the token behind the WIRED NFTs. You use it with
          your own wallet: no sign-up and no paperwork.
        </p>
      </section>

      <section className="block">
        <h2>What does it do?</h2>
        <div>
          <p className="lead">It connects people who have ETH to spare with people who need ETH and own WIRED.</p>
          <div className="flow">
            <div className="flow-box"><strong>People with ETH</strong><span>lend it</span></div>
            <div className="flow-arrows"><span className="go">ETH</span><span className="back">ETH + interest</span></div>
            <div className="flow-box flow-main"><strong>InkVault</strong><span>lends the ETH, holds the WIRED</span></div>
            <div className="flow-arrows"><span className="go">ETH</span><span className="back">WIRED, until repaid</span></div>
            <div className="flow-box"><strong>People with WIRED</strong><span>borrow, then repay</span></div>
          </div>
        </div>
      </section>

      <section className="block">
        <h2>How do I use it, and what do I get?</h2>
        <div className="paths">
          <article>
            <h3>I have WIRED</h3>
            <ol>
              <li>Choose how much WIRED to leave.</li>
              <li>Get ETH, up to {snapshot ? fmtBps(snapshot.vault.maxLtvBps, 0) : 'a part'} of what it is worth.</li>
              <li>Repay whenever you want and take your WIRED back.</li>
            </ol>
            <p className="gain">
              <strong>You get ETH now, without selling.</strong>{' '}
              {snapshot && loanFor1 !== undefined && loanFor1 > 0n && (
                <>For 1 WIRED, up to {fmtEth(loanFor1, 2)}, at {fmtWadPct(ratesAfter(snapshot.pool, { borrow: loanFor1 }).borrow, 1)} a year.</>
              )}
            </p>
            <a href="#borrow">See what you could borrow</a>
          </article>
          <article>
            <h3>I have ETH</h3>
            <ol>
              <li>Choose how much ETH to lend.</li>
              <li>Borrowers pay interest, and it is added to your balance.</li>
              <li>Take it all out when the pool has free ETH.</li>
            </ol>
            <div className="gain">
              <strong>You get interest on your ETH.</strong> {snapshot && <Earnings pool={snapshot.pool} />}
            </div>
            <a href="#lend">See what you could earn</a>
          </article>
        </div>
      </section>

      <section className="block">
        <h2>Before you start</h2>
        <div>
          <ul className="know">
            <li><strong>If you borrow:</strong> when WIRED falls too much, all the WIRED you left is sold to pay your loan. What is left over comes back to you in ETH.</li>
            <li><strong>If you lend:</strong> when WIRED falls very fast, the sale may not cover the loans, and you can lose part or all of your ETH.</li>
            <li><strong>It is new:</strong> no outside firm has audited it. Only use what you can afford to lose.</li>
          </ul>
          <a href="#risks">Read all the risks</a>
        </div>
      </section>
    </div>
  )
}

function Earnings({ pool }: { pool: PoolState }) {
  const [input, setInput] = useState('1')
  const amount = parseAmount(input)
  return (
    <>
      <label>
        Lend{' '}
        <input className="inline-input" inputMode="decimal" aria-label="ETH to lend" value={input} onChange={(e) => setInput(e.target.value)} /> ETH
      </label>{' '}
      and you would earn about <b>{amount === undefined ? '—' : fmtEth((amount * ratesAfter(pool, { lend: amount }).lend) / WAD, 4)}</b> in a year. The rate
      changes every day.
    </>
  )
}
