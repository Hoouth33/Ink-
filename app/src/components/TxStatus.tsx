import { txUrl } from '../config/chain'
import { useProtocol } from '../data/ProtocolProvider'
import type { TxState } from '../lib/useTx'

export function TxStatus({ state, onClose }: { state: TxState; onClose: () => void }) {
  const { mode } = useProtocol()
  if (state.status === 'idle') return null

  const link =
    'hash' in state && state.hash ? (
      mode === 'mock' ? (
        <span className="muted"> (demo transaction, not on chain)</span>
      ) : (
        <>
          {' '}
          <a href={txUrl(state.hash)} target="_blank" rel="noreferrer">
            View on explorer ↗
          </a>
        </>
      )
    ) : null

  const cls = { signing: 'info', pending: 'info', success: 'ok', error: 'err' }[state.status]
  return (
    <div className={`tx tx-${cls}`} role="status" aria-live="polite">
      {state.status === 'signing' && (
        <>
          <span className="spinner" /> {state.label}: confirm in your wallet…
        </>
      )}
      {state.status === 'pending' && (
        <>
          <span className="spinner" /> {state.label}: waiting for confirmation…{link}
        </>
      )}
      {state.status === 'success' && (
        <>
          ✓ {state.label}: done.{link}
        </>
      )}
      {state.status === 'error' && (
        <>
          ✕ {state.label} did not go through. {state.message}
          {link}
        </>
      )}
      {(state.status === 'success' || state.status === 'error') && (
        <button className="tx-close" onClick={onClose} aria-label="Dismiss">
          ×
        </button>
      )}
    </div>
  )
}
