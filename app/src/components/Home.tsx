import { useState } from 'react'
import { useProtocol } from '../data/ProtocolProvider'
import { aprFromRate, fmt, fmtBps, fmtEth, fmtWadPct, minBig, parseAmount, WAD } from '../lib/format'

/** First page: what it is, what it does, how to use it and what you get. Plain words, no jargon. */
export function Home() {
  const { snapshot } = useProtocol()
  const lendRate = snapshot && aprFromRate(snapshot.pool.supplyRatePerSecond)
  const borrowRate = snapshot && aprFromRate(snapshot.pool.borrowRatePerSecond)
  const price = snapshot?.oracle.price
  const loanFor1 = snapshot && minBig((snapshot.oracle.price * snapshot.vault.maxLtvBps) / 10_000n, snapshot.vault.walletDebtCap, snapshot.vault.globalDebtCap)

  return (
    <div className="home">
      <section className="hero">
        <h1>Get ETH without selling your WIRED</h1>
        <p>Leave your WIRED as a guarantee, take ETH now, and get your WIRED back when you repay. Have ETH instead? Lend it and earn interest.</p>
        <div className="hero-actions">
          <a className="btn" href="#borrow">Borrow ETH</a>
          <a className="btn btn-ghost" href="#lend">Lend ETH</a>
        </div>
      </section>

      <section>
        <h2>What is Inkwell?</h2>
        <p className="lead">
          A place to borrow and lend ETH. Every loan is backed by WIRED, the token behind the WIRED NFTs. You use it with
          your own wallet: no sign-up and no paperwork.
        </p>
      </section>

      <section>
        <h2>What does it do?</h2>
        <p className="lead">It connects people who have ETH to spare with people who need ETH and own WIRED.</p>
        <div className="flow">
          <div className="flow-box">
            <strong>People with ETH</strong>
            <span>put it in a shared pool</span>
          </div>
          <div className="flow-arrows">
            <span className="go">ETH</span>
            <span className="back">ETH + interest</span>
          </div>
          <div className="flow-box flow-main">
            <strong>Inkwell</strong>
            <span>lends the ETH and holds the WIRED</span>
          </div>
          <div className="flow-arrows">
            <span className="go">ETH</span>
            <span className="back">WIRED as a guarantee</span>
          </div>
          <div className="flow-box">
            <strong>People with WIRED</strong>
            <span>borrow ETH, then repay it with interest</span>
          </div>
        </div>
      </section>

      <section>
        <h2>How do I use it, and what do I get?</h2>
        <div className="paths">
          <article className="card path">
            <h3>I have WIRED</h3>
            <ol>
              <li>Add your WIRED as a guarantee.</li>
              <li>Take ETH, up to {snapshot ? fmtBps(snapshot.vault.maxLtvBps, 0) : 'a part'} of what your WIRED is worth.</li>
              <li>Repay whenever you want and take your WIRED back.</li>
            </ol>
            <div className="gain">
              <span>You get</span>
              <strong>ETH now, without selling your WIRED</strong>
              {loanFor1 !== undefined && price !== undefined && price > 0n && (
                <p>
                  Example: 1 WIRED is worth about {fmt(price, 2)} ETH, so you could take up to {fmtEth(loanFor1, 2)}. The loan costs{' '}
                  {fmtWadPct(borrowRate, 1)} a year at today's rate.
                </p>
              )}
            </div>
            <a className="btn btn-block" href="#borrow">Borrow ETH</a>
          </article>

          <article className="card path">
            <h3>I have ETH</h3>
            <ol>
              <li>Put your ETH in the pool.</li>
              <li>Borrowers pay interest, and it is added to your balance.</li>
              <li>Take out your ETH and what you earned, as long as the pool has ETH free.</li>
            </ol>
            <div className="gain">
              <span>You get</span>
              <strong>Interest on your ETH{lendRate !== undefined && `: ${fmtWadPct(lendRate, 1)} a year today`}</strong>
              {lendRate !== undefined && <Earnings rate={lendRate} />}
            </div>
            <a className="btn btn-block" href="#lend">Lend ETH</a>
          </article>
        </div>
      </section>

      <section className="know">
        <h2>Before you start</h2>
        <ul>
          <li>
            <strong>Borrowing:</strong> if WIRED falls too much, all the WIRED you left is sold to pay your loan. Anything
            left over comes back to you in ETH.
          </li>
          <li>
            <strong>Lending:</strong> if WIRED falls very fast, the sale may not cover the loans, and you can lose part or
            all of your ETH.
          </li>
          <li>
            <strong>It is new:</strong> no outside firm has audited it. Only use what you can afford to lose.
          </li>
        </ul>
        <a href="#risks">See all the risks</a>
      </section>
    </div>
  )
}

function Earnings({ rate }: { rate: bigint }) {
  const [input, setInput] = useState('1')
  const amount = parseAmount(input)
  return (
    <p>
      <label>
        If you lend{' '}
        <input className="inline-input" inputMode="decimal" aria-label="ETH to lend" value={input} onChange={(e) => setInput(e.target.value)} /> ETH
      </label>
      , that is about <b>{amount === undefined ? '—' : fmtEth((amount * rate) / WAD, 4)}</b> in a year. The rate goes up and
      down every day, so this is only an estimate.
    </p>
  )
}
