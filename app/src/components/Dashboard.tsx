import { useConnectModal } from '@rainbow-me/rainbowkit'
import { m } from 'framer-motion'
import { useAccount, useReadContracts, useWriteContract } from 'wagmi'
import { getPublicClient, simulateContract } from 'wagmi/actions'
import { pawnStakingAbi } from '../abi/pawnStaking'
import { ink } from '../config/chain'
import { PAWN_STAKING, USE_MOCK, type MarketId } from '../config/markets'
import { NFT_COLLECTIONS } from '../config/nftLoans'
import { requireInkWallet, wagmiConfig, waitForInkTransaction } from '../config/wagmi'
import { useMarkets } from '../data/ProtocolProvider'
import { useNftPoolReads } from '../data/nftTotals'
import type { Protocol } from '../data/types'
import { fmt, fmtBps, fmtEth, fmtWadPct } from '../lib/format'
import { marketMetrics, marketStatus, pawnTier, positionHealth, positionTotals, type HealthLevel } from '../lib/metrics'
import { compoundingTotals, projectedEarnings, shareValue, type LendPosition } from '../lib/compounding'
import { fadeUp, revealViewport, stagger } from '../lib/motion'
import { simulateEstimateAndSend } from '../lib/send'
import { useTx } from '../lib/useTx'
import { BusyButton } from './BusyButton'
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

        {showPositions && <Compounding markets={markets} nftPools={nftPools} />}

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

type CompoundingRow = LendPosition & {
  key: string
  market: MarketId
  symbol: string
  kind: string
  href: string
}

/**
 * What supplied ETH is doing: value now (accrued interest included), share
 * value, current supply APR and a projection at that APR, per lend position
 * across the fungible markets and the literal-NFT pools. Interest is added to
 * the share value by the pool itself, so it compounds without claiming.
 */
