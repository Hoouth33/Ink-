import { ConnectButton } from '@rainbow-me/rainbowkit'
import { useEffect, useState } from 'react'
import { Borrow } from './components/Borrow'
import { DemoControls } from './components/DemoControls'
import { Docs } from './components/Docs'
import { Home } from './components/Home'
import { Lend } from './components/Lend'
import { Risks } from './components/Risks'
import { Alert } from './components/Stat'
import { TokenPicker } from './components/TokenPicker'
import { CONFIG_PROBLEM, MARKETS, USE_MOCK, type MarketId } from './config/markets'
import { addressUrl } from './config/chain'
import { MarketScope, useMarkets } from './data/ProtocolProvider'

type Page = 'home' | 'borrow' | 'lend' | 'docs' | 'risks'
const PAGES: { id: Page; label: string }[] = [
  { id: 'home', label: 'Home' },
  { id: 'borrow', label: 'Borrow' },
  { id: 'lend', label: 'Lend' },
  { id: 'docs', label: 'Docs' },
  { id: 'risks', label: 'Risks' },
]

/** #borrow, #lend/quotron, #docs/rates, … */
function fromHash(): { page: Page; part?: string; market?: MarketId } {
  const [page, part] = window.location.hash.slice(1).split('/')
  return { page: PAGES.find((p) => p.id === page)?.id ?? 'home', part, market: MARKETS.find((m) => m.id === part)?.id }
}

export default function App() {
  const markets = useMarkets()
  const [page, setPage] = useState<Page>(() => fromHash().page)
  const [part, setPart] = useState(() => fromHash().part)
  const [marketId, setMarketId] = useState<MarketId>(() => fromHash().market ?? MARKETS[0].id)

  useEffect(() => {
    const onHash = () => {
      const next = fromHash()
      setPage(next.page)
      setPart(next.part)
      if (next.market) setMarketId(next.market)
      // A docs section scrolls to itself.
      if (!(next.page === 'docs' && next.part)) window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const forms = page === 'borrow' || page === 'lend'
  const { snapshot, loading, error, stale } = markets.find((m) => m.market.id === marketId)!

  return (
    <div className="app">
      <header className="header">
        <a className="brand" href="#home">
          <svg viewBox="0 0 32 32" width="26" height="26" aria-hidden>
            <rect width="32" height="32" rx="4" fill="currentColor" />
            <path className="cut" d="M16 6.5c-3.9 5.6-6.5 8.9-6.5 12.4a6.5 6.5 0 0 0 13 0c0-3.5-2.6-6.8-6.5-12.4z" />
            <path d="M12.5 19.2h7" stroke="currentColor" strokeWidth="2" />
          </svg>
          Inkpawn
        </a>
        <nav>
          {PAGES.map((p) => (
            <a key={p.id} href={`#${p.id}`} aria-current={page === p.id ? 'page' : undefined}>
              {p.label}
            </a>
          ))}
        </nav>
        <ConnectButton chainStatus="none" showBalance={false} accountStatus="address" />
      </header>

      <main>
        {CONFIG_PROBLEM && <Alert kind="err" title="Configuration problem">{CONFIG_PROBLEM}</Alert>}
        {USE_MOCK && (
          <p className="strip">
            <strong>Demo.</strong> Inkpawn is not live yet. The numbers are made up and no real money moves.
          </p>
        )}
        {!USE_MOCK && forms && (
          <p className="strip">
            <strong>New and not audited.</strong> Only use what you can afford to lose.
          </p>
        )}
        {forms && error && <Alert kind="err" title="Something is wrong">{error}</Alert>}
        {(forms ? stale : markets.some((m) => m.stale)) && (
          <Alert kind="warn" title="Connection problem">
            The numbers below may be out of date. Retrying every few seconds.
          </Alert>
        )}
        {page === 'home' && <Home />}
        {loading && !snapshot && forms && <div className="loading">Loading…</div>}
        {forms && <TokenPicker value={marketId} onChange={setMarketId} lending={page === 'lend'} />}
        {/* Every form stays mounted, so changing page or token never loses a pending transaction. */}
        {MARKETS.map((m) => (
          <MarketScope key={m.id} id={m.id}>
            <div hidden={page !== 'borrow' || marketId !== m.id}>
              <Borrow />
            </div>
            <div hidden={page !== 'lend' || marketId !== m.id}>
              <Lend />
            </div>
            {USE_MOCK && forms && marketId === m.id && <DemoControls />}
          </MarketScope>
        ))}
        {page === 'docs' && <Docs section={part} />}
        {page === 'risks' && <Risks />}
      </main>

      <footer className="footer">
        <span>Runs on the Ink network. New and not audited: use at your own risk.</span>
        <span className="footer-links">
          {MARKETS.map((m) => (
            <span key={m.id}>
              <a href={addressUrl(m.token)} target="_blank" rel="noreferrer">{m.symbol}</a>
              {m.contracts && (
                <>
                  {': '}
                  <a href={addressUrl(m.contracts.pool)} target="_blank" rel="noreferrer">pool</a>,{' '}
                  <a href={addressUrl(m.contracts.vault)} target="_blank" rel="noreferrer">vault</a>,{' '}
                  <a href={addressUrl(m.contracts.oracle)} target="_blank" rel="noreferrer">prices</a>
                </>
              )}
            </span>
          ))}
        </span>
      </footer>
    </div>
  )
}
