import { mockControls } from '../data/mock'
import { useProtocol } from '../data/ProtocolProvider'

/** Only in mock mode: flip the protocol states the UI has to handle. */
export function DemoControls() {
  const { snapshot } = useProtocol()
  if (!snapshot) return null
  const { oracle, vault, user } = snapshot
  return (
    <details className="card demo">
      <summary>Demo controls: change the price and test the warnings</summary>
      <div className="demo-grid">
        <label className="check">
          <input type="checkbox" checked={oracle.safe} onChange={(e) => mockControls.setOracleSafe(e.target.checked)} />
          Price OK
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={vault.borrowPaused}
            onChange={(e) => mockControls.setBorrowPaused(e.target.checked)}
          />
          New loans closed
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={user?.isWhitelisted ?? false}
            onChange={(e) => mockControls.setWhitelisted(e.target.checked)}
          />
          Wallet can borrow
        </label>
        <div className="demo-buttons">
          <button className="btn btn-ghost btn-sm" onClick={() => mockControls.movePrice(-10)}>
            WIRED −10%
          </button>
          <button className="btn btn-ghost btn-sm" onClick={() => mockControls.movePrice(10)}>
            WIRED +10%
          </button>
          <button className="btn btn-ghost btn-sm" onClick={() => mockControls.reset()}>
            Reset
          </button>
        </div>
      </div>
    </details>
  )
}
