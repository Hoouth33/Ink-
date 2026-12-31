import { useConnectModal } from '@rainbow-me/rainbowkit'
import { m } from 'framer-motion'
import { useAccount, useReadContracts } from 'wagmi'
import { pawnStakingAbi } from '../abi/pawnStaking'
import { ink } from '../config/chain'
import { PAWN_STAKING, USE_MOCK } from '../config/markets'
import { useMarkets } from '../data/ProtocolProvider'
import { useNftPoolReads } from '../data/nftTotals'
import type { Protocol } from '../data/types'
import { fmt, fmtBps, fmtEth, fmtWadPct } from '../lib/format'
import { marketMetrics, marketStatus, pawnTier, positionHealth, positionTotals, type HealthLevel } from '../lib/metrics'
import { fadeUp, revealViewport, stagger } from '../lib/motion'
import { TokenImage } from './TokenImage'
import { Alert, Row } from './Stat'
import { SwitchNetworkButton } from './SwitchNetworkButton'
import { useWalletBusy } from '../lib/walletOperation'

const HEALTH_WORDS: Record<HealthLevel, string> = {
  none: 'No loan',
  ok: 'Comfortable',
  warn: 'Some room',
  err: 'Little room',
  liquidatable: 'Can be liquidated now',
}

export function Dashboard() {
  const markets = useMarkets()
  const { address, chainId, isConnected } = useAccount()
  const { openConnectModal } = useConnectModal()
  const walletBusy = useWalletBusy()
  const wrongChain = isConnected && chainId !== ink.id
  const showPositions = USE_MOCK || isConnected
  const nftPools = useNftPoolReads()
  const totals = positionTotals(markets, nftPools)
  const hasTotals = showPositions && totals.marketsRead > 0
  const partial = hasTotals && totals.marketsRead < markets.length + nftPools.length
  const anyLoading = markets.some((m) => m.account === 'loading' || (m.loading && !m.snapshot))
  const anyError = markets.some((m) => m.account === 'error' || (!!m.error && !m.snapshot))
  const anyStale = markets.some((m) => m.stale)

  return (
    <section className="dashboard" aria-labelledby="dashboard-title">
      <div className="wide">
        <m.header
          className="dashboard-head"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
        >
          <div>
            <h1 id="dashboard-title">Dashboard</h1>
            <p>Manage your ETH positions and PAWN stake on Ink.</p>
          </div>
          {!USE_MOCK && (
            <p className="dashboard-account">
              <span>Ink mainnet</span>
              {address && <span title={address} aria-label={`Wallet ${address}`}>{address.slice(0, 6)}…{address.slice(-4)}</span>}
            </p>
          )}
        </m.header>

        {USE_MOCK && <Alert kind="info" title="Demo mode">Positions and transactions are simulated in your browser.</Alert>}
        {wrongChain && (
          <Alert kind="warn" title="Wrong network">
            Switch to Ink to manage positions with this wallet.
            <SwitchNetworkButton className="btn btn-quiet" />
          </Alert>
        )}
        {anyError && (
          <Alert kind="err" title={showPositions ? 'Could not read every market position' : 'Market data unavailable'}>
            Retrying every few seconds.
          </Alert>
        )}
        {anyStale && (
          <Alert kind="warn" title="Connection problem">The last refresh failed. Some figures may be out of date.</Alert>
        )}

        <m.section
          className="position-card portfolio"
          aria-labelledby="portfolio-title"
          variants={fadeUp}
          initial="hidden"
          whileInView="show"
          viewport={revealViewport}
        >
          <header>
            <h2 id="portfolio-title">Portfolio overview</h2>
            {hasTotals && totals.health !== 'none' && (
              <m.span
                key={totals.health}
                className={`health health-${totals.health}`}
                initial={{ opacity: 0, scale: 0.92 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ duration: 0.2 }}
              >
                {HEALTH_WORDS[totals.health]}
              </m.span>
            )}
          </header>

          <div className="portfolio-main">
            <dl className="portfolio-net">
              <dt>{partial ? 'Net position · partial' : 'Net position'}</dt>
              <dd>{hasTotals ? <>{fmt(totals.net, 3)}<span className="unit"> ETH</span></> : '—'}</dd>
            </dl>
            {!showPositions ? (
              <div className="portfolio-connect">
                <p>Connect to see your positions.</p>
                <button type="button" className="btn" disabled={walletBusy} onClick={openConnectModal}>Connect wallet</button>
              </div>
            ) : (
              <p className="portfolio-caption" role="status">
                {!hasTotals
                  ? anyLoading ? 'Loading your positions…' : 'Waiting for position data.'
                  : partial ? `Data from ${totals.marketsRead} of ${markets.length + nftPools.length} markets.` : 'Supplied + collateral value − borrowed'}
              </p>
            )}
          </div>
          <dl className="portfolio-balances">
            {([
              ['Supplied', totals.supplied],
              ['Borrowed', totals.borrowed],
              ['Collateral value', totals.collateralValue],
            ] as const).map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{hasTotals ? fmtEth(value, 3) : '—'}</dd>
              </div>
            ))}
          </dl>
        </m.section>

        <section className="dashboard-markets" aria-labelledby="positions-title">
          <header>
            <h2 id="positions-title">{showPositions ? 'Market positions' : 'Markets'}</h2>
            <a href="#markets">View market details</a>
          </header>
          <m.div
            className="position-grid"
            variants={stagger}
            initial="hidden"
            whileInView="show"
            viewport={revealViewport}
          >
            {markets.map((market) => (
              <DashboardMarket key={market.market.id} market={market} showPosition={showPositions} />
            ))}
          </m.div>
        </section>

        <PawnPosition />
      </div>
    </section>
  )
}

