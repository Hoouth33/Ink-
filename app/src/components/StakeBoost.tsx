import { useAccount, useReadContracts } from 'wagmi'
import { pawnStakingAbi } from '../abi/pawnStaking'
import { ink } from '../config/chain'
import { PAWN_STAKING, USE_MOCK } from '../config/markets'
import { useMarkets } from '../data/ProtocolProvider'
import { fmt, fmtBps, fmtEth, fmtWadPct } from '../lib/format'
import { marketMetrics, pawnTier } from '../lib/metrics'
import { aprRange, feeRunRate, stakeShare, tierSavings } from '../lib/stakeBoost'

type Position = {
  staked: bigint
  mature: bigint
  maturing: bigint
  cooling: bigint
  cooldownEnds: bigint
  pendingRewards: bigint
  claimableRebate: bigint
}

/**
 * The staking boost priced in real numbers: total staked and the wallet
 * position read from the staking vault, borrow APRs, debt and reserve
 * factors read from the fungible pools. Yearly figures are estimates at
 * today's rates and say so; a read that is missing shows a dash, never a
 * made-up number. `compact` is the Token-section summary, the full version
 * lives on the Stake section.
 */
export function StakeBoost({ compact = false }: { compact?: boolean }) {
  const markets = useMarkets()
  const { address, isConnected } = useAccount()
  const vault = PAWN_STAKING
  const who = address ?? '0x0000000000000000000000000000000000000000'
  const reads = useReadContracts({
    allowFailure: true,
    contracts: vault
      ? [
          { address: vault, abi: pawnStakingAbi, chainId: ink.id, functionName: 'totalStaked' },
          { address: vault, abi: pawnStakingAbi, chainId: ink.id, functionName: 'positionOf', args: [who] },
          { address: vault, abi: pawnStakingAbi, chainId: ink.id, functionName: 'discountBps', args: [who] },
        ]
      : [],
    query: { enabled: !!vault, refetchInterval: 15_000 },
  })
  const result = <T,>(i: number): T | undefined => {
    const r = reads.data?.[i] as { status: string; result?: T } | undefined
    return r?.status === 'success' ? r.result : undefined
  }
  const totalStaked = result<bigint>(0)
  const position = isConnected ? result<Position>(1) : undefined
  const activeDiscount = isConnected ? result<bigint>(2) : undefined

  const loaded = markets.filter((m) => m.snapshot)
  const range = aprRange(loaded.map((m) => marketMetrics(m.snapshot!).borrowApr))
  const fees = feeRunRate(
    loaded.map((m) => ({
      borrowed: m.snapshot!.pool.totalDebt,
      borrowApr: marketMetrics(m.snapshot!).borrowApr,
      reserveBps: m.snapshot!.pool.rateModel.reserveBps,
    })),
  )
  const tiers = tierSavings(range)
  const tier = position ? pawnTier(position.mature) : undefined
  const share = position && totalStaked !== undefined ? stakeShare(position.mature, totalStaked) : undefined
  const partial = loaded.length < markets.length

  const aprText = range
    ? range.min === range.max
      ? fmtWadPct(range.min)
      : `${fmtWadPct(range.min)}–${fmtWadPct(range.max)}`
    : '—'
  const savedText = (min?: bigint, max?: bigint) =>
    min === undefined || max === undefined ? '—' : min === max ? fmtEth(min, 6) : `${fmt(min, 6)}–${fmtEth(max, 6)}`

  const stats: [string, string][] = [
    ['Total staked', totalStaked === undefined ? '—' : `${fmt(totalStaked, 0)} PAWN`],
    [`Borrow APR today${partial ? ` (${loaded.length} of ${markets.length} markets)` : ''}`, aprText],
    ['Protocol fees to stakers', '50%'],
    ['Est. staker fees at today’s debt and APRs', fees ? `${fmtEth(fees.stakerSharePerYear, 6)} a year` : '—'],
  ]

  const walletLine = !vault ? null : !isConnected ? (
    <p className="stake-boost-note">Connect your wallet to see your tier, your active discount and what the next tier needs.</p>
  ) : !position ? (
    <p className="stake-boost-note">Reading your staking position…</p>
  ) : (
    <div className="stake-boost-wallet">
      <p>
        <strong>Your tier: {activeDiscount === undefined ? '—' : fmtBps(activeDiscount, 0)} off loan interest</strong>
        {' '}· {fmt(position.mature, 0)} PAWN counting toward it
        {position.maturing > 0n && <> ({fmt(position.maturing, 0)} still activating, 12 hours)</>}
        {share !== undefined && position.mature > 0n && <> · {fmtWadPct(share)} of all staked PAWN</>}
      </p>
      <p>
        {tier?.nextThreshold !== undefined
          ? <>Stake {fmt(tier.toNext, 0)} more PAWN to reach {fmtBps(tier.nextDiscountBps, 0)} off ({fmt(tier.nextThreshold, 0)} PAWN tier).</>
          : 'You are in the top tier.'}
      </p>
    </div>
  )

  if (compact) {
    const top = tiers[tiers.length - 1]
    return (
      <section className="stake-boost stake-boost-compact" aria-labelledby="stake-boost-compact-title">
        <h3 id="stake-boost-compact-title">The boost, in today’s numbers</h3>
        <dl className="stake-boost-stats">
          {stats.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
          <div>
            <dt>Top tier saves on a 0.1 ETH loan, est.</dt>
            <dd>{savedText(top.savedMin, top.savedMax)} a year</dd>
          </div>
        </dl>
        {walletLine}
        <p className="stake-boost-note">
          {USE_MOCK
            ? 'Demo numbers, made up in your browser. '
            : 'Read live from the staking vault and pool contracts on Ink. '}
          Yearly figures are estimates at today’s APRs, which move with utilization. <a href="#stake">See every tier</a>
        </p>
      </section>
    )
  }

  return (
    <section className="stake-boost" aria-labelledby="stake-boost-title">
      <h3 id="stake-boost-title">What the boost is worth today</h3>
      <dl className="stake-boost-stats">
        {stats.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="stake-boost-table" role="table" aria-label="Interest saved per staking tier">
        <div className="stake-boost-head" role="row">
          <span role="columnheader">Mature stake</span>
          <span role="columnheader">Discount</span>
          <span role="columnheader">Saves a year on a 0.1 ETH loan, est.</span>
        </div>
        {tiers.map((t) => {
          const yours = position !== undefined && position.mature >= t.threshold
          return (
            <div key={t.threshold.toString()} className={`stake-boost-row${yours ? ' yours' : ''}`} role="row">
              <span role="cell">
                {fmt(t.threshold, 0)} PAWN{yours && <em className="stake-boost-you">you</em>}
              </span>
              <span role="cell">{fmtBps(t.discountBps, 0)} off</span>
              <span role="cell">{savedText(t.savedMin, t.savedMax)}</span>
            </div>
          )
        })}
      </div>
      {walletLine}
      <p className="stake-boost-note">
        {USE_MOCK
          ? 'Demo numbers, made up in your browser. '
          : 'Total staked and your position are read live from the staking vault; APRs, debt and reserve factors from the fungible pools. '}
        Savings and fee figures are estimates at today’s APRs and debt, which change as markets are used, and the
        staker fee estimate is the 50% policy share before interest rebates are funded from the same revenue. The
        discount is paid as an ETH rebate on fungible-market loans only, after your stake has been active for
        12 hours. Nothing here is a promised rate.
      </p>
    </section>
  )
}
