import { useConnectModal } from '@rainbow-me/rainbowkit'
import { useAccount, useReadContracts, useSwitchChain } from 'wagmi'
import { pawnStakingAbi } from '../abi/pawnStaking'
import { ink } from '../config/chain'
import { PAWN_STAKING, USE_MOCK } from '../config/markets'
import { useMarkets } from '../data/ProtocolProvider'
import { fmt, fmtBps, fmtEth } from '../lib/format'
import { pawnTier, positionHealth, positionTotals, type HealthLevel } from '../lib/metrics'
import { Alert, Row } from './Stat'

const HEALTH_WORDS: Record<HealthLevel, string> = {
  none: 'No loan',
  ok: 'Comfortable',
  warn: 'Some room',
  err: 'Little room',
  liquidatable: 'Can be liquidated now',
}

/**
 * The connected wallet across both markets: supplied, borrowed, collateral and
 * liquidation risk, plus the PAWN stake when staking is configured. Every
 * state that is not a real read (disconnected, loading, RPC failure, empty
 * wallet, staking not live) is shown as itself, never as zeros.
 */
export function Dashboard() {
  const markets = useMarkets()
  const { address, chainId, isConnected } = useAccount()
  const { openConnectModal } = useConnectModal()
  const { switchChain, isPending: switching } = useSwitchChain()
  const wrongChain = isConnected && chainId !== ink.id
  const totals = positionTotals(markets)
  const anyLoading = markets.some((m) => m.account === 'loading' || (m.loading && !m.snapshot))
  const anyError = markets.some((m) => m.account === 'error' || (!!m.error && !m.snapshot))
  const anyStale = markets.some((m) => m.stale)

  return (
    <section className="dashboard" aria-label="Dashboard">
      <div className="wide">
        <div className="section-head">
          <h1>Dashboard</h1>
          <p>
            Your supplied ETH, loans, collateral and liquidation risk across the WIRED and QUOTRON markets, read from
            the contracts.
          </p>
        </div>

        {USE_MOCK && (
          <p className="strip">
            <strong>Demo.</strong> Inkpawn is not live in this build. The position below is made up and no real money
            moves.
          </p>
        )}

        {!USE_MOCK && !isConnected ? (
          <div className="empty-state">
            <h2>No wallet connected</h2>
            <p>Connect a wallet to see what it has supplied, borrowed and left as collateral.</p>
            <button type="button" className="btn" onClick={openConnectModal}>
              Connect wallet
            </button>
            <p className="fine">
              New here? <a href="#markets">See the markets</a> or <a href="#docs/start">start with the docs</a>.
            </p>
          </div>
        ) : (
          <>
            {wrongChain && (
              <Alert kind="warn" title="Wrong network">
                This wallet is not on the Ink network, so its Inkpawn position cannot be read or changed.{' '}
                <button type="button" className="btn btn-quiet" disabled={switching} onClick={() => switchChain({ chainId: ink.id })}>
                  Switch to the Ink network
                </button>
              </Alert>
            )}
            {anyError && (
              <Alert kind="err" title="Could not read your position">
                The contracts could not be reached, so some numbers below may be missing. Retrying every few seconds.
              </Alert>
            )}
            {anyStale && !anyError && (
              <Alert kind="warn" title="Connection problem">
                The last refresh failed, so the numbers below may be out of date.
              </Alert>
            )}
            {address && <p className="dashboard-wallet">Wallet {address}</p>}

            {totals.marketsRead === 0 ? (
              <p className="loading" role="status">
                {anyLoading ? 'Loading your position…' : 'Your position could not be read yet. Retrying every few seconds.'}
              </p>
            ) : (
              <>
                <dl className="metric-grid dashboard-totals">
                  {(
                    [
                      ['You supplied', fmtEth(totals.supplied, 3), 'ETH in the pools, interest included'],
                      ['You borrowed', fmtEth(totals.borrowed, 3), 'ETH owed, interest included'],
                      ['Your collateral', fmtEth(totals.collateralValue, 3), 'Value at the oracle lending prices'],
                      ['Net position', fmtEth(totals.net, 3), 'Supplied plus collateral, minus borrowed'],
                      [
                        'Liquidation risk',
                        HEALTH_WORDS[totals.health],
                        totals.health === 'none' ? 'No open loan in either market' : 'Worst loan across both markets',
                      ],
                    ] as [string, string, string][]
                  ).map(([label, value, sub]) => (
                    <div key={label} className="metric-card">
                      <dt>{label}</dt>
                      <dd>{value}</dd>
                      <p>{sub}</p>
                    </div>
                  ))}
                </dl>

                {!totals.hasPosition && (
                  <div className="empty-state">
                    <h2>Nothing here yet</h2>
                    <p>This wallet has not supplied ETH, borrowed, or left collateral in either market.</p>
                    <p className="go">
                      <a className="btn" href="#lend">
                        Lend ETH
                      </a>
                      <a className="btn btn-quiet" href="#borrow">
                        Borrow ETH
                      </a>
                    </p>
                  </div>
                )}

                <div className="position-grid">
                  {markets.map(({ market: m, snapshot: x, account }) => {
                    const user = x?.user
                    const health = x ? positionHealth(x) : undefined
                    return (
                      <article key={m.id} className="position-card" aria-label={`Your ${m.symbol} position`}>
                        <header>
                          <h2>{m.symbol}</h2>
                          {health && user && user.debt > 0n && (
                            <span className={`health health-${health.level}`}>{HEALTH_WORDS[health.level]}</span>
                          )}
                        </header>
                        {!x || !user ? (
                          <p className="muted" role="status">
                            {account === 'error' || (x && !user && account !== 'loading')
                              ? 'Could not read this market for your wallet. Retrying every few seconds.'
                              : 'Loading your position…'}
                          </p>
                        ) : (
                          <>
                            {user.isLiquidatable && (
                              <Alert kind="err" title={`Act now: your ${m.symbol} can be sold`}>
                                Repay ETH or add {m.symbol} now, or anyone can sell all of it to pay the loan.
                              </Alert>
                            )}
                            <Row label="Supplied" value={fmtEth(user.supplied, 3)} />
                            <Row label="Borrowed" value={fmtEth(user.debt, 3)} />
                            <Row label="Collateral" value={`${fmt(user.collateral, 3)} ${m.symbol}`} />
                            <Row label="Collateral value" value={fmtEth(user.collateralValue, 3)} />
                            {user.debt > 0n && health ? (
                              <>
                                <Row label="Loan-to-value" value={fmtBps(health.ltvBps, 1)} />
                                <Row
                                  label="Liquidation at"
                                  value={`${fmtBps(x.vault.liquidationLtvBps, 0)} of the value`}
                                />
                                <Row
                                  label="Price can fall"
                                  value={`${fmtBps(health.cushionBps, 0)} before liquidation`}
                                />
                                {health.liquidationPrice !== undefined && (
                                  <Row
                                    label="Liquidation price"
                                    value={`${fmt(health.liquidationPrice, 3)} ETH per ${m.symbol}`}
                                  />
                                )}
                                <Row label="Price now" value={`${fmt(x.oracle.price, 3)} ETH`} />
                              </>
                            ) : (
                              <p className="muted">No loan in this market.</p>
                            )}
                            <p className="go">
                              <a href={`#borrow/${m.id}`}>{user.debt > 0n ? 'Manage loan' : `Borrow with ${m.symbol}`}</a>
                              <a href={`#lend/${m.id}`}>{user.supplied > 0n ? 'Manage supplied ETH' : 'Lend ETH'}</a>
                            </p>
                          </>
                        )}
                      </article>
                    )
                  })}
                </div>
              </>
            )}
          </>
        )}

        <PawnPosition />
      </div>
    </section>
  )
}

