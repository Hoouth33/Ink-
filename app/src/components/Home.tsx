import { ArrowRight, Clock3, Gauge, Shield, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import { USE_MOCK } from '../config/markets'
import { useMarkets } from '../data/ProtocolProvider'
import { fmtBps, fmtEth } from '../lib/format'
import { MarketCards, MetricsSection } from './Metrics'
import { Sprite } from './Sprite'
import { Stake } from './Stake'
import { Token } from './Token'

/** Everything under the hero: markets, metrics, how a loan goes, PAWN, staking, and what to know before using it. */
export function Home() {
  const markets = useMarkets()
  const s = markets.find((m) => m.snapshot)?.snapshot
  const maxLtv = s ? fmtBps(s.vault.maxLtvBps, 0) : 'a part'
  return (
    <>
      <MarketCards />

      <MetricsSection />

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

      <section className="security" id="security" aria-labelledby="security-title">
        <div className="wide">
          <header className="security-head">
            <div>
              <h2 id="security-title">Security and risk</h2>
              <p>Check who controls Inkpawn, what limits each market, and when collateral can be sold.</p>
            </div>
            <a className="btn btn-quiet" href="#docs/contracts">Verify contracts <ArrowRight size={16} aria-hidden="true" /></a>
          </header>
          <div className="proofs">
            <article>
              <Shield size={22} aria-hidden="true" />
              <h3>Contract control</h3>
              <p>All three owners must sign to change the contracts. Changes can take effect immediately.</p>
              <a href="#docs/control">Who is in control <ArrowRight size={14} aria-hidden="true" /></a>
            </article>
            <article>
              <Gauge size={22} aria-hidden="true" />
              <h3>{USE_MOCK ? 'Demo debt caps' : 'Market debt caps'}</h3>
              <dl>
                {markets.map(({ market, snapshot, stale }) => (
                  <div key={market.id}>
                    <dt>{market.symbol}</dt>
                    <dd>{snapshot ? fmtEth(snapshot.vault.globalDebtCap, 2) : '—'}{stale && ' (stale)'}</dd>
                  </div>
                ))}
              </dl>
              <a href="#docs/limits">All limits <ArrowRight size={14} aria-hidden="true" /></a>
            </article>
            <article>
              <Clock3 size={22} aria-hidden="true" />
              <h3>Liquidation pricing</h3>
              <p>Liquidations use the average price over the previous 30 minutes.</p>
              <a href="#docs/liquidations">How liquidations work <ArrowRight size={14} aria-hidden="true" /></a>
            </article>
          </div>
          <div className="know">
            <h3><TriangleAlert size={20} aria-hidden="true" /> What you can lose</h3>
            <div>
              <h4>Borrowers</h4>
              <p>When the price falls too far, all your collateral can be sold to repay your loan. Any surplus comes back to you in ETH.</p>
            </div>
            <div>
              <h4>Lenders</h4>
              <p>When the price falls fast, the sale may fall short of the debt. You can lose part or all of your ETH.</p>
            </div>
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
