import { useState } from 'react'
import { addressUrl } from '../config/chain'
import { PAWN } from '../config/markets'

/** Inkpawn's own token. It has nothing to do with the markets: it is not collateral. */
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
        <div>
          <p>This is the only official address, on the Ink network. Compare it before you buy: anyone can copy the name.</p>
          <p className="address">{PAWN}</p>
          <p className="token-links">
            <button type="button" className="btn" onClick={() => void copy()}>
              <span aria-live="polite">{note ?? 'Copy address'}</span>
            </button>
            <a href={addressUrl(PAWN)} target="_blank" rel="noreferrer">View on explorer</a>
          </p>
          <p>You do not need PAWN to borrow or lend, and it is not accepted as collateral.</p>
        </div>
      </div>
    </section>
  )
}
