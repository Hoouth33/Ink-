import { AnimatePresence } from 'framer-motion'
import { useEffect, useState } from 'react'
import { useProtocol } from '../data/ProtocolProvider'
import { aprFromRate, fmt, fmtAge, fmtBps, fmtEth, fmtWadPct, maxBig, minBig } from '../lib/format'
import { useTx } from '../lib/useTx'
import { BusyButton } from './BusyButton'
import { ManageLoan } from './ManageLoan'
import { NewLoan } from './NewLoan'
import { Alert, Details, Row } from './Stat'

export function Borrow() {
  const { snapshot, actions, market, wrongChain } = useProtocol()
  const { symbol } = market
  const pokeTx = useTx()
  const [done, setDone] = useState<{ title: string; text: string }>()
  const [managing, setManaging] = useState(false)
  const hasLoan = !!snapshot?.user && snapshot.user.debt > 0n

  // Stay on the loan view after repaying, so the next step (taking the collateral back) is right there.
  useEffect(() => {
    if (hasLoan) setManaging(true)
  }, [hasLoan])

  if (!snapshot) return null
  const { vault, oracle, user } = snapshot
  const notWhitelisted = vault.whitelistEnabled && user !== undefined && !user.isWhitelisted
  const priceStale = !oracle.safe && BigInt(Math.floor(Date.now() / 1000)) - oracle.lastObservation > oracle.maxStaleness
  const showLoan = hasLoan || (managing && !!user && user.collateral > 0n)
  const blocked = vault.borrowPaused
    ? 'New loans are not open right now. You can still see how one would look.'
    : !oracle.safe || oracle.tokenPaused
      ? 'New loans are paused for now. You can still see how one would look.'
      : notWhitelisted
        ? 'This wallet cannot borrow yet.'
        : undefined

  return (
    <>
      <AnimatePresence initial={false}>
        {done && (
          <Alert key="done" kind="ok" title={done.title} onClose={() => setDone(undefined)}>
            {done.text}
          </Alert>
        )}
        {user?.isLiquidatable && (
          <Alert key="liquidatable" kind="err" title={`Act now: your ${symbol} can be sold`}>
          Your loan is too big for what your {symbol} is worth. Repay ETH or add {symbol} now. Otherwise anyone can sell{' '}
            <strong>all</strong> of your {symbol} to pay the loan, and keep a reward worth {fmtBps(vault.liquidationRewardBps, 0)} of
            it.
          </Alert>
        )}
        {oracle.tokenPaused && (
          <Alert key="token-paused" kind="err" title={`${symbol} is paused by its team`}>
            Nobody can move {symbol} right now, so it cannot be added, taken back or sold. You can still repay your loan. Your{' '}
            {symbol} stays in the contract and can be taken back when the pause ends.
          </Alert>
        )}
        {!oracle.safe && !priceStale && !oracle.tokenPaused && !vault.borrowPaused && (
          <Alert key="market-paused" kind="warn" title="New loans are paused for now">
            The {symbol} price is moving too fast, or there is not enough price history yet. If you have a loan, you can repay
            {vault.collateralPaused ? '' : ` or add ${symbol}`}, but not take {symbol} out. Your {symbol} can still be sold if your loan gets too big.
          </Alert>
        )}
        {priceStale && !oracle.tokenPaused && !vault.borrowPaused && (
          <Alert key="price-stale" kind="warn" title={`The ${symbol} price is out of date, so new loans are paused`}>
            Last update: {fmtAge(oracle.lastObservation)}. Loans come back after {market.priceWindow} of new prices. You can
            still repay{vault.collateralPaused ? '' : ` or add ${symbol}`}. Anyone can send a price update for the network fee.
            {user && (
              <BusyButton className="btn btn-quiet" pending={!!pokeTx.progress} pendingLabel="Updating price…" disabled={pokeTx.busy || wrongChain} onClick={() => void pokeTx.run('Update the price', actions.poke)}>
                Update the price
              </BusyButton>
            )}
          </Alert>
        )}
      </AnimatePresence>

      <section className="panel">
          {showLoan ? (
            <ManageLoan
              startWith={hasLoan ? 'repay' : 'withdraw'}
              onNewLoan={() => setManaging(false)}
              onEmptied={() => {
                setManaging(false)
                setDone({ title: `Your ${symbol} is back in your wallet`, text: 'You owe nothing here.' })
              }}
            />
          ) : (
            <NewLoan
              blocked={blocked}
              onStart={() => setDone(undefined)}
              onDone={(eth) =>
                setDone({
                  title: `${fmtEth(eth)} is in your wallet`,
                  text: `Come back here to repay. Check your loan when ${symbol} falls, because we cannot send you a warning.`,
                })
              }
              onWithdraw={() => setManaging(true)}
            />
          )}
      </section>
    </>
  )
}

export function BorrowDetails() {
  const { snapshot, market } = useProtocol()
  if (!snapshot) return null
  const { symbol } = market
  const { pool, vault, oracle } = snapshot
  const rate = fmtWadPct(aprFromRate(pool.borrowRatePerSecond))
  const left = minBig(maxBig(0n, vault.globalDebtCap - pool.totalDebt), pool.cash)

  return (
    <>
      <p className="fine">{market.risks.borrow}</p>
      <Details title="Before you borrow">
        <div className="facts">
          <ul>
            <li>Your {symbol} stays in the contract until you repay.</li>
            <li>
              If the loan reaches {fmtBps(vault.liquidationLtvBps, 0)} of your {symbol}'s value, <strong>all of it</strong> can be
              sold. What is left after the loan and a fee comes back to you in ETH.
            </li>
            {market.nftLinked ? (
              <li>Your {market.nft.many} may come back with different art.</li>
            ) : (
              <li>
                Only the fungible {symbol} coin is left in this market; your {market.nft.many} stay in your wallet.
                To borrow against the creature itself, use <a href="#nft-loans/siphon">NFT loans</a>. Converting a
                creature back to the coin gives 0.95 {symbol}, with 5% burned.
              </li>
            )}
          </ul>
          <p><a href="#docs/start">{market.nftLinked ? `No ${symbol} or NFT? Start here` : `No ${symbol}? Start here`}</a></p>
          <p><a href="#docs/liquidations">How liquidations work</a></p>
        </div>
      </Details>
          <Details title="Prices and limits">
            <Row label="Yearly rate" value={rate} />
            <Row label="The rate can go up to" value={`${fmtWadPct(pool.rateModel.max, 0)} a year`} />
            <Row label={`1 ${symbol} counts as`} value={fmtEth(oracle.price)} />
            <Row label="Price now" value={fmtEth(oracle.spot)} />
            <Row label={`${market.priceWindow} average`} value={fmtEth(oracle.twap)} />
            <Row label="Last price update" value={fmtAge(oracle.lastObservation)} />
            <Row label="Borrow up to" value={`${fmtBps(vault.maxLtvBps, 0)} of the value`} />
            <Row label="Most for one wallet" value={fmtEth(vault.walletDebtCap, 2)} />
            <Row label="Left for everyone" value={`${fmt(left, 3)} of ${fmtEth(vault.globalDebtCap, 2)}`} />
          </Details>
    </>
  )
}
