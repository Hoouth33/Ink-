import { useMarkets } from '../data/ProtocolProvider'
import type { MarketId } from '../config/markets'
import { TokenImage } from './TokenImage'
import { aprFromRate, fmt, fmtWadPct } from '../lib/format'
import { marketStatus } from '../lib/metrics'

/** Which token to borrow against, or which pool to lend to. Hidden while there is only one. */
export function TokenPicker({ value, onChange, lending }: { value: MarketId; onChange: (id: MarketId) => void; lending: boolean }) {
  const markets = useMarkets()
  if (markets.length < 2) return null
  const label = lending ? 'Lend to people who leave' : 'Borrow against'
  return (
    <fieldset className="picker">
      <legend>{label}</legend>
      {markets.map(({ market, snapshot }) => (
        <label key={market.id}>
          <input type="radio" name={label} checked={value === market.id} onChange={() => onChange(market.id)} />
          <TokenImage market={market.id} />
          <strong>{market.symbol}</strong>
          <span>
            {!snapshot
              ? '…'
              : marketStatus(snapshot).closed && !(snapshot.user && (snapshot.user.supplied > 0n || snapshot.user.debt > 0n))
                ? 'Not open yet'
                : lending
                ? snapshot.user && snapshot.user.supplied > 0n
                  ? `You have ${fmt(snapshot.user.supplied, 3)} ETH`
                  : `Earn ${fmtWadPct(aprFromRate(snapshot.pool.supplyRatePerSecond))}`
                : snapshot.user && snapshot.user.debt > 0n
                  ? `You owe ${fmt(snapshot.user.debt, 3)} ETH`
                  : `Worth ${fmt(snapshot.oracle.price, 2)} ETH`}
          </span>
        </label>
      ))}
    </fieldset>
  )
}
