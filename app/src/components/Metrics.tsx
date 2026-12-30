import { m as motion } from 'framer-motion'
import { USE_MOCK } from '../config/markets'
import { useMarkets } from '../data/ProtocolProvider'
import { useNftPoolReads } from '../data/nftTotals'
import { fmt, fmtBps, fmtEth, fmtWadPct, minBig } from '../lib/format'
import { aggregateMetrics, marketMetrics, marketStatus, type AggregateMetrics } from '../lib/metrics'
import { EASE_OUT, fadeUp, revealViewport, stagger } from '../lib/motion'
import { Sprite } from './Sprite'
import { Row } from './Stat'

/** Honest label for where the numbers came from. Never shown as live when they are not. */
export function metricsNote(a: AggregateMetrics): string {
  if (USE_MOCK) return 'Demo numbers, made up in your browser. No real money moves.'
  switch (a.status) {
    case 'ready':
      return a.stale
        ? 'Read from the pool contracts on Ink. The last refresh failed, so these may be out of date.'
        : 'Read live from the pool contracts on Ink.'
    case 'partial':
      return `Only ${a.marketsLoaded} of ${a.marketsTotal} markets could be read, so these totals are partial. Retrying every few seconds.`
    case 'loading':
      return 'Reading the pool contracts on Ink…'
    case 'error':
      return 'Could not reach the Inkpawn contracts on Ink. No numbers are shown rather than wrong ones. Retrying every few seconds.'
    case 'empty':
      return 'No market is configured in this build, so there are no live numbers to show.'
  }
}

const shown = (a: AggregateMetrics, v: bigint) =>
  a.status === 'ready' || a.status === 'partial' ? fmtEth(v, 3) : '—'

/** Aggregate protocol numbers under the hero headline. */
export function HeroMetrics() {
  const markets = useMarkets()
  const nftPools = useNftPoolReads()
  const a = aggregateMetrics(markets, nftPools)
  const stats: [string, bigint][] = [
    ['Total value locked', a.tvl],
    ['Total supplied', a.supplied],
    ['Total borrowed', a.borrowed],
  ]
  const hasTotals = a.status === 'ready' || a.status === 'partial'
  return (
    <div className="hero-metrics">
      <dl>
        {stats.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd aria-live="polite">{hasTotals ? <>{fmt(value, 3)}<span className="unit"> ETH</span></> : '—'}</dd>
          </div>
        ))}
      </dl>
      <p className="metrics-note" id="hero-metrics-note">{metricsNote(a)}</p>
    </div>
  )
}

