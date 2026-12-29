import { ConnectButton } from '@rainbow-me/rainbowkit'
import { m } from 'framer-motion'
import { ArrowUpRight } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Borrow, BorrowDetails } from './components/Borrow'
import { Dashboard } from './components/Dashboard'
import { DemoControls } from './components/DemoControls'
import { Docs } from './components/Docs'
import { Home } from './components/Home'
import { Lend, LendDetails } from './components/Lend'
import { HeroMetrics } from './components/Metrics'
import { Alert } from './components/Stat'
import { TokenPicker } from './components/TokenPicker'
import { CONFIG_PROBLEM, MARKETS, PAWN, PAWN_STAKING, USE_MOCK, type MarketId } from './config/markets'
import { addressUrl } from './config/chain'
import { MarketScope, useMarkets } from './data/ProtocolProvider'

type Page = 'home' | 'borrow' | 'lend' | 'dashboard' | 'docs'
const PAGES: Page[] = ['home', 'borrow', 'lend', 'dashboard', 'docs']
/** Header navigation. Markets/Token/Stake/Security are sections of the front page; Dashboard and Docs are pages. */
const LINKS = [
  { id: 'markets', label: 'Markets' },
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'stake', label: 'Stake' },
  { id: 'token', label: 'Token' },
  { id: 'security', label: 'Security' },
  { id: 'docs', label: 'Docs' },
]
/** Front-page sections a hash can point at. */
const SECTIONS = ['markets', 'metrics', 'how', 'token', 'stake', 'security']

/** #borrow, #lend/quotron, #dashboard, #docs/rates, … */
function fromHash(): { page: Page; part?: string; market?: MarketId } {
  const [page, part] = window.location.hash.slice(1).split('/')
  return { page: PAGES.find((p) => p === page) ?? 'home', part: part ?? page, market: MARKETS.find((m) => m.id === part)?.id }
}

/** The Inkpawn pawn used in the site header. */
function PawnMark({ className }: { className: string }) {
  return (
    <svg className={className} viewBox="90 30 332 450" aria-hidden focusable="false">
      <path d="M256 34C240 76 156 112 156 196a100 100 0 0 0 200 0C356 112 272 76 256 34Z" />
      <path d="M180 278H332a20 20 0 0 1 0 40H180a20 20 0 0 1 0-40Z" />
      <path d="M206 300H306C308 352 326 380 362 398C388 410 404 420 404 440C404 464 386 474 360 474H152C126 474 108 464 108 440C108 420 124 410 150 398C186 380 204 352 206 300Z" />
      <path className="shine" d="M196 204a60 60 0 0 0 38 52" />
    </svg>
  )
}