function Compounding({ markets, nftPools }: { markets: Protocol[]; nftPools: ReturnType<typeof useNftPoolReads> }) {
  const rows: CompoundingRow[] = []
  for (const { market, snapshot } of markets) {
    const user = snapshot?.user
    if (!snapshot || !user || user.supplied === 0n) continue
    rows.push({
      key: `fungible-${market.id}`,
      market: market.id,
      symbol: market.symbol,
      kind: 'Token market',
      href: `#lend/${market.id}`,
      supplied: user.supplied,
      shares: user.shares,
      supplyApr: marketMetrics(snapshot).supplyApr,
    })
  }
  nftPools.forEach((pool, i) => {
    const collection = NFT_COLLECTIONS[i]
    if (!collection || !pool.user || pool.user.supplied === 0n) return
    rows.push({
      key: `nft-${collection.id}`,
      market: collection.id,
      symbol: collection.symbol,
      kind: 'NFT pool',
      href: `#nft-loans/${collection.id}`,
      supplied: pool.user.supplied,
      shares: pool.user.shares,
      supplyApr: pool.user.supplyApr,
    })
  })
  const totals = compoundingTotals(rows)

  return (
    <m.section
      className="position-card compounding"
      aria-labelledby="compounding-title"
      variants={fadeUp}
      initial="hidden"
      whileInView="show"
      viewport={revealViewport}
    >
      <header>
        <h2 id="compounding-title">Compounding</h2>
        {totals.blendedApr !== undefined && (
          <span className="health health-ok">{fmtWadPct(totals.blendedApr)} blended supply APR</span>
        )}
      </header>
      {rows.length === 0 ? (
        <p className="muted">
          No ETH supplied yet. Lend ETH to a market and the interest borrowers pay is added to your
          share value automatically, so it compounds without claiming.
        </p>
      ) : (
        <>
          <dl className="portfolio-balances compounding-totals">
            <div><dt>Supplied now</dt><dd>{fmtEth(totals.supplied, 3)}</dd></div>
            <div>
              <dt>Projected per month</dt>
              <dd>{totals.projected ? fmtEth(totals.projected.perMonth) : '—'}</dd>
            </div>
            <div>
              <dt>Projected per year</dt>
              <dd>{totals.projected ? fmtEth(totals.projected.perYear) : '—'}</dd>
            </div>
          </dl>
          <div className="compounding-rows">
            {rows.map((row) => {
              const projected = projectedEarnings(row.supplied, row.supplyApr)
              const perShare = shareValue(row.supplied, row.shares)
              return (
                <article key={row.key} className="compounding-row">
                  <div className="position-identity">
                    <TokenImage market={row.market} />
                    <div>
                      <h3>{row.symbol}</h3>
                      <p className="muted">{row.kind}</p>
                    </div>
                  </div>
                  <dl className="compounding-figures">
                    <div><dt>Supplied now</dt><dd>{fmtEth(row.supplied, 3)}</dd></div>
                    <div><dt>Supply APR</dt><dd>{fmtWadPct(row.supplyApr)}</dd></div>
                    <div>
                      <dt>Projected / year</dt>
                      <dd>{projected ? fmtEth(projected.perYear) : '—'}</dd>
                    </div>
                    {perShare !== undefined && (
                      <div><dt>Value per share</dt><dd>{fmtEth(perShare, 6)}</dd></div>
                    )}
                  </dl>
                  <a className="btn btn-quiet" href={row.href}>Add ETH</a>
                </article>
              )
            })}
          </div>
          <p className="position-note">
            Supplied now includes interest accrued so far, and that interest is added to your share
            value automatically, so it compounds without claiming. Projections use today&apos;s supply
            APR, which changes with utilization. They are estimates, not promises.
          </p>
        </>
      )}
    </m.section>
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
  const { address, chainId, isConnected } = useAccount()
  const wrongChain = isConnected && chainId !== ink.id
  const { writeContractAsync } = useWriteContract()
  const vault = PAWN_STAKING
  const reads = useReadContracts({
    allowFailure: true,
    contracts: vault && address ? [
      { address: vault, abi: pawnStakingAbi, chainId: ink.id, functionName: 'positionOf', args: [address] },
      { address: vault, abi: pawnStakingAbi, chainId: ink.id, functionName: 'discountBps', args: [address] },
    ] as const : [],
    query: { enabled: !!vault && !!address && isConnected, refetchInterval: 15_000 },
  })

  const tx = useTx({ mode: 'chain', wait: waitForInkTransaction, refresh: reads.refetch })

  // Same send path as the stake page: simulate and estimate gas through the
  // site RPC, so the wallet only signs and broadcasts.
  const claim = (label: string, functionName: 'claimRewards' | 'claimRebate') => {
    if (!vault || !address || wrongChain) return
    void tx.run(label, async () => {
      requireInkWallet(address)
      const call = { address: vault, abi: pawnStakingAbi, functionName, account: address, chainId: ink.id } as const
      return simulateEstimateAndSend({
        simulate: () => simulateContract(wagmiConfig, call),
        estimateGas: () => getPublicClient(wagmiConfig, { chainId: ink.id }).estimateContractGas(call),
        beforeWrite: () => requireInkWallet(address),
        write: (gas) => writeContractAsync({ ...call, gas }),
      })
    })
  }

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
            {position && position.pendingRewards + position.claimableRebate > 0n && (
              <Row label="Total ETH to claim" value={fmtEth(position.pendingRewards + position.claimableRebate)} />
            )}
          </div>
          {position && (position.pendingRewards > 0n || position.claimableRebate > 0n) && (
            <p className="position-note">
              Claim the ETH to your wallet, then lend it to a market above to keep it compounding.
            </p>
          )}
        </>
      ) : (
        <p className="muted">Staking is unavailable in this build.</p>
      )}
      <div className="go position-actions">
        {vault && position && position.pendingRewards > 0n && (
          <BusyButton
            className="btn"
            pending={tx.progress?.label === 'Claim rewards'}
            disabled={tx.busy || wrongChain}
            onClick={() => claim('Claim rewards', 'claimRewards')}
          >
            Claim rewards
          </BusyButton>
        )}
        {vault && position && position.claimableRebate > 0n && (
          <BusyButton
            className="btn"
            pending={tx.progress?.label === 'Claim rebate'}
            disabled={tx.busy || wrongChain}
            onClick={() => claim('Claim rebate', 'claimRebate')}
          >
            Claim rebate
          </BusyButton>
        )}
        <a className="btn btn-quiet" href="#stake">{vault ? 'Manage stake' : 'View staking tiers'}</a>
      </div>
    </m.section>
  )
}
