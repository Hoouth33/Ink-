import { m } from 'framer-motion'
import { useEffect, useRef, useState } from 'react'
import type { MarketId } from '../config/markets'
import { useProtocol } from '../data/ProtocolProvider'
import { EASE_OUT } from '../lib/motion'

const KEY = 'inkvault:nft-warning-ack'

export function hasAckedNftWarning(market: MarketId, address: string): boolean {
  try {
    return localStorage.getItem(`${KEY}:${market}:${address.toLowerCase()}`) === '1'
  } catch {
    return false
  }
}

function ack(market: MarketId, address: string) {
  try {
    localStorage.setItem(`${KEY}:${market}:${address.toLowerCase()}`, '1')
  } catch {
    /* storage unavailable: the warning just shows again next time */
  }
}

/** Shown before a wallet's first WIRED deposit. */
export function NftWarningModal({
  address,
  onAccept,
  onCancel,
}: {
  address: string
  onAccept: () => void
  onCancel: () => void
}) {
  const { market } = useProtocol()
  const { symbol, nft } = market
  const [checked, setChecked] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  // A native modal dialog keeps the focus inside and closes with Escape.
  useEffect(() => dialog.current?.showModal(), [])
  return (
    <dialog ref={dialog} className="modal" aria-labelledby="nft-title" onCancel={onCancel}>
      <m.div
        initial={{ opacity: 0, y: 14, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.28, ease: EASE_OUT }}
      >
        <h2 id="nft-title">Your NFTs will change</h2>
        <p>
          Each whole {symbol} in your wallet comes with an NFT, one of the {nft.many}. When you leave {symbol} here, the tokens move out of your wallet,
          and that changes your NFTs:
        </p>
        <ul>
          <li>
            <strong>The ones that are {nft.plain} disappear</strong> when their tokens leave your wallet.
          </li>
          <li>
            When your {symbol} comes back, you get <strong>new NFTs, maybe with different art</strong>, one for each whole {symbol}.
          </li>
          <li>
            <strong>{nft.active} cannot be used here.</strong>
          </li>
        </ul>
        <label className="check">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />I understand that my NFTs
          will disappear and may come back with different art.
        </label>
        <div className="modal-actions">
          <button className="btn btn-quiet" onClick={onCancel}>
            Cancel
          </button>
          <button
            className="btn"
            disabled={!checked}
            onClick={() => {
              ack(market.id, address)
              onAccept()
            }}
          >
            Continue
          </button>
        </div>
      </m.div>
    </dialog>
  )
}
