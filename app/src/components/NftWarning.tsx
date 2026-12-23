import { useEffect, useRef, useState } from 'react'

const KEY = 'inkwell:nft-warning-ack'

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
        <h2 id="nft-title">Before you deposit WIRED</h2>
        <p>
          WIRED is a Chimera 404 token: every whole token in your wallet is paired with an NFT. Inkwell takes the{' '}
          <strong>token side</strong> as collateral, so depositing moves the tokens out of your wallet.
        </p>
        <ul>
          <li>
            <strong>Your unactivated WIRED NFTs dissolve</strong> when the tokens behind them leave your wallet.
          </li>
          <li>
            When tokens come back (after you withdraw collateral), <strong>new NFTs are minted</strong>, one per whole
            token, and their <strong>artwork may differ</strong> from the ones you had.
          </li>
          <li>
            <strong>Activated (earning) NFTs are not supported.</strong> Do not deposit tokens that back an activated
            NFT.
          </li>
        </ul>
        <label className="check">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />I understand that my
          unactivated NFTs will dissolve and may come back with different artwork.
        </label>
        <div className="modal-actions">
          <button className="btn btn-ghost" onClick={onCancel}>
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
