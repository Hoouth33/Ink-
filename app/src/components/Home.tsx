import type { ReactNode } from 'react'
import { useMarkets } from '../data/ProtocolProvider'
import { aprFromRate, fmt, fmtBps, fmtEth, fmtWadPct, maxBig, minBig } from '../lib/format'
import { Sprite } from './Sprite'
import { Stake } from './Stake'
import { Row } from './Stat'
import { Token } from './Token'

/** Everything under the ticket: the markets, how a loan goes, and what to know before using it. */
export function Home() {
  const markets = useMarkets()
  const s = markets.find((m) => m.snapshot)?.snapshot
  const maxLtv = s ? fmtBps(s.vault.maxLtvBps, 0) : 'a part'
  return (
    <>
      <section className="markets" id="markets" aria-label="Markets">
        {markets.map(({ market: m, snapshot: x }, i) => {
          const most = x && minBig((x.oracle.price * x.vault.maxLtvBps) / 10_000n, x.vault.walletDebtCap, x.vault.globalDebtCap)
          return (
            <article key={m.id}>
              <div className="sprites">
                {[0, 1, 2, 3].map((n) => <Sprite key={n} market={m.id} n={n} look={n === 3 && i % 2 === 0 ? 4 : n} />)}
              </div>
              <h2>{m.symbol}</h2>
              <div>
                <Row label="Worth now" value={x ? `${fmt(x.oracle.price, 2)} ETH` : '…'} />
                <Row label={`For 1 ${m.symbol} you can get`} value={most !== undefined ? `up to ${fmtEth(most, 2)}` : '…'} />
                <Row label="Borrow for" value={x ? `${fmtWadPct(aprFromRate(x.pool.borrowRatePerSecond))} a year` : '…'} />
                <Row label="Lend and earn" value={x ? `${fmtWadPct(aprFromRate(x.pool.supplyRatePerSecond))} a year` : '…'} />
                <Row label="Free to borrow" value={x ? `${fmt(minBig(maxBig(0n, x.vault.globalDebtCap - x.pool.totalDebt), x.pool.cash), 2)} ETH` : '…'} />
              </div>
              <p className="go">
                <a href={`#borrow/${m.id}`}>Borrow with {m.symbol}</a> <a href={`#lend/${m.id}`}>Lend to this pool</a>
              </p>
            </article>
          )
        })}
      </section>

      <section className="how" id="how">
        <div className="wide">
          <h2>Your tokens wait here while you use the ETH</h2>
          <div className="scenes">
            <Scene title="Leave your tokens" art={<div className="tilt"><Sprite market="wired" look={3} /></div>}>
              One ordinary NFT comes with one token, already in your wallet. A part of a token works too.
            </Scene>
            <Scene
              title="Get ETH at once"
              art={
                <svg className="coin" viewBox="104 14 92 148" aria-hidden>
                  <path fill="#0a0d14" d="M150 18l44 70-44 26-44-26Z" />
                  <path fill="#525b6e" d="M150 18v96l44-26Z" />
                  <path fill="#0a0d14" d="M106 98l44 26 44-26-44 60Z" />
                </svg>
              }
            >
              Up to {maxLtv} of what your tokens are worth. The rest is room for the price to fall.
            </Scene>
            <Scene title="Repay and take them back" art={<div className="tilt back"><Sprite market="wired" n={2} look={1} /></div>}>
              There is no deadline. The NFT that comes back may have different art.
            </Scene>
          </div>
          <p className="no-nft">
            <strong>No NFT?</strong> You can lend ETH, or borrow with a small part of a token. <a href="#docs/start">Start here</a>
          </p>
        </div>
      </section>

      <Token />

      <Stake />

      <section className="security" id="security">
        <div className="wide">
          <h2>Check it for yourself</h2>
          <div className="proofs">
            <div>
              <h3>3 of 3</h3>
              <p>All three owners must sign any change to the contracts. There is no waiting period.</p>
              <a href="#docs/control">Who is in control</a>
            </div>
            <div>
              <h3>{s ? fmtEth(s.vault.globalDebtCap, 2) : '…'}</h3>
              <p>The most each market lends in total. It is low on purpose, so known attacks do not pay.</p>
              <a href="#docs/limits">All limits</a>
            </div>
            <div>
              <h3>30 minutes</h3>
              <p>Loans are closed on the average price of the last half hour, not on a sudden dip.</p>
              <a href="#docs/liquidations">How liquidations work</a>
            </div>
          </div>
          <div className="know">
            <p><strong>If you borrow:</strong> when the price falls too much, everything you left is sold to pay your loan. What is left over comes back to you in ETH.</p>
            <p><strong>If you lend:</strong> when the price falls very fast, the sale may not cover the loans, and you can lose part or all of your ETH.</p>
          </div>
        </div>
      </section>
    </>
  )
}

function Scene({ title, art, children }: { title: string; art: ReactNode; children: ReactNode }) {
  return (
    <article>
      <div className="scene">
        {art}
        <svg className="sea" viewBox="0 0 300 70" preserveAspectRatio="none" aria-hidden>
          <path fill="#1b3fd6" d="M0 12c40-14 72 10 118 0s66-16 104-4 52 6 78-2v64H0Z" />
        </svg>
      </div>
      <h3>{title}</h3>
      <p>{children}</p>
    </article>
  )
}