function DashboardMarket({ market, showPosition }: { market: Protocol; showPosition: boolean }) {
  const { market: { id, symbol }, snapshot, account, error } = market
  const user = showPosition ? snapshot?.user : undefined
  const metrics = snapshot && marketMetrics(snapshot)
  const health = user && user.debt > 0n && snapshot ? positionHealth(snapshot) : undefined
  const threshold = snapshot?.vault.liquidationLtvBps
  const hasPosition = user && (user.supplied > 0n || user.debt > 0n || user.collateral > 0n)
  const status = snapshot ? marketStatus(snapshot) : undefined

  return (
    <m.article className="position-card market-position" aria-labelledby={`position-${id}`} variants={fadeUp}>
      <header>
        <div className="position-identity">
          <TokenImage market={id} />
          <h3 id={`position-${id}`}>{symbol}</h3>
        </div>
        {!health && status?.label && <span className="health">{status.label}</span>}
        {health && (
          <m.span
            key={health.level}
            className={`health health-${health.level}`}
            initial={{ opacity: 0, scale: 0.92 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.2 }}
          >
            {HEALTH_WORDS[health.level]}
          </m.span>
        )}
      </header>

      {status?.closed && !hasPosition && (
        <p className="muted" role="status">
          Deployed on Ink and paused on-chain: lending, collateral and borrowing open gradually through the Safe.
        </p>
      )}
      {user?.isLiquidatable && (
        <Alert kind="err" title={`Act now: your ${symbol} can be sold`}>
          Repay ETH or add {symbol} now, or anyone can sell all of it to pay the loan.
        </Alert>
      )}

      {showPosition && !user && (
        <p className="muted" role="status">
          {account === 'error' || error ? 'Could not read your position. Retrying…' : 'Loading your position…'}
        </p>
      )}

      <dl className="portfolio-balances market-balances">
        {hasPosition ? (
          <>
            <div><dt>Supplied</dt><dd>{fmtEth(user.supplied, 3)}</dd></div>
            <div><dt>Borrowed</dt><dd>{fmtEth(user.debt, 3)}</dd></div>
            <div><dt>Collateral</dt><dd>{fmt(user.collateral, 3)} {symbol}</dd></div>
          </>
        ) : (
          <>
            <div><dt>Supply APR</dt><dd>{fmtWadPct(metrics?.supplyApr)}</dd></div>
            <div><dt>Borrow APR</dt><dd>{fmtWadPct(metrics?.borrowApr)}</dd></div>
            <div><dt>Collateral price</dt><dd>{snapshot ? fmtEth(snapshot.oracle.price, 3) : '—'}</dd></div>
          </>
        )}
      </dl>

      {hasPosition && <Row label="Collateral value" value={fmtEth(user.collateralValue, 3)} />}
      {health && threshold !== undefined ? (
        <div className={`position-risk is-${health.level === 'liquidatable' ? 'err' : health.level}`}>
          <div className="risk-meter-label">
            <span>Loan-to-value <strong>{fmtBps(health.ltvBps, 1)}</strong></span>
            <span>Liquidation at <strong>{fmtBps(threshold, 0)}</strong></span>
          </div>
          {threshold > 0n && (
            <meter aria-hidden="true" min={0} max={Number(threshold)} value={Number(health.ltvBps)} />
          )}
          <Row label="Price can fall" value={`${fmtBps(health.cushionBps, 0)} before liquidation`} />
          {health.liquidationPrice !== undefined && (
            <Row label="Liquidation price" value={`${fmtEth(health.liquidationPrice, 3)} per ${symbol}`} />
          )}
          <Row label="Collateral price now" value={fmtEth(snapshot?.oracle.price, 3)} />
        </div>
      ) : user && (
        <p className="position-note">{hasPosition ? 'No open loan' : 'No position in this market'}</p>
      )}

      <div className="go position-actions">
        <a className={health ? 'btn' : 'btn btn-quiet'} href={`#borrow/${id}`}>
          {health
            ? 'Manage loan'
            : (user?.collateral ?? 0n) > 0n
              ? 'Manage collateral'
              : status?.closed
                ? 'See this market'
                : 'Borrow ETH'}
        </a>
        <a className="btn btn-quiet" href={`#lend/${id}`}>
          {user && user.supplied > 0n ? 'Manage supplied ETH' : status?.closed ? 'Lending not open yet' : 'Lend ETH'}
        </a>
      </div>
    </m.article>
  )
}

