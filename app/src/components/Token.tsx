import { useState } from 'react'
import { addressUrl } from '../config/chain'
import { PAWN, PAWN_STAKING } from '../config/markets'

/** PAWN, Inkpawn's own token: what it is for now, and what it may be for later. */
export function Token() {
  const [note, setNote] = useState<string>()
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(PAWN)
      setNote('Copied')
    } catch {
      setNote('Select it and copy')
    }
    setTimeout(() => setNote(undefined), 2500)
  }
  return (
    <section className="token" id="token">
      <div className="wide">
        <h2>The PAWN token</h2>
        <p className="token-lede">
          PAWN is at the centre of Inkpawn. Staking it is how holders share in what the protocol earns and pay less
          to borrow.
        </p>
        <p>This is the only official address, on the Ink network. Compare it before you buy: anyone can copy the name.</p>
        <p className="address">{PAWN}</p>
        <p className="token-links">
          <button type="button" className="btn" onClick={() => void copy()}>
            <span aria-live="polite">{note ?? 'Copy address'}</span>
          </button>
          <a href={addressUrl(PAWN)} target="_blank" rel="noreferrer">View on explorer</a>
        </p>

        <h3 className="token-uses-title">What PAWN is for</h3>
        <div className="token-uses">
          <div>
            <h4>Earn from protocol fees</h4>
            <p>
              Stake PAWN to share protocol fee revenue paid in ETH. By policy, 50% of protocol fee revenue goes to
              stakers, shared in proportion to the PAWN staked. There is no promised rate: stakers earn only what is
              actually deposited.
            </p>
          </div>
          <div>
            <h4>Pay less interest</h4>
            <p>
              Staking also cuts the interest on a loan in either market: 250,000 PAWN takes 3% off the interest,
              1,000,000 takes 5%, 5,000,000 takes 10% and 20,000,000 takes 15%. The discount comes back as a rebate
              paid from protocol fees, counts after 12 hours of staking, and unstaking takes a 3 day cooldown.
            </p>
          </div>
          <div>
            <h4>Buyback and burn</h4>
            <p>
              By policy, 25% of protocol fee revenue goes to buying PAWN back and burning it, so protocol earnings
              feed back into the token. The remaining 25% goes to reserve and liquidity. The split is policy
              executed by the Safe, not automated in a contract; rebate funding comes out of fee revenue before the
              split.
            </p>
          </div>
        </div>

        <div className="token-future">
          <h3>Possible future uses</h3>
          <p>
            PAWN may also be used for governance over protocol parameters and new markets, priority access when new
            markets launch, keeper and liquidation incentives, and discounts on future Inkpawn products. These are
            possibilities being explored, not promises: none of them is live, and none comes with a guaranteed
            return or a date.
          </p>
        </div>

        <p className="token-status">
          {PAWN_STAKING ? (
            <>
              Staking is open: <a href="#stake">stake PAWN</a>.
            </>
          ) : (
            <>
              <strong>Staking is not live yet.</strong> The staking vault is not deployed, so there is nowhere to
              stake today. Do not send PAWN to the token address or to any address claiming to be the staking
              vault. <a href="#stake">See the planned tiers</a>.
            </>
          )}
        </p>
      </div>
    </section>
  )
}
