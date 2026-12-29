import type { OracleState, VaultState } from '../data/types'
import { useProtocol } from '../data/ProtocolProvider'
import { fmt, fmtBps, minBig } from '../lib/format'
import { describeCushion, priceCushionBps } from '../lib/loan'
import { liquidationPrice } from '../lib/risk'

/** How far the token can fall before the loan is liquidated, in words and as a scale. */
export function Cushion({ debt, collateral, vault, oracle, compact = false }: {
  debt: bigint; collateral: bigint; vault: VaultState; oracle: OracleState; compact?: boolean
}) {
  const { symbol, priceWindow } = useProtocol().market
  const bps = priceCushionBps(debt, collateral, vault, oracle)
  const { level, title } = describeCushion(bps)
  const price = liquidationPrice({ debt, collateral }, vault)
  const left = 100 - Number(bps) / 100
  // Round against the reader: the fall down, the price it is sold at up.
  const CENT = 10n ** 16n
  const soldAt = price === undefined ? undefined : ((price + CENT - 1n) / CENT) * CENT
  const prices = (
    <div className="cushion-ends">
      <span>Sold at {soldAt === undefined ? '—' : `${fmt(soldAt, 2)} ETH`}</span>
      <span>1 {symbol} counts as {fmt(minBig(oracle.price, oracle.liquidationPrice), 2)} ETH</span>
    </div>
  )
  return (
    <div className={`cushion is-${level}${compact ? ' cushion-compact' : ''}`}>
      <p className="cushion-title" aria-live="polite" aria-atomic="true">
        <strong>{title}.</strong>{' '}
        {bps === 0n
          ? `The price is already below the limit. Your ${symbol} can be sold as soon as the ${priceWindow} average gets there.`
          : `${symbol} can fall ${bps < 100n ? 'less than 1%' : fmtBps((bps / 100n) * 100n, 0)} before your ${symbol} is sold.`}
      </p>
      {compact ? (
        <details className="cushion-prices">
          <summary>Liquidation prices</summary>
          {prices}
        </details>
      ) : (
        <>
          <div className="cushion-scale" aria-hidden>
            <div style={{ width: `${left}%` }} />
          </div>
          {prices}
        </>
      )}
    </div>
  )
}