function PawnPosition() {
  const { address, isConnected } = useAccount()
  const vault = PAWN_STAKING
  const reads = useReadContracts({
    allowFailure: true,
    contracts: vault && address ? [
      { address: vault, abi: pawnStakingAbi, chainId: ink.id, functionName: 'positionOf', args: [address] },
      { address: vault, abi: pawnStakingAbi, chainId: ink.id, functionName: 'discountBps', args: [address] },
    ] as const : [],
    query: { enabled: !!vault && !!address && isConnected, refetchInterval: 15_000 },
  })

  const [positionRead, discountRead] = isConnected ? reads.data ?? [] : []
  const position = positionRead?.status === 'success' ? positionRead.result : undefined
  const discount = discountRead?.status === 'success' ? fmtBps(discountRead.result, 0) : undefined
  const tier = position ? pawnTier(position.mature) : undefined
  const nextTier = !tier
    ? '—'
    : tier.nextThreshold === undefined
      ? 'Highest tier reached'
      : `${fmtBps(tier.nextDiscountBps, 0)} off at ${fmt(tier.nextThreshold, 0)} PAWN (${fmt(tier.toNext, 0)} more mature PAWN)`
  const status = !isConnected
    ? 'Connect your wallet to see your staking balances.'
    : reads.isError || (reads.data && (!position || discount === undefined))
      ? 'Some staking figures are unavailable. Retrying every few seconds.'
      : reads.isPending ? 'Loading your stake…' : undefined

  return (
    <m.section
      className="position-card pawn-position"
      aria-labelledby="dashboard-staking"
      variants={fadeUp}
      initial="hidden"
      whileInView="show"
      viewport={revealViewport}
    >
      <header>
        <div className="position-identity">
          <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" width="42" height="42" />
          <h2 id="dashboard-staking">PAWN staking</h2>
        </div>
        {discount !== undefined && <span className="health health-ok">{discount} off loan interest</span>}
      </header>
      {vault ? (
        <>
          {status && <p className="muted" role="status">{status}</p>}
          <div className="staking-balances">
            <Row label="PAWN staked" value={position ? `${fmt(position.staked, 0)} PAWN` : '—'} />
            <Row
              label="Counting toward your tier"
              value={position
                ? `${fmt(position.mature, 0)} PAWN${position.maturing > 0n ? ` (${fmt(position.maturing, 0)} still activating)` : ''}`
                : '—'}
            />
            <Row label="Interest discount" value={discount ?? '—'} />
            <Row label="Next tier" value={nextTier} />
            <Row label="ETH rewards to claim" value={position ? fmtEth(position.pendingRewards) : '—'} />
            <Row label="ETH rebate to claim" value={position ? fmtEth(position.claimableRebate) : '—'} />
          </div>
        </>
      ) : (
        <p className="muted">Staking is unavailable in this build.</p>
      )}
      <div className="go position-actions">
        <a href="#stake">{vault ? 'Manage stake' : 'View staking tiers'}</a>
      </div>
    </m.section>
  )
}
