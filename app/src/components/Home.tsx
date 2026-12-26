import { useState } from 'react'
import { InkHero } from './InkHero'
import { useMarkets } from '../data/ProtocolProvider'
import type { PoolState } from '../data/types'
import { ratesAfter } from '../lib/rates'
import { aprFromRate, fmt, fmtBps, fmtEth, fmtWadPct, maxBig, minBig, parseAmount, WAD } from '../lib/format'

/** First page: what it is, what it does, how to use it and what you get. Plain words, no jargon. */
export function Home() {
  const markets = useMarkets()
  const { snapshot, market } = markets[0]
  const { symbol } = market
  const names = markets.map((m) => m.market.symbol).join(' or ')
  const list = markets.map((m) => m.market.symbol).join(' and ')
  const loanFor1 = snapshot && minBig((snapshot.oracle.price * snapshot.vault.maxLtvBps) / 10_000n, snapshot.vault.walletDebtCap, snapshot.vault.globalDebtCap)

  return (
    <div className="home">
      <section className="hero">
        <InkHero />
        <div className="hero-text">
          <h1>Liquid NFT lending marketplace</h1>
          <p>
            Borrow ETH against the tokens behind your NFTs, or lend ETH and earn the interest. Now taking {list} as
            collateral.
          </p>
          <div className="hero-actions">
            <a className="btn" href="#borrow">Borrow ETH</a>
            <a className="btn btn-quiet" href="#lend">Lend ETH</a>
          </div>
        </div>
      </section>

      <section className="listing" aria-label="Markets">
        <table className="markets">
          <thead>
            <tr>
              <th scope="col">Collateral</th>
              <th scope="col">Worth</th>
              <th scope="col">Borrow for</th>
              <th scope="col">Lend and earn</th>
              <th scope="col">Free</th>
            </tr>
          </thead>
          <tbody>
            {markets.map(({ market: m, snapshot: x }) => (
              <tr key={m.id}>
                <th scope="row">
                  <a href={`#borrow/${m.id}`}>{m.symbol}</a>
                </th>
                <td>{x ? fmt(x.oracle.price, 2) : '…'} ETH</td>
                <td>{x ? fmtWadPct(aprFromRate(x.pool.borrowRatePerSecond)) : '…'}</td>
                <td>{x ? fmtWadPct(aprFromRate(x.pool.supplyRatePerSecond)) : '…'}</td>
                <td>{x ? fmt(minBig(maxBig(0n, x.vault.globalDebtCap - x.pool.totalDebt), x.pool.cash), 2) : '…'} ETH</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="block">
        <h2>What is Inkpawn?</h2>
        <p className="lead">
          A place to borrow and lend ETH. Every loan is backed by {names}, the tokens behind NFT collections on Ink. You use it with
          your own wallet: no sign-up and no paperwork.
        </p>
      </section>

      <section className="block">
        <h2>What does it do?</h2>
        <div>
          <p className="lead">It connects people who have ETH to spare with people who need ETH and own {names}.</p>
          <div className="flow">
            <div className="flow-box"><strong>People with ETH</strong><span>lend it</span></div>
            <div className="flow-arrows"><span className="go">ETH</span><span className="back">ETH + interest</span></div>
            <div className="flow-box flow-main"><strong>Inkpawn</strong><span>lends the ETH, holds the tokens</span></div>
            <div className="flow-arrows"><span className="go">ETH</span><span className="back">Tokens, until repaid</span></div>
            <div className="flow-box"><strong>People with {names}</strong><span>borrow, then repay</span></div>
          </div>
        </div>
      </section>

      <section className="block">
        <h2>How do I use it, and what do I get?</h2>
        <div className="paths">
          <article>
            <h3>I have {names}</h3>
            <ol>
              <li>Choose how much to leave.</li>
              <li>Get ETH, up to {snapshot ? fmtBps(snapshot.vault.maxLtvBps, 0) : 'a part'} of what it is worth.</li>
              <li>Repay whenever you want and take your tokens back.</li>
            </ol>
            <p className="gain">
              <strong>You get ETH now, without selling.</strong>{' '}
              {snapshot && loanFor1 !== undefined && loanFor1 > 0n && (
                <>For 1 {symbol}, up to {fmtEth(loanFor1, 2)}, at {fmtWadPct(ratesAfter(snapshot.pool, { borrow: loanFor1 }).borrow, 1)} a year.</>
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
              <strong>You get interest on your ETH.</strong> {snapshot && <Earnings pool={snapshot.pool} symbol={symbol} many={markets.length > 1} />}
            </div>
            <a href="#lend">See what you could earn</a>
          </article>
        </div>
        <p className="no-nft">
          <strong>No NFT?</strong> You can lend ETH, or borrow with a small part of a token. <a href="#docs/start">Start here</a>
        </p>
      </section>

      <section className="block">
        <h2>Before you start</h2>
        <div>
          <ul className="know">
            <li><strong>If you borrow:</strong> when the price falls too much, everything you left is sold to pay your loan. What is left over comes back to you in ETH.</li>
            <li><strong>If you lend:</strong> when the price falls very fast, the sale may not cover the loans, and you can lose part or all of your ETH.</li>
            <li><strong>It is new:</strong> no outside firm has audited it. Only use what you can afford to lose.</li>
          </ul>
          <a href="#risks">Read all the risks</a> or <a href="#docs">how it works in detail</a>
        </div>
      </section>
    </div>
  )
}

function Earnings({ pool, symbol, many }: { pool: PoolState; symbol: string; many: boolean }) {
  const [input, setInput] = useState('1')
  const amount = parseAmount(input)
  return (
    <>
      <label>
        Lend{' '}
        <input className="inline-input" inputMode="decimal" aria-label="ETH to lend" value={input} onChange={(e) => setInput(e.target.value)} /> ETH{many && ` to the ${symbol} pool`}
      </label>{' '}
      and you would earn about <b>{amount === undefined ? '—' : fmtEth((amount * ratesAfter(pool, { lend: amount }).lend) / WAD, 4)}</b> in a year. The rate
      changes every day.
    </>
  )
}
