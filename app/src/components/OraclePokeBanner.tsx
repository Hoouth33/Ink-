import { useEffect, useState } from 'react'
import { useAccount } from 'wagmi'
import { useMarkets } from '../data/ProtocolProvider'
import type { Protocol } from '../data/types'
import { fmtAge } from '../lib/format'
import { staleOracles } from '../lib/oraclePoke'
import { useTx } from '../lib/useTx'
import { BusyButton } from './BusyButton'
import { Alert } from './Stat'

/** One stale market, with its own update button. Signing only ever follows this click. */
function PokeRow({ protocol, onDismiss }: { protocol: Protocol; onDismiss: () => void }) {
  const { market, snapshot, actions, wrongChain } = protocol
  const { isConnected } = useAccount()
  const tx = useTx(protocol)
  if (!snapshot) return null
  return (
    <div className="oracle-poke-row">
      <span>
        <strong>{market.symbol}</strong> price last updated {fmtAge(snapshot.oracle.lastObservation)}.
      </span>
      {isConnected ? (
        <BusyButton
          className="btn btn-quiet"
          pending={!!tx.progress}
          pendingLabel="Updating price…"
          disabled={tx.busy || wrongChain}
          onClick={() => void tx.run(`Update the ${market.symbol} price`, actions.poke)}
        >
          {wrongChain ? 'Switch to Ink to update' : `Update the ${market.symbol} price`}
        </BusyButton>
      ) : (
        <span className="muted">Connect a wallet to update it.</span>
      )}
      <button type="button" className="close" onClick={onDismiss} aria-label={`Dismiss the ${market.symbol} price notice`}>
        ×
      </button>
    </div>
  )
}

/**
 * A discreet notice, on every page, when a market price has missed a whole poke
 * interval. The keeper normally records a fresh price every minute; when it falls
 * behind, any visitor can do it instead, so loans do not stay paused for want of a
 * poke. The notice never blocks the page and never asks for a signature on its own:
 * updating is one click, explained before the wallet opens, and each market is
 * signed separately. Dismissing hides that stale episode only.
 */
export function OraclePokeBanner() {
  const markets = useMarkets()
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000))
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set())

  // Market data already refetches every few seconds; this tick only ages the notice.
  useEffect(() => {
    const timer = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 15_000)
    return () => clearInterval(timer)
  }, [])

  const stale = staleOracles(
    markets.filter((p) => p.mode === 'chain'),
    (p) => p.snapshot?.oracle.lastObservation,
    nowSec,
  ).filter(({ item }) => !dismissed.has(`${item.market.id}:${item.snapshot!.oracle.lastObservation}`))

  if (stale.length === 0) return null
  return (
    <Alert kind="warn" title={stale.length === 1 ? 'A market price needs updating' : 'Market prices need updating'}>
      <p>
        Prices are normally recorded every minute. When one falls behind, loans in that market pause until enough new
        prices build up. Anyone can record a fresh price: it sends one transaction from your wallet and costs the
        network fee. Nothing is signed until you click.
      </p>
      {stale.map(({ item }) => (
        <PokeRow
          key={item.market.id}
          protocol={item}
          onDismiss={() =>
            setDismissed((prev) => new Set(prev).add(`${item.market.id}:${item.snapshot!.oracle.lastObservation}`))
          }
        />
      ))}
    </Alert>
  )
}
