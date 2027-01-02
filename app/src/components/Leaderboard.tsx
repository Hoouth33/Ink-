import { m } from 'framer-motion'
import { Trophy } from 'lucide-react'
import { useAccount } from 'wagmi'
import { addressUrl } from '../config/chain'
import { LEADERBOARD_START_BLOCK, useLeaderboard } from '../data/leaderboard'
import { fmt, fmtEth } from '../lib/format'
import { truncateAddress } from '../lib/leaderboard'
import { fadeUp, revealViewport } from '../lib/motion'
import { PawnDrip } from './PawnDrip'
import { Alert } from './Stat'

/**
 * Points leaderboard: every wallet that has supplied, borrowed or staked,
 * ranked by a public formula over current positions read on-chain. Wallets
 * are discovered from pool and staking events; see data/leaderboard.ts for
 * how, and for the limits the note under the table states plainly.
 */
export function Leaderboard() {
  const { status, rows, progress, scannedToBlock, walletsFound, partial, error, refresh } = useLeaderboard()
  const { address, isConnected } = useAccount()
  const yourIndex = address ? rows.findIndex((r) => r.address.toLowerCase() === address.toLowerCase()) : -1
  const totalPoints = rows.reduce((sum, r) => sum + r.points, 0n)

  return (
    <section className="leaderboard" aria-labelledby="leaderboard-title">
      <div className="wide">
        <m.header
          className="dashboard-head"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
        >
          <div>
            <h1 id="leaderboard-title">Leaderboard</h1>
            <p>Points for using Inkpawn: lend ETH, borrow ETH, stake PAWN. Ranked live from the contracts.</p>
          </div>
          {status === 'ready' && (
            <p className="dashboard-account">
              <span>{rows.length} wallets ranked</span>
              <span>{totalPoints.toLocaleString('en-US')} points</span>
            </p>
          )}
        </m.header>

        <m.section
          className="leaderboard-formula"
          aria-labelledby="leaderboard-formula-title"
          variants={fadeUp}
          initial="hidden"
          whileInView="show"
          viewport={revealViewport}
        >
          <h2 id="leaderboard-formula-title">
            <Trophy size={20} aria-hidden="true" /> How points work
          </h2>
          <dl>
            <div>
              <dt>1,000 points</dt>
              <dd>per 1 ETH supplied, across all six pools</dd>
            </div>
            <div>
              <dt>1,000 points</dt>
              <dd>per 1 ETH borrowed, open debt across all six pools</dd>
            </div>
            <div>
              <dt>1 point</dt>
              <dd>per 1,000 PAWN staked</dd>
            </div>
          </dl>
          <p>
            Points are a snapshot of your position right now, so they rise and fall as you lend, borrow, stake and
            withdraw. They are a scoreboard, not a claim on rewards, and the formula can change as the protocol grows.
          </p>
          {isConnected &&
            (yourIndex >= 0 ? (
              <p className="leaderboard-you">
                <strong>
                  You are #{yourIndex + 1} with {rows[yourIndex].points.toLocaleString('en-US')} points.
                </strong>{' '}
                Supply more ETH, open a loan or stake more PAWN to climb.
              </p>
            ) : (
              status === 'ready' && (
                <p className="leaderboard-you">
                  <strong>Your wallet is not ranked yet.</strong> Lend ETH, borrow against WIRED, QUOTRON or SIPHON,
                  or stake PAWN and you will appear here.
                </p>
              )
            ))}
        </m.section>

        <PawnDrip />

        {status === 'demo' && (
          <Alert kind="info" title="Demo mode">
            These wallets and points are made up in your browser. On Ink mainnet the table is read from the contracts.
          </Alert>
        )}
        {status === 'error' && (
          <Alert kind="err" title="Could not read the leaderboard">
            {error ?? 'The Ink RPC did not answer.'}{' '}
            <button type="button" className="btn btn-quiet" onClick={refresh}>
              Try again
            </button>
          </Alert>
        )}
        {status === 'loading' && (
          <div className="loading" role="status">
            {progress
              ? `Reading pool and staking events on Ink… ${Math.round((progress.scanned / Math.max(progress.total, 1)) * 100)}%`
              : 'Reading pool and staking events on Ink…'}
          </div>
        )}
        {partial && status === 'ready' && (
          <Alert kind="warn" title="Some positions could not be read">
            A wallet below may be understated until the next refresh.{' '}
            <button type="button" className="btn btn-quiet" onClick={refresh}>
              Refresh
            </button>
          </Alert>
        )}

        {rows.length > 0 && (
          <m.div
            className="leaderboard-table"
            role="table"
            aria-label="Wallets ranked by points"
            variants={fadeUp}
            initial="hidden"
            whileInView="show"
            viewport={revealViewport}
          >
            <div className="leaderboard-head" role="row">
              <span role="columnheader">Rank</span>
              <span role="columnheader">Wallet</span>
              <span role="columnheader">Supplied</span>
              <span role="columnheader">Borrowed</span>
              <span role="columnheader">PAWN staked</span>
              <span role="columnheader">Points</span>
            </div>
            {rows.map((row, i) => {
              const yours = i === yourIndex
              return (
                <div key={row.address} className={`leaderboard-row${yours ? ' yours' : ''}`} role="row">
                  <span role="cell" className="leaderboard-rank">
                    {i + 1}
                  </span>
                  <span role="cell">
                    <a href={addressUrl(row.address)} target="_blank" rel="noreferrer" title={row.address}>
                      {truncateAddress(row.address)}
                    </a>
                    {yours && <em className="stake-boost-you">you</em>}
                  </span>
                  <span role="cell">{row.supplied > 0n ? fmtEth(row.supplied, 4) : '—'}</span>
                  <span role="cell">{row.borrowed > 0n ? fmtEth(row.borrowed, 4) : '—'}</span>
                  <span role="cell">{row.staked > 0n ? `${fmt(row.staked, 0)} PAWN` : '—'}</span>
                  <span role="cell" className="leaderboard-points">
                    {row.points.toLocaleString('en-US')}
                  </span>
                </div>
              )
            })}
          </m.div>
        )}

        {status === 'ready' && rows.length === 0 && (
          <p className="leaderboard-note">No wallet has a supplied, borrowed or staked position right now.</p>
        )}

        {status !== 'demo' && (
          <p className="leaderboard-note">
            Read live from the contracts on Ink, with no indexer: wallets are found in Deposit, Borrow and Staked
            events scanned from block {LEADERBOARD_START_BLOCK.toLocaleString('en-US')}
            {scannedToBlock !== undefined && <> to {scannedToBlock.toLocaleString('en-US')}</>}
            {walletsFound !== undefined && <>, {walletsFound} wallets found</>}, then each position is read at its
            current value. A wallet that has fully withdrawn, repaid and unstaked drops off the table. The scan is
            cached in your browser, so later visits only read new blocks.
          </p>
        )}
      </div>
    </section>
  )
}
