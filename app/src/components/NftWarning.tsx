import { useEffect, useRef, useState } from 'react'

const KEY = 'inkvault:nft-warning-ack'

export function hasAckedNftWarning(address: string): boolean {
  try {
    return localStorage.getItem(`${KEY}:${address.toLowerCase()}`) === '1'
  } catch {
    return false
  }
}

function ack(address: string) {
  try {
    localStorage.setItem(`${KEY}:${address.toLowerCase()}`, '1')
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
  const [checked, setChecked] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  // A native modal dialog keeps the focus inside and closes with Escape.
  useEffect(() => dialog.current?.showModal(), [])
  return (
    <dialog ref={dialog} className="modal" aria-labelledby="nft-title" onCancel={onCancel}>
        <h2 id="nft-title">Your NFTs will change</h2>
        <p>
          Each whole WIRED in your wallet comes with an NFT. When you leave WIRED here, the tokens move out of your wallet,
          and that changes your NFTs:
        </p>
        <ul>
          <li>
            <strong>The NFTs you have not activated disappear</strong> when their tokens leave your wallet.
          </li>
          <li>
            When your WIRED comes back, you get <strong>new NFTs, maybe with different art</strong>, one for each whole
            WIRED.
          </li>
          <li>
            <strong>Activated NFTs (the ones that earn) cannot be used here.</strong>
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
              ack(address)
              onAccept()
            }}
          >
            Continue
          </button>
        </div>
    </dialog>
  )
}