/** PAWN stake and tier, only read when a staking vault is configured. Otherwise: not live, plainly. */
function PawnPosition() {
  if (!PAWN_STAKING) {
    return (
      <article className="position-card pawn-position" aria-label="Your PAWN stake">
        <header>
          <h2>PAWN staking</h2>
          <span className="health health-none">Not live yet</span>
        </header>
        <p>
          <strong>Staking is not live yet.</strong> The staking vault is not deployed, so there is no stake to show and
          nowhere to stake today. Do not send PAWN to the token address or to any address claiming to be the staking
          vault.
        </p>
        <p className="fine">
          <a href="#stake">See the planned tiers</a> · <a href="#token">What PAWN is for</a>
        </p>
      </article>
    )
  }
  return <LivePawnPosition vault={PAWN_STAKING} />
}

function LivePawnPosition({ vault }: { vault: NonNullable<typeof PAWN_STAKING> }) {
  const { address, isConnected } = useAccount()
  const who = address ?? '0x0000000000000000000000000000000000000000'
  const reads = useReadContracts({
    allowFailure: true,
    contracts: [
      { address: vault, abi: pawnStakingAbi, chainId: ink.id, functionName: 'positionOf', args: [who] },
      { address: vault, abi: pawnStakingAbi, chainId: ink.id, functionName: 'discountBps', args: [who] },
    ],
    query: { enabled: !!address, refetchInterval: 15_000 },
  })
  const result = <T,>(i: number): T | undefined => {
    const r = reads.data?.[i] as { status: string; result?: T } | undefined
    return r?.status === 'success' ? r.result : undefined
  }
  const position = result<{ staked: bigint; mature: bigint; maturing: bigint; pendingRewards: bigint; claimableRebate: bigint }>(0)
  const discount = result<bigint>(1)
  const tier = position ? pawnTier(position.mature) : undefined
  return (
    <article className="position-card pawn-position" aria-label="Your PAWN stake">
      <header>
        <h2>PAWN staking</h2>
        {discount !== undefined && isConnected && (
          <span className="health health-ok">{fmtBps(discount, 0)} off loan interest</span>
        )}
      </header>
      {!isConnected ? (
        <p className="muted">Connect a wallet to see its PAWN stake and discount tier.</p>
      ) : !position ? (
        <p className="muted" role="status">
          {reads.isError ? 'Could not read the staking vault. Retrying every few seconds.' : 'Loading your stake…'}
        </p>
      ) : (
        <>
          <Row label="PAWN staked" value={`${fmt(position.staked, 0)} PAWN`} />
          <Row
            label="Counting toward your tier"
            value={`${fmt(position.mature, 0)} PAWN${position.maturing > 0n ? ` (${fmt(position.maturing, 0)} still activating)` : ''}`}
          />
          <Row label="Interest discount" value={discount === undefined ? '…' : fmtBps(discount, 0)} />
          {tier?.nextThreshold !== undefined && tier.toNext !== undefined && tier.nextDiscountBps !== undefined && (
            <Row
              label="Next tier"
              value={`${fmtBps(tier.nextDiscountBps, 0)} off at ${fmt(tier.nextThreshold, 0)} PAWN (${fmt(tier.toNext, 0)} more mature PAWN)`}
            />
          )}
          <Row label="ETH rewards to claim" value={fmtEth(position.pendingRewards)} />
          <Row label="ETH rebate to claim" value={fmtEth(position.claimableRebate)} />
          <p className="go">
            <a href="#stake">Manage stake</a>
          </p>
        </>
      )}
    </article>
  )
}
