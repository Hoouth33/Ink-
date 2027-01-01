import { m } from 'framer-motion'
import { ArrowRight, ArrowUpRight, Coins, Copy, Flame, Percent } from 'lucide-react'
import { useRef, useState } from 'react'
import { addressUrl } from '../config/chain'
import { PAWN, PAWN_STAKING } from '../config/markets'
import { fmt, fmtBps } from '../lib/format'
import { PAWN_TIERS } from '../lib/metrics'
import { fadeUp, revealViewport, stagger } from '../lib/motion'
import { BusyButton } from './BusyButton'
import { Magnetic } from './Motion'
import { StakeBoost } from './StakeBoost'

export function Token() {
  const [copyState, setCopyState] = useState<'idle' | 'copying' | 'copied' | 'error'>('idle')
  const copying = useRef(false)
  const copy = async () => {
    if (copying.current) return
    copying.current = true
    setCopyState('copying')
    try {
      await navigator.clipboard.writeText(PAWN)
      setCopyState('copied')
    } catch {
      setCopyState('error')
    } finally {
      copying.current = false
    }
  }

  return (
    <section className="token" id="token" aria-labelledby="token-title">
      <div className="wide">
        <m.div
          className="token-feature"
          variants={fadeUp}
          initial="hidden"
          whileInView="show"
          viewport={revealViewport}
        >
          <div className="token-copy">
            <h2 id="token-title">The PAWN token</h2>
            <p>Stake Inkpawn’s token to share in protocol fees paid in ETH and pay less interest on loans in the fungible-token markets. NFT loans do not earn the rebate.</p>
            <Magnetic>
              <m.a className="btn" href="#stake" whileTap={{ scale: 0.98 }}>
                {PAWN_STAKING ? 'Stake PAWN' : 'View staking tiers'} <ArrowRight size={16} aria-hidden="true" />
              </m.a>
            </Magnetic>
            <div className="token-contract">
              <p>Official PAWN address on Ink</p>
              <code>{PAWN}</code>
              <p className="token-address-note">Compare this address before buying PAWN.</p>
              <div className="token-links">
                <BusyButton
                  className="btn btn-quiet"
                  pending={copyState === 'copying'}
                  pendingLabel="Copying…"
                  onClick={() => void copy()}
                >
                  <Copy size={15} aria-hidden="true" />
                  <span aria-live="polite">{copyState === 'copied' ? 'Copied' : 'Copy address'}</span>
                </BusyButton>
                <a href={addressUrl(PAWN)} target="_blank" rel="noreferrer">
                  View on explorer <ArrowUpRight size={15} aria-hidden="true" />
                </a>
              </div>
              {copyState === 'error' && <p role="status">Clipboard unavailable. Select the address to copy it.</p>}
            </div>
          </div>
          <m.div className="token-art" whileHover="hover">
            <m.img
              src={`${import.meta.env.BASE_URL}pawn-token.webp`} alt="" width="1152" height="768" loading="lazy"
              variants={{ hover: { scale: 1.035 } }}
            />
          </m.div>
        </m.div>

        <section className="token-use-section" aria-labelledby="token-uses-title">
          <m.h3
            id="token-uses-title"
            variants={fadeUp}
            initial="hidden"
            whileInView="show"
            viewport={revealViewport}
          >
            What PAWN is for
          </m.h3>
          <m.div
            className="token-uses"
            variants={stagger}
            initial="hidden"
            whileInView="show"
            viewport={revealViewport}
          >
            <m.article variants={fadeUp}>
              <Coins size={22} aria-hidden="true" />
              <p className="token-use-stat">50%</p>
              <h4>Distributable fees to stakers</h4>
              <p>Stakers receive their share in ETH in proportion to their stake and time staked, streamed over 7 days from each deposit. Rewards depend on what is deposited, with no promised rate.</p>
            </m.article>
            <m.article variants={fadeUp}>
              <Percent size={22} aria-hidden="true" />
              <p className="token-use-stat">3–15%</p>
              <h4>Pay less loan interest</h4>
              <p>Qualifying stakes earn an ETH rebate on loan interest. Your tier activates after 12 hours, and unstaking takes 3 days.</p>
              <details className="token-tier-details">
                <summary>Discount tiers</summary>
                <dl>
                  {PAWN_TIERS.map(([amount, discount]) => (
                    <div key={amount.toString()}>
                      <dt>{fmt(amount, 0)} PAWN</dt>
                      <dd>{fmtBps(discount, 0)}</dd>
                    </div>
                  ))}
                </dl>
                <a href="#stake">Go to staking <ArrowRight size={14} aria-hidden="true" /></a>
              </details>
            </m.article>
            <m.article variants={fadeUp}>
              <Flame size={22} aria-hidden="true" />
              <p className="token-use-stat">25%</p>
              <h4>Buyback and burn</h4>
              <p>This share funds PAWN buybacks and burns. Another 25% goes to reserves and liquidity. The Safe funds rebates before splitting revenue.</p>
            </m.article>
          </m.div>
          <StakeBoost compact />
          <details className="details token-future">
            <summary>Possible future uses</summary>
            <p>
              Governance, early access to new markets, keeper and liquidation incentives, and discounts on future
              Inkpawn products are under consideration. These uses are inactive and have no guaranteed return or launch date.
            </p>
          </details>
        </section>
      </div>
    </section>
  )
}
