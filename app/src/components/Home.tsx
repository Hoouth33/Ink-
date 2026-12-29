import { m } from 'framer-motion'
import { ArrowRight, Clock3, Gauge, Shield, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import { USE_MOCK } from '../config/markets'
import { useMarkets } from '../data/ProtocolProvider'
import { fmtBps, fmtEth } from '../lib/format'
import { MarketCards, MetricsSection } from './Metrics'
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

      <section className="how" id="how" aria-labelledby="how-title">
        <div className="wide">
          <header className="feature-head how-head">
            <h2 id="how-title">Your tokens wait here while you use the ETH</h2>
            <a className="btn btn-quiet" href="#borrow">Borrow ETH <ArrowRight size={16} aria-hidden="true" /></a>
          </header>
          <ol className="scenes" role="list">
            <Scene step={1} title="Leave your tokens">
              One ordinary NFT comes with one token, already in your wallet. A part of a token works too.
            </Scene>
            <Scene step={2} title="Get ETH at once">
              Up to {maxLtv} of what your tokens are worth. The rest is room for the price to fall.
            </Scene>
            <Scene step={3} title="Repay and take them back">
              There is no deadline. The NFT that comes back may have different art.
            </Scene>
          </ol>
          <p className="no-nft">
            <span><strong>No NFT?</strong> You can lend ETH, or borrow with part of a token.</span>
            <a href="#docs/start">Start here <ArrowRight size={15} aria-hidden="true" /></a>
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

function Scene({ step, title, children }: { step: number; title: string; children: ReactNode }) {
  return (
    <m.li whileHover="hover">
      <div className="scene">
        <m.img
          src={`${import.meta.env.BASE_URL}loan-sequence.webp`} alt="" width="1800" height="600" loading="lazy"
          style={{ y: '-50%' }} variants={{ hover: { scale: 1.02 } }}
        />
      </div>
      <div className="scene-copy">
        <span className="scene-step" aria-hidden="true">0{step}</span>
        <div>
          <h3>{title}</h3>
          <p>{children}</p>
        </div>
      </div>
    </m.li>
  )
}
