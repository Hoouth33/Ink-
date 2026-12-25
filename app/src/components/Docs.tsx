import { useEffect, type ReactNode } from 'react'
import { MARKETS } from '../config/markets'
import { addressUrl } from '../config/chain'
import { useMarkets } from '../data/ProtocolProvider'
import { fmtBps, fmtEth, fmtWadPct } from '../lib/format'
import { MIN_LOAN } from '../lib/loan'

/** What the protocol does, for people who want more than the home page. Keep in step with docs/DESIGN.md. */
export function Docs({ section }: { section?: string }) {
  const markets = useMarkets()
  const s = markets.find((m) => m.snapshot)?.snapshot
  const bps = (v: bigint | undefined, fallback: string) => (v === undefined ? fallback : fmtBps(v, 0))
  const maxLtv = bps(s?.vault.maxLtvBps, '35%')
  const limit = bps(s?.vault.liquidationLtvBps, '50%')
  const reward = bps(s?.vault.liquidationRewardBps, '5%')
  const rates = s?.pool.rateModel
  const pct = (v: bigint | undefined, fallback: string) => (v === undefined ? fallback : fmtWadPct(v, 0))
  const names = MARKETS.map((m) => m.symbol).join(' and ')

  const sections: { id: string; title: string; body: ReactNode }[] = [
    {
      id: 'overview',
      title: 'Overview',
      body: (
        <>
          <p>
            Inkpawn is a lending marketplace for liquid NFTs on Ink. People leave tokens that belong to an NFT collection
            and borrow ETH. Other people supply that ETH and earn the interest.
          </p>
          <p>
            It takes {names} today. Each token has its own pool, so a loss in one never reaches the people who lend to the
            other. Everything runs in contracts: there is no account to open and nobody approves your loan.
          </p>
        </>
      ),
    },
    {
      id: 'nfts',
      title: 'NFTs and tokens',
      body: (
        <>
          <p>
            These collections pair every ordinary NFT with one token in the same wallet. Two WIRED NFTs mean two WIRED. You
            leave the token, not the picture, which is why a loan can be made and closed at any time.
          </p>
          <ul>
            <li>When a whole token leaves your wallet, one of its NFTs disappears. You cannot choose which.</li>
            <li>When the token comes back, a new NFT appears, maybe with different art.</li>
            <li>You can leave part of a token, such as 0.5.</li>
            <li>Activated WIRED NFTs and hardwired QUOTRONS terminals have no token in the wallet, so they cannot be used.</li>
          </ul>
          <p>
            <strong>Do not use a wallet that holds a piece you want to keep.</strong>
          </p>
        </>
      ),
    },
    {
      id: 'borrow',
      title: 'Borrow',
      body: (
        <>
          <ol>
            <li>Open <a href="#borrow">Borrow</a> and pick a token.</li>
            <li>Choose how much to leave and how much ETH you want, up to {maxLtv} of what the tokens are worth.</li>
            <li>Confirm in your wallet: allow the token, leave it, receive the ETH.</li>
            <li>Repay all or part whenever you want. There is no deadline.</li>
            <li>Take your tokens back once the loan is repaid, or a part of them while it stays small enough.</li>
          </ol>
          <p>The smallest loan is {fmtEth(MIN_LOAN, 2)}. Your debt grows with interest every second.</p>
        </>
      ),
    },
    {
      id: 'lend',
      title: 'Lend',
      body: (
        <>
          <p>
            Open <a href="#lend">Lend</a>, pick a pool and supply ETH. Interest is added to your balance by itself. You can
            take out any amount that is not lent out at that moment, so you may have to wait when most of it is.
          </p>
          <p>
            <strong>You can lose money.</strong> If a loan cannot be covered by selling its tokens, the protocol's own
            earnings pay first and then the lenders who are still in that pool.
          </p>
        </>
      ),
    },
    {
      id: 'rates',
      title: 'Interest rates',
      body: (
        <>
          <p>The rate follows how much of the pool is lent out. It changes with every loan, deposit and withdrawal.</p>
          <table className="plain">
            <thead>
              <tr><th scope="col">Lent out</th><th scope="col">Borrowers pay, a year</th></tr>
            </thead>
            <tbody>
              <tr><td>0%</td><td>{pct(rates?.base, '2%')}</td></tr>
              <tr><td>{pct(rates?.kink, '80%')}</td><td>{pct(rates?.atKink, '20%')}</td></tr>
              <tr><td>100%</td><td>{pct(rates?.max, '100%')}</td></tr>
            </tbody>
          </table>
          <p>
            Lenders share what borrowers pay, minus the {bps(rates?.reserveBps, '15%')} that the protocol keeps. A lender who
            leaves makes the rate go up for everyone who has a loan.
          </p>
        </>
      ),
    },
    {
      id: 'liquidations',
      title: 'Liquidations',
      body: (
        <>
          <p>
            If your loan passes {limit} of the value of your tokens, anyone can close it. <strong>All the tokens you left are
            sold</strong>, not only a part. The sale pays the loan, the person who closed it earns {reward} of the debt
            repaid, and anything left comes back to you in ETH.
          </p>
          <p>
            Liquidations use the average price of the last 30 minutes, so a sudden spike or dip does not close loans. After
            a real crash it can take about that long. To stay clear of it, borrow less than the maximum, or repay or add
            tokens when the price falls. Inkpawn cannot send you a warning.
          </p>
        </>
      ),
    },
    {
      id: 'prices',
      title: 'Prices',
      body: (
        <>
          <p>
            Prices come from each token's main market on Ink and are recorded about once a minute. New loans use the lower
            of the current price and the 30-minute average, after the market's trading fee.
          </p>
          <p>
            New loans stop when the two prices are too far apart, when the market has too little liquidity, or when no price
            was recorded for 10 minutes. After such a gap, loans and liquidations need 30 minutes of new prices.
          </p>
        </>
      ),
    },
    {
      id: 'limits',
      title: 'Limits',
      body: (
        <>
          <p>The limits are small on purpose. They keep known attacks on these small markets unprofitable.</p>
          <div className="scroll">
            <table className="plain">
              <thead>
                <tr><th scope="col">Pool</th><th scope="col">Deposits</th><th scope="col">All loans</th><th scope="col">One wallet</th></tr>
              </thead>
              <tbody>
                {markets.map(({ market, snapshot }) => (
                  <tr key={market.id}>
                    <td>{market.symbol}</td>
                    <td>{snapshot ? fmtEth(snapshot.pool.depositCap, 2) : '…'}</td>
                    <td>{snapshot ? fmtEth(snapshot.vault.globalDebtCap, 2) : '…'}</td>
                    <td>{snapshot ? fmtEth(snapshot.vault.walletDebtCap, 2) : '…'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ),
    },
    {
      id: 'control',
      title: 'Who is in control',
      body: (
        <>
          <p>
            A wallet that needs all three of its owners to approve can change limits, pause new loans and upgrade the
            contracts, without a waiting period. Repaying a loan is never paused, and lenders can always take out ETH that is
            not lent out.
          </p>
          <p>
            The code was reviewed with automated and AI tools. <strong>No outside firm has audited it.</strong> Read{' '}
            <a href="#risks">all the risks</a> before you use it.
          </p>
        </>
      ),
    },
    {
      id: 'contracts',
      title: 'Contracts',
      body: MARKETS.some((m) => m.contracts) ? (
        <div className="scroll">
          <table className="plain">
            <thead>
              <tr><th scope="col">Contract</th><th scope="col">Address on Ink</th></tr>
            </thead>
            <tbody>
              {MARKETS.flatMap((m) =>
                m.contracts
                  ? ([['token', m.token], ['pool', m.contracts.pool], ['vault', m.contracts.vault], ['prices', m.contracts.oracle]] as const).map(
                      ([name, address]) => (
                        <tr key={m.id + name}>
                          <td>{m.symbol} {name}</td>
                          <td><a href={addressUrl(address)} target="_blank" rel="noreferrer">{address}</a></td>
                        </tr>
                      ),
                    )
                  : [],
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <p>This is a demo. The addresses appear here on the live site.</p>
      ),
    },
  ]

  useEffect(() => {
    if (section) document.getElementById(`docs-${section}`)?.scrollIntoView()
  }, [section])

  return (
    <div className="docs">
      <nav aria-label="Docs">
        {sections.map((x) => (
          <a key={x.id} href={`#docs/${x.id}`} aria-current={section === x.id ? 'true' : undefined}>
            {x.title}
          </a>
        ))}
      </nav>
      <div className="prose">
        <h1>Docs</h1>
        {sections.map((x) => (
          <section key={x.id} id={`docs-${x.id}`}>
            <h2>{x.title}</h2>
            {x.body}
          </section>
        ))}
      </div>
    </div>
  )
}