/** One card per live market: rates, utilization, caps and the collateral price. */
export function MarketCards() {
  const markets = useMarkets()
  return (
    <section className="markets" id="markets" aria-label="Markets">
      <div className="wide">
        <motion.div
          className="section-head"
          variants={fadeUp}
          initial="hidden"
          whileInView="show"
          viewport={revealViewport}
        >
          <h2>Markets</h2>
          <p>
            Each market is its own pool: a loss in one never reaches the people who lend to the others. These are the
            only markets Inkpawn supports.
          </p>
        </motion.div>
        <motion.div
          className="market-grid"
          variants={stagger}
          initial="hidden"
          whileInView="show"
          viewport={revealViewport}
        >
          {markets.map(({ market: m, snapshot: x, loading, error, stale }) => {
            const mm = x ? marketMetrics(x) : undefined
            const most =
              x && minBig((x.oracle.price * x.vault.maxLtvBps) / 10_000n, x.vault.walletDebtCap, x.vault.globalDebtCap)
            const dash = loading && !x ? 'Loading…' : '—'
            const status = x ? marketStatus(x) : undefined
            return (
              <motion.article key={m.id} className="market-card" aria-label={`${m.symbol} market`} variants={fadeUp} whileHover="hover">
                <header>
                  <motion.div className="sprites" aria-hidden variants={{ hover: { y: -4 } }}>
                    {[0, 1, 2, 3].map((n) => (
                      <Sprite key={n} market={m.id} n={n} look={n === 3 ? 4 : n} />
                    ))}
                  </motion.div>
                  <div>
                    <h3>{m.symbol}</h3>
                    <p className="market-sub">
                      {status?.closed
                        ? `Deployed on Ink, not open yet: lending, collateral and borrowing are paused`
                        : `Borrow ETH against ${m.symbol}, or lend ETH to this pool`}
                    </p>
                  </div>
                </header>
                {error && !x && (
                  <p className="notice" role="alert">
                    Could not read this market's contracts. Retrying every few seconds.
                  </p>
                )}
                {stale && x && <p className="notice">The last refresh failed, so these numbers may be out of date.</p>}
                {status?.closed && (
                  <p className="notice" role="status">
                    <strong>{m.symbol} is not open yet.</strong> Its contracts are deployed and owned by the Safe, with a
                    deposit cap of 0 and borrowing and collateral paused on-chain. It opens gradually, only as the Safe
                    raises the caps and unpauses it; the numbers below are read live and will change when it does.
                  </p>
                )}
                {status && !status.closed && status.label && (
                  <p className="notice" role="status">{status.label} in this market right now, read from the contracts.</p>
                )}
                <div className="market-rates">
                  <div>
                    <span>Supply rate</span>
                    <strong>{mm ? `${fmtWadPct(mm.supplyApr)} a year` : dash}</strong>
                  </div>
                  <div>
                    <span>Borrow rate</span>
                    <strong>{mm ? `${fmtWadPct(mm.borrowApr)} a year` : dash}</strong>
                  </div>
                  <div>
                    <span>Utilization</span>
                    <strong>{mm ? fmtWadPct(mm.utilization, 1) : dash}</strong>
                  </div>
                </div>
                {mm && (
                  <div
                    className="util-bar"
                    role="img"
                    aria-label={`Utilization ${fmtWadPct(mm.utilization, 1)}: ${fmtEth(mm.borrowed, 3)} borrowed of ${fmtEth(mm.supplied, 3)} supplied`}
                  >
                    <motion.div
                      initial={{ scaleX: 0 }}
                      whileInView={{ scaleX: 1 }}
                      viewport={{ once: true, amount: 0.6 }}
                      transition={{ duration: 0.7, ease: EASE_OUT, delay: 0.15 }}
                      style={{ width: `${Math.min(100, Number(mm.utilization) / 1e16)}%`, originX: 0 }}
                    />
                  </div>
                )}
                <div>
                  <Row label="Collateral price" value={x ? `${fmt(x.oracle.price, 3)} ETH` : dash} />
                  <Row
                    label={`For 1 ${m.symbol} you can get`}
                    value={status?.borrowClosed ? 'Not open yet' : most !== undefined ? `up to ${fmtEth(most, 3)}` : dash}
                  />
                  <Row label="Total supplied" value={mm ? fmtEth(mm.supplied, 3) : dash} />
                  <Row label="Total borrowed" value={mm ? fmtEth(mm.borrowed, 3) : dash} />
                  <Row label="Free to borrow" value={mm ? fmtEth(mm.availableToBorrow, 3) : dash} />
                  <Row
                    label="Deposit cap"
                    value={x && mm ? `${fmtEth(mm.supplied, 2)} of ${fmtEth(x.pool.depositCap, 2)}` : dash}
                  />
                  <Row
                    label="Borrow cap (all loans)"
                    value={x ? `${fmtEth(x.pool.totalDebt, 2)} of ${fmtEth(x.vault.globalDebtCap, 2)}` : dash}
                  />
                  <Row label="Borrow up to" value={x ? `${fmtBps(x.vault.maxLtvBps, 0)} of the value` : dash} />
                  <Row
                    label="Collateral in the vault"
                    value={mm ? `${fmt(mm.collateralTokens, 3)} ${m.symbol} (${fmtEth(mm.collateralValue, 3)})` : dash}
                  />
                </div>
                {status?.closed ? (
                  <p className="go">
                    <a className="btn btn-quiet" href={`#borrow/${m.id}`}>
                      See the {m.symbol} market
                    </a>
                    <a className="btn btn-quiet" href="#docs/contracts">
                      Contract addresses
                    </a>
                  </p>
                ) : (
                  <p className="go">
                    <a className="btn" href={`#borrow/${m.id}`}>
                      Borrow with {m.symbol}
                    </a>
                    <a className="btn btn-quiet" href={`#lend/${m.id}`}>
                      Lend to this pool
                    </a>
                  </p>
                )}
              </motion.article>
            )
          })}
        </motion.div>
      </div>
    </section>
  )
}

