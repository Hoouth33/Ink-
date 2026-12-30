import { m } from 'framer-motion'
import {
  ArrowDownToLine, ArrowUpFromLine, BookOpen, ChartLine, Coins, Compass, FileCode, FileSearch, Gauge, Layers, Percent, Shield, TriangleAlert,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, type ReactNode } from 'react'
import { MARKETS, PAWN, PAWN_STAKING } from '../config/markets'
import { addressUrl } from '../config/chain'
import { useMarkets } from '../data/ProtocolProvider'
import { fmt, fmtBps, fmtEth, fmtWadPct } from '../lib/format'
import { MIN_LOAN, smallestCollateral } from '../lib/loan'
import { marketStatus } from '../lib/metrics'
import { tabTransition } from '../lib/motion'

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
  const symbols = MARKETS.map((m) => m.symbol)
  const names = symbols.length > 2 ? `${symbols.slice(0, -1).join(', ')} and ${symbols.at(-1)}` : symbols.join(' and ')
  const siphon = markets.find((m) => m.market.id === 'siphon')
  const siphonStatus = siphon?.snapshot ? marketStatus(siphon.snapshot) : undefined

  const sections: { id: string; title: string; icon: LucideIcon; body: ReactNode }[] = [
    {
      id: 'overview',
      icon: BookOpen,
      title: 'Overview',
      body: (
        <>
          <p>
            Inkpawn is a lending marketplace for liquid NFTs on Ink. People leave tokens that belong to an NFT collection
            and borrow ETH. Other people supply that ETH and earn the interest. SIPHON is the exception in shape: only
            its fungible coin is collateral, never the creature ERC-721.
          </p>
          <p>
            Its markets are {names}. Each token has its own pool, so a loss in one never reaches the people who lend to
            the others. Everything runs in contracts: there is no account to open and nobody approves your loan.
          </p>
          <p>
            PAWN, Inkpawn's own token, sits at the centre of the protocol: staking it shares protocol fee revenue
            paid in ETH and cuts loan interest by up to 15%. See <a href="#docs/staking">PAWN and staking</a>.
          </p>
          {siphon && (
            <p>
              <strong>SIPHON is deployed but {siphonStatus?.closed ? 'not open yet' : 'opening gradually'}.</strong>{' '}
              {siphonStatus?.closed
                ? 'Its pool, vault, oracle and liquidator are on Ink and owned by the Safe, with a deposit cap of 0 and borrowing and collateral paused on-chain. '
                : 'Its contracts are on Ink and owned by the Safe. '}
              It opens gradually, only as the Safe raises the caps and unpauses it, starting from conservative limits:
              0.35 ETH of loans in total, 0.1 ETH per wallet, borrowing up to 25% of the value, liquidation at 40%, and
              at most 50 SIPHON of collateral per wallet. Until a step is unpaused on-chain, this site shows it as
              closed and will not offer the transaction.
            </p>
          )}
        </>
      ),
    },
    {
      id: 'start',
      icon: Compass,
      title: 'No NFT? Start here',
      body: (
        <>
          <p>You do not need an NFT to use Inkpawn. You need a wallet with a little ETH on the Ink network. This is real money, so start small.</p>
          <p>
            Your ETH is on another network? Move it with the <a href="https://inkonchain.com/bridge" target="_blank" rel="noreferrer">official Ink bridge</a>.
          </p>
          <h3>Lend ETH</h3>
          <ol>
            <li>Open <a href="#lend">Lend</a> and pick a pool.</li>
            <li>Supply a small amount of ETH.</li>
            <li>Take it out whenever it is not lent to somebody.</li>
          </ol>
          <h3>Borrow with part of a token</h3>
          <p>
            For WIRED and QUOTRON a whole token comes with an NFT, but a part of one is enough for a loan. For SIPHON
            only the fungible coin counts, not the creature NFT. For the smallest loan, {fmtEth(MIN_LOAN, 2)}, you need
            about:
          </p>
          <div className="scroll" tabIndex={0}>
            <table className="plain">
              <thead>
                <tr><th scope="col">Token</th><th scope="col">Amount</th><th scope="col">Worth</th><th scope="col">Address on Ink</th></tr>
              </thead>
              <tbody>
                {markets.map(({ market, snapshot }) => {
                  const need = snapshot && smallestCollateral(snapshot.vault, snapshot.oracle)
                  return (
                    <tr key={market.id}>
                      <td>{market.symbol}</td>
                      <td>{need ? fmt(need.tokens, 4) : '…'}</td>
                      <td>{need ? fmtEth(need.worth, 3) : '…'}</td>
                      <td><a href={addressUrl(market.token)} target="_blank" rel="noreferrer">{market.token}</a></td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <ol>
            <li>Buy the token on its main market. Use the link on the collection's own page, and check that the address is the one above.</li>
            <li>Open <a href="#borrow">Borrow</a>, leave the token and take the ETH.</li>
            <li>Repay when you want, then take the token back.</li>
          </ol>
          <p>
            Each purchase and each sale of WIRED and QUOTRON costs about 3% in market fees; SIPHON trades through two
            pools (SIPHON to HKT to ETH) at about 3.97% in combined hook fees. Their prices can fall while you hold
            them. A loan is only possible when somebody has supplied ETH to that pool, and the SIPHON market is still
            opening gradually.
          </p>
        </>
      ),
    },
    {
      id: 'nfts',
      icon: Layers,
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
            <strong>SIPHON works differently.</strong> One whole SIPHON coin can be converted into a creature NFT
            through a separate contract, and converting a creature back returns 0.95 SIPHON with 5% burned. Only the
            fungible coin is collateral here: the creature ERC-721 is never taken, never moves with the coin, and
            stays in your wallet. Leaving SIPHON here changes no NFT.
          </p>
          <p>
            <strong>Do not use a wallet that holds a piece you want to keep.</strong>
          </p>
        </>
      ),
    },
    {
      id: 'borrow',
      icon: ArrowUpFromLine,
      title: 'Borrow',
      body: (
        <>
          <ol>
            <li>Open <a href="#borrow">Borrow</a> and pick a token.</li>
            <li>
              Choose how much to leave and how much ETH you want, up to that market's limit of what the tokens are
              worth ({maxLtv} for WIRED and QUOTRON, 25% for SIPHON; see <a href="#docs/limits">Limits</a>).
            </li>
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
      icon: ArrowDownToLine,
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
      icon: Percent,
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
      icon: TriangleAlert,
      title: 'Liquidations',
      body: (
        <>
          <p>
            If your loan passes the market's liquidation limit ({limit} for WIRED and QUOTRON, 40% for SIPHON) of the
            value of your tokens, anyone can close it. <strong>All the tokens you left are sold</strong>, not only a
            part. The sale pays the loan, the person who closed it earns a reward ({reward} of the debt repaid in the
            WIRED and QUOTRON markets, 8% for SIPHON, paid only from what is left after lenders are repaid in full),
            and anything left comes back to you in ETH.
          </p>
          <p>
            Liquidations use the average price of the last 30 minutes (1 hour for SIPHON, whose price crosses two
            pools), so a sudden spike or dip does not close loans. After a real crash it can take about that long. To
            stay clear of it, borrow less than the maximum, or repay or add tokens when the price falls. Inkpawn cannot
            send you a warning.
          </p>
          <p>
            In a fast crash, selling everything at once may not be possible at a protected price. Part of the tokens may
            then be sold first, with the rest left in place, so the loan is reduced instead of waiting. What is left is
            still yours once the remaining loan is repaid.
          </p>
        </>
      ),
    },
    {
      id: 'prices',
      icon: ChartLine,
      title: 'Prices',
      body: (
        <>
          <p>
            Prices come from each token's main market on Ink and are recorded about once a minute. New loans use the lower
            of the current price and the average (30 minutes for WIRED and QUOTRON, 1 hour for SIPHON), after the
            market's trading fees. SIPHON has no direct ETH pool: its price is the product of two Hookit/Uniswap v4
            pools, SIPHON to HKT and HKT to ETH, net of about 3.97% in combined hook fees, so HKT falling moves the
            SIPHON price even without a SIPHON trade.
          </p>
          <p>
            New loans stop when the two prices are too far apart, when the market has too little liquidity, or when no price
            was recorded for 10 minutes. After such a gap, loans and liquidations need a full window of new prices
            (30 minutes, or 1 hour for SIPHON).
          </p>
        </>
      ),
    },
    {
      id: 'staking',
      icon: Coins,
      title: 'PAWN and staking',
      body: (
        <>
          <p>
            PAWN is at the centre of Inkpawn. Staking it is how holders share in what the protocol earns and pay
            less to borrow.
          </p>
          <div className="pawn-highlight">
            <h3>What PAWN is for</h3>
            <ul>
              <li>
                <strong>Earn from protocol fees.</strong> By policy, 50% of protocol fee revenue goes to stakers,
                paid in ETH and shared in proportion to the PAWN staked. There is no promised rate: stakers earn
                only what is actually deposited.
              </li>
              <li>
                <strong>Pay less interest.</strong> Staking cuts the interest on a loan in the fungible-token
                markets, from 3% off at 250,000 PAWN staked to 15% off at 20,000,000 PAWN. NFT loans do not earn
                the rebate. The discount comes back as a rebate paid from protocol fees.
              </li>
              <li>
                <strong>Buyback and burn.</strong> By policy, 25% of protocol fee revenue goes to buying PAWN back
                and burning it, and the remaining 25% goes to reserve and liquidity. The split is policy executed
                by the Safe, not automated in a contract; rebate funding comes out of fee revenue before the split.
              </li>
            </ul>
          </div>
          <table className="plain">
            <thead>
              <tr><th scope="col">PAWN staked</th><th scope="col">Off the interest</th></tr>
            </thead>
            <tbody>
              <tr><td>250,000</td><td>3%</td></tr>
              <tr><td>1,000,000</td><td>5%</td></tr>
              <tr><td>5,000,000</td><td>10%</td></tr>
              <tr><td>20,000,000</td><td>15%</td></tr>
            </tbody>
          </table>
          <ul>
            <li>A stake counts toward the tier after 12 hours. Topping up restarts the wait for PAWN that is still activating.</li>
            <li>Requesting an unstake ends the discount and the rewards for that amount at once. The PAWN can be taken out after a 3 day cooldown.</li>
            <li>
              The discount is on the interest only, never the amount borrowed. You pay the full rate, and the discount
              comes back as an ETH rebate settled per period from protocol fee revenue. Lenders still earn their full
              share, and a rebate is only paid on interest you have actually repaid.
            </li>
            <li>Rewards are fee revenue actually deposited for stakers, streamed over 7 days in proportion to stake and time staked. Staking right before a deposit and leaving right after earns almost none of it. There is no promised rate.</li>
          </ul>
          <div className="pawn-highlight">
            <h3>Possible future uses</h3>
            <p>
              PAWN may also be used for governance over protocol parameters and new markets, priority access when
              new markets launch, keeper and liquidation incentives, and discounts on future Inkpawn products.
              These are possibilities being explored, not promises: none of them is live, and none comes with a
              guaranteed return or a date.
            </p>
          </div>
          {PAWN_STAKING ? (
            <p>
              <strong>Staking is open</strong> on the <a href="#stake">stake page</a>, with the vault address listed
              under <a href="#docs/contracts">Contracts</a> so you can check it on the explorer before staking.
            </p>
          ) : (
            <p>
              <strong>Staking is not live yet.</strong> It is live only when the <a href="#stake">stake page</a>{' '}
              offers it with a vault address you can check on the explorer. Until then, do not send PAWN to the token
              address or to any address claiming to be the staking vault.
            </p>
          )}
        </>
      ),
    },
    {
      id: 'limits',
      icon: Gauge,
      title: 'Limits',
      body: (
        <>
          <p>
            The limits are small on purpose. They keep known attacks on these small markets unprofitable. The status
            and caps above are read from the contracts: a deposit cap of 0 with borrowing and collateral paused means
            the market is deployed but not open yet, as SIPHON is while it opens gradually through the Safe. SIPHON
            also caps collateral at 50 SIPHON per wallet.
          </p>
          <div className="scroll" tabIndex={0}>
            <table className="plain">
              <thead>
                <tr>
                  <th scope="col">Pool</th><th scope="col">Status</th><th scope="col">Deposits</th>
                  <th scope="col">All loans</th><th scope="col">One wallet</th><th scope="col">Borrow up to</th>
                  <th scope="col">Liquidation at</th>
                </tr>
              </thead>
              <tbody>
                {markets.map(({ market, snapshot }) => (
                  <tr key={market.id}>
                    <td>{market.symbol}</td>
                    <td>{snapshot ? (marketStatus(snapshot).label ?? 'Open') : '…'}</td>
                    <td>{snapshot ? fmtEth(snapshot.pool.depositCap, 2) : '…'}</td>
                    <td>{snapshot ? fmtEth(snapshot.vault.globalDebtCap, 2) : '…'}</td>
                    <td>{snapshot ? fmtEth(snapshot.vault.walletDebtCap, 2) : '…'}</td>
                    <td>{snapshot ? fmtBps(snapshot.vault.maxLtvBps, 0) : '…'}</td>
                    <td>{snapshot ? fmtBps(snapshot.vault.liquidationLtvBps, 0) : '…'}</td>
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
      icon: Shield,
      title: 'Who is in control',
      body: (
        <>
          <p>
            A wallet that needs all three of its owners to approve can change limits, pause new loans and upgrade the
            contracts, without a waiting period. Repaying a loan is never paused, and lenders can always take out ETH that is
            not lent out.
          </p>
          <h3>Tokens Inkpawn does not control</h3>
          <p>
            WIRED, QUOTRON and SIPHON belong to other teams, and Inkpawn cannot stop those teams changing them. This is
            a risk of lending to, or borrowing from, any pool, on top of the price falling.
          </p>
          <ul>
            <li>
              <strong>WIRED is an upgradeable contract.</strong> The WIRED token is run by the Chimera team through a proxy
              contract, which means its rules can be replaced by that team at any time, without Inkpawn's approval and
              without a waiting period. Today WIRED has no pause, blocklist or confiscation, but an upgrade could add
              restrictions that stop WIRED moving. If that happened, WIRED left as collateral could be stuck, loans could
              not be closed by selling it, and lenders could lose ETH.
            </li>
            <li>
              <strong>The WIRED market fee can change.</strong> Whoever created the WIRED market can raise its trading fee,
              which makes selling collateral more expensive.
            </li>
            <li>
              <strong>QUOTRON can be paused, and its market emptied.</strong> The team behind QUOTRON can pause the token
              and can take the ETH out of its only market at any time. While it is paused you cannot get QUOTRON back, and
              if the market is emptied a loan cannot be closed by selling it, so lenders could lose ETH.
            </li>
            <li>
              <strong>SIPHON depends on Hookit, HKT and two thin pools.</strong> Its price and every liquidation cross
              SIPHON to HKT to ETH through Hookit/Uniswap v4 hooks that take about 3.97% combined, cap a single swap
              at about 1% of SIPHON supply, and allow one HKT swap per block. Whether either pool's liquidity is locked
              and whether the SIPHON and HKT contracts can be changed or paused has not been verified, so treat those
              contracts as trusted third parties. That is why SIPHON's caps start far smaller than the other markets'
              and the market opens gradually.
            </li>
          </ul>
          <p>
            The pool limits are kept small partly because of these risks, but small limits do not remove them. Only lend or
            borrow amounts you can afford to lose.
          </p>
        </>
      ),
    },
    {
      id: 'audit',
      icon: FileSearch,
      title: 'Security audit',
      body: (
        <>
          <p>
            Inkpawn's contracts went through an independent external security audit by TeslaDreams, completed on
            December 29, 2026.
            The review covered the lending pools, collateral vaults, price oracles, liquidators and the PAWN staking
            vault, and checked the findings against live state on Ink.
          </p>
          <p>
            The audit found no critical, high or medium severity issue reachable by an unprivileged attacker. The full
            report, including the low and informational findings and their recommended fixes, is public:
          </p>
          <p>
            <a href="/inkpawn-security-audit.pdf" target="_blank" rel="noreferrer">
              Read the Inkpawn security audit report (PDF)
            </a>
          </p>
          <p>
            An audit reduces risk; it does not remove it. The report states its own scope and limits, so read it
            alongside the <a href="#docs/limits">limits</a> and <a href="#docs/control">who is in control</a> sections
            before lending or borrowing.
          </p>
        </>
      ),
    },
    {
      id: 'contracts',
      icon: FileCode,
      title: 'Contracts',
      body: MARKETS.some((m) => m.contracts) ? (
        <>
        <p>
          Inkpawn is open source. The contracts, frontend, tests and docs are public on{' '}
          <a href="https://github.com/Hoouth33/Ink-" target="_blank" rel="noreferrer">GitHub</a>.
        </p>
        <div className="scroll" tabIndex={0}>
          <table className="plain">
            <thead>
              <tr><th scope="col">Contract</th><th scope="col">Address on Ink</th></tr>
            </thead>
            <tbody>
              <tr>
                <td>PAWN token</td>
                <td><a href={addressUrl(PAWN)} target="_blank" rel="noreferrer">{PAWN}</a></td>
              </tr>
              {PAWN_STAKING && (
                <tr>
                  <td>PAWN staking vault</td>
                  <td><a href={addressUrl(PAWN_STAKING)} target="_blank" rel="noreferrer">{PAWN_STAKING}</a></td>
                </tr>
              )}
              {MARKETS.flatMap((m) =>
                m.contracts
                  ? (
                      [
                        ['token', m.token],
                        ['pool', m.contracts.pool],
                        ['vault', m.contracts.vault],
                        ['prices', m.contracts.oracle],
                        ...(m.liquidator ? [['liquidator', m.liquidator] as const] : []),
                      ] as const
                    ).map(([name, address]) => (
                      <tr key={m.id + name}>
                        <td>{m.symbol} {name}</td>
                        <td><a href={addressUrl(address)} target="_blank" rel="noreferrer">{address}</a></td>
                      </tr>
                    ))
                  : [],
              )}
            </tbody>
          </table>
        </div>
        {siphon?.market.contracts && (
          <p>
            The SIPHON contracts above are deployed on Ink and owned by the Safe.{' '}
            {siphonStatus?.closed
              ? 'The market is closed for now: the pool deposit cap is 0 and borrowing and collateral are paused on-chain. '
              : 'The market is opening gradually through the Safe. '}
            Opening is gradual and on-chain: the Safe raises the deposit cap and unpauses collateral and borrowing in
            steps, within the conservative caps in <a href="#docs/limits">Limits</a>. This site reads those pauses
            and caps live, so it shows SIPHON as closed until each step actually happens.
          </p>
        )}
        </>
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
      <header className="docs-head">
        <h1>Inkpawn docs</h1>
      </header>
      <nav aria-label="On this page">
        {sections.map(({ id, title, icon: Icon }) => (
          <a key={id} href={`#docs/${id}`} aria-current={(section ?? 'overview') === id ? 'location' : undefined}>
            {(section ?? 'overview') === id && (
              <m.span layoutId="docs-tab" className="tab-indicator" aria-hidden="true" transition={tabTransition} />
            )}
            <Icon size={18} aria-hidden="true" />
            {title}
          </a>
        ))}
      </nav>
      <article className="prose">
        {sections.map(({ id, title, body, icon: Icon }) => (
          <section key={id} id={`docs-${id}`} aria-labelledby={`docs-title-${id}`}>
            <h2 id={`docs-title-${id}`}><Icon size={22} aria-hidden="true" /> {title}</h2>
            {body}
          </section>
        ))}
      </article>
    </div>
  )
}
