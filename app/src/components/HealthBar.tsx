import { fmtBps, MAX_UINT } from '../lib/format'

type Props = { ltvBps: bigint; maxLtvBps: bigint; liquidationLtvBps: bigint; isLiquidatable: boolean; projectedBps?: bigint }

/** LTV on a scale up to 1.3× the liquidation LTV, with markers at max LTV and liquidation LTV. */
export function HealthBar({ ltvBps, maxLtvBps, liquidationLtvBps, isLiquidatable, projectedBps }: Props) {
  const scale = Number(liquidationLtvBps) * 1.3 || 1
  const pos = (bps: bigint) => (bps >= MAX_UINT / 2n ? 100 : Math.min(100, (Number(bps) / scale) * 100))
  // The contract decides: it liquidates at the average price, which can be above the price behind this LTV.
  const zone = isLiquidatable ? 'danger' : ltvBps > maxLtvBps ? 'warn' : 'ok'
  const label =
    zone === 'danger' ? 'Your WIRED can be sold now' : zone === 'warn' ? 'Close to the limit' : 'Safe'
  return (
    <div className="health">
      <div className="health-head">
        <span>
          Your loan is <strong className={`z-${zone}`}>{fmtBps(ltvBps)}</strong> of your WIRED's value
          {projectedBps !== undefined && projectedBps !== ltvBps && (
            <span className="muted"> → {fmtBps(projectedBps)} after</span>
          )}
        </span>
        <span className={`z-${zone}`}>{ltvBps === 0n ? 'No loan' : label}</span>
      </div>
      <div className="health-track" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Number(ltvBps) / 100)} aria-valuetext={fmtBps(ltvBps)} aria-label="Loan compared with the value of your WIRED">
        <div className={`health-fill f-${zone}`} style={{ width: `${pos(ltvBps)}%` }} />
        {projectedBps !== undefined && projectedBps !== ltvBps && (
          <div className="health-ghost" style={{ left: `${pos(projectedBps)}%` }} />
        )}
        <div className="health-mark" style={{ left: `${pos(maxLtvBps)}%` }} />
        <div className="health-mark mark-liq" style={{ left: `${pos(liquidationLtvBps)}%` }} />
      </div>
      <div className="health-legend">
        <span style={{ left: `${pos(maxLtvBps)}%` }}>Borrow limit {fmtBps(maxLtvBps, 0)}</span>
        <span style={{ left: `${pos(liquidationLtvBps)}%` }}>Sold at {fmtBps(liquidationLtvBps, 0)}</span>
      </div>
    </div>
  )
}