/** Aggregate and per-market numbers, all from the same contract reads as the cards. */
export function MetricsSection() {
  const markets = useMarkets()
  const nftPools = useNftPoolReads()
  const a = aggregateMetrics(markets, nftPools)
  const dash = a.status === 'loading' ? 'Loading…' : '—'
  const hasTotals = a.status === 'ready' || a.status === 'partial'
  const suppliedShare = a.tvl > 0n ? Number((a.supplied * 10_000n) / a.tvl) / 100 : 0
  return (
    <section className="metrics" id="metrics" aria-labelledby="metrics-title">
      <div className="wide">
        <motion.header
          className="feature-head"
          variants={fadeUp}
          initial="hidden"
          whileInView="show"
          viewport={revealViewport}
        >
          <h2 id="metrics-title">Protocol metrics</h2>
          <p role="status">{metricsNote(a)}</p>
        </motion.header>
        <motion.div
          className="metrics-overview"
          variants={fadeUp}
          initial="hidden"
          whileInView="show"
          viewport={revealViewport}
        >
          <div className="metrics-tvl">
            <dl>
              <dt>Total value locked</dt>
              <dd>{hasTotals ? <>{fmt(a.tvl, 3)}<span className="unit"> ETH</span></> : '—'}</dd>
            </dl>
            <div className="tvl-bar" aria-hidden="true">
              {a.tvl > 0n && (
                <>
                  <motion.span
                    initial={{ scaleX: 0 }}
                    whileInView={{ scaleX: 1 }}
                    viewport={{ once: true, amount: 0.5 }}
                    transition={{ duration: 0.8, ease: EASE_OUT, delay: 0.2 }}
                    style={{ width: `${suppliedShare}%`, originX: 0 }}
                  />
                  <motion.span
                    initial={{ scaleX: 0 }}
                    whileInView={{ scaleX: 1 }}
                    viewport={{ once: true, amount: 0.5 }}
                    transition={{ duration: 0.8, ease: EASE_OUT, delay: 0.3 }}
                    style={{ width: `${100 - suppliedShare}%`, originX: 0 }}
                  />
                </>
              )}
            </div>
            <dl className="tvl-breakdown">
              <div>
                <dt>Total supplied</dt>
                <dd>{shown(a, a.supplied)}</dd>
              </div>
              <div>
                <dt>Collateral value</dt>
                <dd>{shown(a, a.collateralValue)}</dd>
              </div>
            </dl>
          </div>
          <dl className="metrics-balances">
            <div><dt>Total borrowed</dt><dd>{shown(a, a.borrowed)}</dd></div>
            <div><dt>Free in the pools</dt><dd>{shown(a, a.cash)}</dd></div>
            <div><dt>Utilization</dt><dd>{hasTotals ? fmtWadPct(a.utilization, 1) : dash}</dd></div>
          </dl>
        </motion.div>
        <h3 className="metrics-market-title" id="metrics-market-title">By market</h3>
        <div className="scroll" tabIndex={0} role="region" aria-labelledby="metrics-market-title">
          <table className="plain metrics-table">
            <thead>
              <tr>
                <th scope="col">Market</th>
                <th scope="col">Supplied</th>
                <th scope="col">Borrowed</th>
                <th scope="col">Utilization</th>
                <th scope="col">Supply rate</th>
                <th scope="col">Borrow rate</th>
                <th scope="col">Collateral value</th>
                <th scope="col">TVL</th>
              </tr>
            </thead>
            <tbody>
              {markets.map(({ market: m, snapshot: x, loading }) => {
                const mm = x ? marketMetrics(x) : undefined
                const cell = loading && !x ? 'Loading…' : '—'
                return (
                  <tr key={m.id}>
                    <th scope="row"><span className="metrics-market"><Sprite market={m.id} />{m.symbol}</span></th>
                    <td>{mm ? fmtEth(mm.supplied, 3) : cell}</td>
                    <td>{mm ? fmtEth(mm.borrowed, 3) : cell}</td>
                    <td>{mm ? fmtWadPct(mm.utilization, 1) : cell}</td>
                    <td>{mm ? fmtWadPct(mm.supplyApr) : cell}</td>
                    <td>{mm ? fmtWadPct(mm.borrowApr) : cell}</td>
                    <td>{mm ? fmtEth(mm.collateralValue, 3) : cell}</td>
                    <td>{mm ? fmtEth(mm.tvl, 3) : cell}</td>
                  </tr>
                )
              })}
              <tr className="metrics-total">
                <th scope="row">All markets{a.status === 'partial' ? ' (partial)' : ''}</th>
                <td>{shown(a, a.supplied)}</td>
                <td>{shown(a, a.borrowed)}</td>
                <td>{a.status === 'ready' || a.status === 'partial' ? fmtWadPct(a.utilization, 1) : dash}</td>
                <td>—</td>
                <td>—</td>
                <td>{shown(a, a.collateralValue)}</td>
                <td>{shown(a, a.tvl)}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <details className="details metrics-definition">
          <summary>How these figures are calculated</summary>
          <p>
            Total value locked is supplied ETH plus collateral at each oracle lending price, across the fungible-token markets and the NFT-loan pools. Supplied ETH already
            includes the ETH currently borrowed. Utilization is the borrowed share of supplied ETH. Rates are yearly and
            change with utilization. Supplied balances and outstanding debt include accrued interest.
          </p>
        </details>
      </div>
    </section>
  )
}
