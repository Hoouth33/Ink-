import { m } from 'framer-motion'
import { ArrowRight, Clock3, Gauge, Shield, TriangleAlert } from 'lucide-react'
import { useRef, type ReactNode } from 'react'
import { USE_MOCK } from '../config/markets'
import { useMarkets } from '../data/ProtocolProvider'
import { fmtEth } from '../lib/format'
import { fadeUp, gsap, revealViewport, stagger, useGSAP } from '../lib/motion'
import { MarketCards, MetricsSection } from './Metrics'
import { Stake } from './Stake'
import { Token } from './Token'

/** Everything under the hero: markets, metrics, how a loan goes, PAWN, staking, and what to know before using it. */
export function Home() {
  const markets = useMarkets()
  const root = useRef<HTMLDivElement>(null)

  // Scroll-linked parallax on the story strip and staking art. Off for reduced motion.
  useGSAP(() => {
    const mm = gsap.matchMedia()
    mm.add('(prefers-reduced-motion: no-preference)', () => {
      const scenes = gsap.utils.toArray<HTMLElement>('.scene-track', root.current)
      scenes.forEach((track) => {
        gsap.fromTo(
          track,
          { yPercent: -2 },
          {
            yPercent: 2,
            ease: 'none',
            scrollTrigger: {
              trigger: track.closest('.scene'),
              start: 'top bottom',
              end: 'bottom top',
              scrub: 0.6,
            },
          },
        )
      })
      const art = root.current?.querySelector<HTMLElement>('.stake-art')
      if (art) {
        gsap.fromTo(
          art,
          { yPercent: -3, scale: 1.04 },
          {
            yPercent: 3,
            scale: 1.04,
            ease: 'none',
            scrollTrigger: { trigger: art.parentElement, start: 'top bottom', end: 'bottom top', scrub: 0.8 },
          },
        )
      }
    }, root.current ?? undefined)
    return () => mm.revert()
  }, { scope: root })

  return (
    <m.div
      ref={root}
      className="home-motion"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.3, ease: 'easeOut' }}
    >
      <MarketCards />

      <MetricsSection />

      <section className="how" id="how" aria-labelledby="how-title">
        <div className="wide">
          <m.header
            className="feature-head how-head"
            variants={fadeUp}
            initial="hidden"
            whileInView="show"
            viewport={revealViewport}
          >
            <h2 id="how-title">Your tokens wait here while you use the ETH</h2>
            <a className="btn btn-quiet" href="#borrow">Borrow ETH <ArrowRight size={16} aria-hidden="true" /></a>
          </m.header>
          <m.ol
            className="scenes"
            role="list"
            variants={stagger}
            initial="hidden"
            whileInView="show"
            viewport={revealViewport}
          >
            <Scene step={1} title="Leave your tokens">
              For WIRED and QUOTRON, one ordinary NFT comes with one token, already in your wallet. SIPHON is the
              fungible coin itself; its creature NFT stays with you. A part of a token works too.
            </Scene>
            <Scene step={2} title="Get ETH at once">
              Up to each market's limit of what your tokens are worth. The rest is room for the price to fall.
            </Scene>
            <Scene step={3} title="Repay and take them back">
              There is no deadline. For WIRED and QUOTRON, the NFT that comes back may have different art.
            </Scene>
          </m.ol>
          <m.p
            className="no-nft"
            variants={fadeUp}
            initial="hidden"
            whileInView="show"
            viewport={revealViewport}
          >
            <span><strong>No NFT?</strong> You can lend ETH, or borrow with part of a token.</span>
            <a href="#docs/start">Start here <ArrowRight size={15} aria-hidden="true" /></a>
          </m.p>
        </div>
      </section>

      <Token />

      <Stake />

      <section className="security" id="security" aria-labelledby="security-title">
        <div className="wide">
          <m.header
            className="security-head"
            variants={fadeUp}
            initial="hidden"
            whileInView="show"
            viewport={revealViewport}
          >
            <div>
              <h2 id="security-title">Security and risk</h2>
              <p>Check who controls Inkpawn, what limits each market, and when collateral can be sold.</p>
            </div>
            <a className="btn btn-quiet" href="#docs/contracts">Verify contracts <ArrowRight size={16} aria-hidden="true" /></a>
          </m.header>
          <m.div
            className="proofs"
            variants={stagger}
            initial="hidden"
            whileInView="show"
            viewport={revealViewport}
          >
            <m.article variants={fadeUp}>
              <Shield size={22} aria-hidden="true" />
              <h3>Contract control</h3>
              <p>All three owners must sign to change the contracts. Changes can take effect immediately.</p>
              <a href="#docs/control">Who is in control <ArrowRight size={14} aria-hidden="true" /></a>
            </m.article>
            <m.article variants={fadeUp}>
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
            </m.article>
            <m.article variants={fadeUp}>
              <Clock3 size={22} aria-hidden="true" />
              <h3>Liquidation pricing</h3>
              <p>
                Liquidations use the average price over the previous 30 minutes, or 1 hour for SIPHON, whose price
                crosses two pools.
              </p>
              <a href="#docs/liquidations">How liquidations work <ArrowRight size={14} aria-hidden="true" /></a>
            </m.article>
          </m.div>
          <m.div
            className="know"
            variants={fadeUp}
            initial="hidden"
            whileInView="show"
            viewport={revealViewport}
          >
            <h3><TriangleAlert size={20} aria-hidden="true" /> What you can lose</h3>
            <div>
              <h4>Borrowers</h4>
              <p>When the price falls too far, all your collateral can be sold to repay your loan. Any surplus comes back to you in ETH.</p>
            </div>
            <div>
              <h4>Lenders</h4>
              <p>When the price falls fast, the sale may fall short of the debt. You can lose part or all of your ETH.</p>
            </div>
          </m.div>
        </div>
      </section>
    </m.div>
  )
}

function Scene({ step, title, children }: { step: number; title: string; children: ReactNode }) {
  return (
    <m.li variants={fadeUp} whileHover="hover">
      <div className="scene">
        <div className="scene-track">
          <m.img
            src={`${import.meta.env.BASE_URL}loan-sequence.webp`} alt="" width="1800" height="600" loading="lazy"
            variants={{ hover: { scale: 1.025 } }}
          />
        </div>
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
