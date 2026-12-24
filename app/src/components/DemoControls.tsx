import { mockControls } from '../data/mock'
import { useProtocol } from '../data/ProtocolProvider'

/** Only in mock mode: flip the protocol states the UI has to handle. */
export function DemoControls() {
  const { snapshot, market } = useProtocol()
  const controls = mockControls(market)
  if (!snapshot) return null
  const { oracle, vault, user } = snapshot
  return (
    <details className="details demo">
      <summary>Demo controls: change the price and test the warnings</summary>
      <div className="demo-grid">
        <label className="check">
          <input type="checkbox" checked={oracle.safe} onChange={(e) => controls.setOracleSafe(e.target.checked)} />
          Price OK
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={vault.borrowPaused}
            onChange={(e) => controls.setBorrowPaused(e.target.checked)}
          />
          New loans closed
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={user?.isWhitelisted ?? false}
            onChange={(e) => controls.setWhitelisted(e.target.checked)}
          />
          Wallet can borrow
        </label>
        <div className="demo-buttons">
          <button className="btn btn-quiet" onClick={() => controls.movePrice(-10)}>
            {market.symbol} −10%
          </button>
          <button className="btn btn-quiet" onClick={() => controls.movePrice(10)}>
            {market.symbol} +10%
          </button>
          <button className="btn btn-quiet" onClick={() => controls.reset()}>
            Reset
          </button>
        </div>
      </div>
    </details>
  )
}
