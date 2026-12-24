import type { OracleState, VaultState } from '../data/types'
import { useProtocol } from '../data/ProtocolProvider'
import { fmt, fmtBps } from '../lib/format'
import { describeCushion, priceCushionBps } from '../lib/loan'
import { liquidationPrice } from '../lib/risk'

/** How far WIRED can fall before the loan is liquidated, in words and as a scale. */
export function Cushion({ debt, collateral, vault, oracle }: { debt: bigint; collateral: bigint; vault: VaultState; oracle: OracleState }) {
  const { symbol } = useProtocol().market
  const bps = priceCushionBps(debt, collateral, vault, oracle)
  const { level, title } = describeCushion(bps)
  const price = liquidationPrice({ debt, collateral }, vault)
  const left = 100 - Number(bps) / 100
  return (
    <div className={`cushion is-${level}`} aria-live="polite" aria-atomic="true">
      <p className="cushion-title">
        <strong>{title}.</strong> {symbol} can fall {fmtBps(bps, 0)} before your {symbol} is sold.
      </p>
      <div className="cushion-scale" aria-hidden>
        <div style={{ width: `${left}%` }} />
        <i style={{ left: `${left}%` }} />
      </div>
      <div className="cushion-ends">
        <span>
          Sold at {price === undefined ? '—' : `${fmt(price, 2)} ETH`}
        </span>
        <span>Price now {fmt(oracle.liquidationPrice, 2)} ETH</span>
      </div>
    </div>
  )
}
