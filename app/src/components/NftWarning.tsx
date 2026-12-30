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

/** Shown before a wallet's first collateral deposit in a market. */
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
        <h2 id="nft-title">{market.nftLinked ? 'Your NFTs will change' : `Only the ${symbol} coin is collateral`}</h2>
        {market.nftLinked ? (
          <>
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
                <strong>{nft.active} cannot be used in this fungible market.</strong> They belong in{' '}
                <a href="#nft-loans">NFT loans</a>, where the same piece comes back.
              </li>
            </ul>
          </>
        ) : (
          <>
            <p>
              {symbol} in this market is the fungible coin only. The {nft.many} are separate ERC-721 NFTs and stay
              in your wallet when you leave {symbol} here. To borrow against a creature itself, use{' '}
              <a href="#nft-loans/siphon">NFT loans</a>.
            </p>
            <ul>
              <li>
                <strong>A {nft.one} cannot be left in this market.</strong> Deposit it in NFT loans, or convert it
                first if you want the coin, outside Inkpawn.
              </li>
              <li>
                Converting a creature back returns <strong>0.95 {symbol}</strong>: 5% is burned, so it is worth less than
                a whole coin.
              </li>
              <li>When your {symbol} comes back, it comes back as the coin. No creature is minted or returned by Inkpawn.</li>
            </ul>
          </>
        )}
        <label className="check">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          {market.nftLinked
            ? 'I understand that my NFTs will disappear and may come back with different art.'
            : `I understand that only the fungible ${symbol} coin is collateral, and my ${nft.many} stay in my wallet.`}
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