export default function App() {
  const markets = useMarkets()
  const [page, setPage] = useState<Page>(() => fromHash().page)
  const [part, setPart] = useState(() => fromHash().part)
  /** counts link clicks, so the same link works twice */
  const [visits, setVisits] = useState(0)
  const [marketId, setMarketId] = useState<MarketId>(() => fromHash().market ?? MARKETS[0].id)

  useEffect(() => {
    const onHash = () => {
      const next = fromHash()
      setVisits((n) => n + 1)
      setPage(next.page)
      setPart(next.part)
      if (next.market) setMarketId(next.market)
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  // After the page is drawn: links can point at a place on the other page.
  useEffect(() => {
    if (page === 'docs') {
      // A docs section scrolls to itself.
      if (part === 'docs') window.scrollTo(0, 0)
      return
    }
    if (page === 'dashboard') {
      window.scrollTo(0, 0)
      return
    }
    const ticket = document.getElementById('ticket')
    if (page === 'home') {
      const place = part && SECTIONS.includes(part) ? document.getElementById(part) : null
      if (place) place.scrollIntoView()
      else window.scrollTo(0, 0)
    } else if (ticket) {
      const { top } = ticket.getBoundingClientRect()
      if (top < 0 || top > window.innerHeight * 0.7) ticket.scrollIntoView()
    }
  }, [page, part, visits])

  const front = page === 'home' || page === 'borrow' || page === 'lend'
  const lending = page === 'lend'
  const { snapshot, loading, error, stale } = markets.find((m) => m.market.id === marketId)!

  const owes = !!snapshot?.user && snapshot.user.debt > 0n
  const currentLink = page === 'dashboard' || page === 'docs' ? page : part

  return (
    <>
      <a
        className="skip-link"
        href="#main"
        onClick={(event) => {
          event.preventDefault()
          document.getElementById('main')?.focus()
        }}
      >
        Skip to content
      </a>
      <header className="site-head">
        <div className="wide bar">
          <a className="brand" href="#home" aria-label="Inkpawn home">
            <PawnMark className="brand-mark" />
            <span>Inkpawn</span>
          </a>
          <nav aria-label="Main">
            {LINKS.map((l) => (
              <a key={l.id} href={`#${l.id}`} aria-current={l.id === currentLink ? 'page' : undefined}>
                {l.label}
              </a>
            ))}
          </nav>
          {/* The chain part only shows on a wrong network, where it is the only way to switch or disconnect. */}
          <ConnectButton chainStatus="full" showBalance={false} accountStatus="address" />
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        {/* The ticket stays mounted, so changing page or token never loses a pending transaction. */}
        <div className="top" hidden={!front}>
          <div className="wide hero">
            <m.div className="hero-copy" initial={{ opacity: 0.86, y: 6 }} animate={{ opacity: 1, y: 0 }}>
              <h1>Borrow ETH against your NFTs. Lend ETH and earn.</h1>
              <p>
                Get ETH for the tokens behind your WIRED and QUOTRON NFTs, without selling them. Or supply ETH to a
                pool and earn the interest borrowers pay.
              </p>
              <div className="hero-cta">
                <m.a className="btn" href={`#borrow/${marketId}`} whileTap={{ scale: 0.98 }}>Borrow ETH</m.a>
                <m.a className="btn btn-quiet" href={`#lend/${marketId}`} whileTap={{ scale: 0.98 }}>Lend ETH</m.a>
              </div>
              <HeroMetrics />
            </m.div>
            <div className="hero-form">
              <m.section
                className="ticket" id="ticket" aria-label={lending ? 'Lend' : 'Borrow'} aria-describedby="hero-metrics-note"
                initial={{ opacity: 0.9, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.04 }}
              >
                <nav className="tabs ticket-tabs" aria-label="Borrow or lend">
                  <a href={`#borrow/${marketId}`} aria-current={!lending ? 'page' : undefined}>{owes ? 'Your loan' : 'Borrow'}</a>
                  <a href={`#lend/${marketId}`} aria-current={lending ? 'page' : undefined}>Lend</a>
                </nav>
                {CONFIG_PROBLEM && <Alert kind="err" title="Configuration problem">{CONFIG_PROBLEM}</Alert>}
                <TokenPicker value={marketId} onChange={setMarketId} lending={lending} />
                {error && <Alert kind="err" title="Something is wrong">{error}</Alert>}
                {stale && (
                  <Alert kind="warn" title="Connection problem">
                    The numbers below may be out of date. Retrying every few seconds.
                  </Alert>
                )}
                {loading && !snapshot && <div className="loading">Loading…</div>}
                {MARKETS.map((m) => (
                  <MarketScope key={m.id} id={m.id}>
                    <div hidden={lending || marketId !== m.id}>
                      <Borrow />
                    </div>
                    <div hidden={!lending || marketId !== m.id}>
                      <Lend />
                    </div>
                  </MarketScope>
                ))}
              </m.section>
              <MarketScope id={marketId}>
                {lending ? <LendDetails /> : <BorrowDetails />}
                {USE_MOCK && <DemoControls />}
              </MarketScope>
            </div>
          </div>
        </div>

        {front ? (
          <Home />
        ) : page === 'dashboard' ? (
          <Dashboard />
        ) : (
          <div className="wide">
            <Docs section={part === 'docs' ? undefined : part} />
          </div>
        )}
      </main>

      <footer className="footer">
        <div className="wide">
          <div className="footer-brand">
            <a className="brand" href="#home">
              <PawnMark className="brand-mark" />
              <span>Inkpawn</span>
            </a>
            <p>NFT-backed borrowing and ETH lending on Ink.</p>
            <a className="footer-external" href="https://x.com/INKpawnFi" target="_blank" rel="noreferrer">
              @INKpawnFi on X <ArrowUpRight size={14} aria-hidden="true" />
            </a>
          </div>
          <nav className="footer-nav" aria-label="Explore Inkpawn">
            <h2>Explore</h2>
            <ul>
              {LINKS.map(({ id, label }) => <li key={id}><a href={`#${id}`}>{label}</a></li>)}
            </ul>
          </nav>
          <div className="footer-contracts">
            <h2>On Ink</h2>
            <dl>
              <div>
                <dt>PAWN</dt>
                <dd>
                  <a href={addressUrl(PAWN)} target="_blank" rel="noreferrer" aria-label="PAWN token">Token</a>
                  {PAWN_STAKING && <a href={addressUrl(PAWN_STAKING)} target="_blank" rel="noreferrer">Staking vault</a>}
                </dd>
              </div>
              {MARKETS.map(({ id, symbol, token, contracts }) => (
                <div key={id}>
                  <dt>{symbol}</dt>
                  <dd>
                    <a href={addressUrl(token)} target="_blank" rel="noreferrer" aria-label={`${symbol} token`}>Token</a>
                    {contracts && (
                      <>
                        <a href={addressUrl(contracts.pool)} target="_blank" rel="noreferrer" aria-label={`${symbol} pool`}>Pool</a>
                        <a href={addressUrl(contracts.vault)} target="_blank" rel="noreferrer" aria-label={`${symbol} vault`}>Vault</a>
                        <a href={addressUrl(contracts.oracle)} target="_blank" rel="noreferrer" aria-label={`${symbol} prices`}>Prices</a>
                      </>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
            <a href="#docs/contracts">Contract addresses</a>
          </div>
        </div>
      </footer>
    </>
  )
}
