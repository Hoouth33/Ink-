import { ConnectButton } from '@rainbow-me/rainbowkit'
import { m } from 'framer-motion'
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  CircleDollarSign,
  Coins,
  Gem,
  LayoutDashboard,
  ShieldCheck,
  Store,
  Trophy,
  type LucideIcon,
} from 'lucide-react'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Borrow, BorrowDetails } from './components/Borrow'
import { Dashboard } from './components/Dashboard'
import { DemoControls } from './components/DemoControls'
import { Docs } from './components/Docs'
import { Home } from './components/Home'
import { Leaderboard } from './components/Leaderboard'
import { NFT_COLLECTIONS, NFT_LOANS_ENABLED, type NftCollectionId } from './config/nftLoans'

/** Loaded only in builds with NFT markets configured; absent envs ship no NFT page code. */
const NftLoans = NFT_LOANS_ENABLED
  ? lazy(() => import('./components/NftLoans').then((m) => ({ default: m.NftLoans })))
  : null
import { Lend, LendDetails } from './components/Lend'
import { HeroMetrics } from './components/Metrics'
import { Magnetic } from './components/Motion'
import { OraclePokeBanner } from './components/OraclePokeBanner'
import { Alert } from './components/Stat'
import { TokenPicker } from './components/TokenPicker'
import { CONFIG_PROBLEM, MARKETS, PAWN, PAWN_STAKING, USE_MOCK, type MarketId } from './config/markets'
import { addressUrl } from './config/chain'
import { MarketScope, useMarkets } from './data/ProtocolProvider'
import { EASE_OUT, gsap, tabTransition, useGSAP } from './lib/motion'

type Page = 'home' | 'borrow' | 'lend' | 'dashboard' | 'leaderboard' | 'docs' | 'nft-loans'
const PAGES: Page[] = ['home', 'borrow', 'lend', 'dashboard', 'leaderboard', 'docs', ...(NFT_LOANS_ENABLED ? (['nft-loans'] as Page[]) : [])]
/** Header and bottom navigation. Markets/Token/Stake/Security are sections of the front page; Dashboard and Docs are pages. */
const LINKS: { id: string; label: string; icon: LucideIcon }[] = [
  { id: 'markets', label: 'Markets', icon: Store },
  ...(NFT_LOANS_ENABLED ? [{ id: 'nft-loans', label: 'NFT loans', icon: Gem }] : []),
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'leaderboard', label: 'Points', icon: Trophy },
  { id: 'stake', label: 'Stake', icon: Coins },
  { id: 'token', label: 'Token', icon: CircleDollarSign },
  { id: 'security', label: 'Security', icon: ShieldCheck },
  { id: 'docs', label: 'Docs', icon: BookOpen },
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
  const marketsLoading = markets.some((m) => m.loading && !m.snapshot)
  const root = useRef<HTMLDivElement>(null)
  /** A front-page section waiting for first market data, so the layout stops changing before the jump. */
  const pendingSection = useRef<string | null>(null)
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
    pendingSection.current = null
    if (page === 'docs') {
      // A docs section scrolls to itself.
      if (part === 'docs') window.scrollTo(0, 0)
      return
    }
    if (page === 'dashboard' || page === 'leaderboard' || page === 'nft-loans') {
      window.scrollTo(0, 0)
      return
    }
    const ticket = document.getElementById('ticket')
    if (page === 'home') {
      const place = part && SECTIONS.includes(part) ? document.getElementById(part) : null
      if (!place) window.scrollTo(0, 0)
      else {
        // The borrow form and market cards grow when the first market data arrives.
        // Start the scroll now, then align again when that data is in.
        if (marketsLoading) pendingSection.current = part ?? null
        place.scrollIntoView()
      }
    } else if (ticket) {
      const { top } = ticket.getBoundingClientRect()
      if (top < 0 || top > window.innerHeight * 0.7) ticket.scrollIntoView()
    }
  }, [page, part, visits])

  useEffect(() => {
    const target = pendingSection.current
    if (marketsLoading || !target) return
    pendingSection.current = null
    document.getElementById(target)?.scrollIntoView()
  }, [marketsLoading])

  // One authored GSAP moment: the pawn shine draws and the hero settles into place.
  // GSAP only runs when the visitor has not asked for reduced motion; the default CSS is fully visible.
  useGSAP(() => {
    const mm = gsap.matchMedia()
    mm.add(
      '(prefers-reduced-motion: no-preference)',
      () => {
        const scope = root.current
        if (!scope) return
        const shine = scope.querySelector<SVGPathElement>('.site-head .brand-mark .shine')
        const timeline = gsap.timeline({
          defaults: { ease: 'power3.out', duration: 0.55, clearProps: 'transform,opacity,visibility' },
        })

        timeline
          .from('.site-head .brand', { y: -8, autoAlpha: 0, duration: 0.45 }, 0)
          .from('.site-head nav a', { y: -5, autoAlpha: 0, duration: 0.3, stagger: 0.03 }, 0.08)

        if (shine) {
          gsap.set(shine, { strokeDasharray: 180, strokeDashoffset: 180 })
          timeline.to(shine, { strokeDashoffset: 0, duration: 0.8, ease: 'power2.inOut' }, 0.15)
        }

        const hero = scope.querySelector<HTMLElement>('.top')
        if (hero && !hero.hidden) {
          timeline
            .from('.top .ticket', { y: 26, autoAlpha: 0, duration: 0.75 }, 0.2)
            .from('.top .hero-copy h1', { y: 24, autoAlpha: 0, duration: 0.7 }, 0.12)
            .from('.top .hero-copy > p', { y: 14, autoAlpha: 0, duration: 0.5 }, 0.26)
            .from('.top .hero-cta', { y: 12, autoAlpha: 0, duration: 0.5 }, 0.36)
            .from('.top .hero-metrics dl > div', { y: 14, autoAlpha: 0, duration: 0.45, stagger: 0.07 }, 0.42)
            .from('.top .hero-metrics .metrics-note', { autoAlpha: 0, duration: 0.4 }, 0.58)
            .from(
              '.top .hero-form > .fine, .top .hero-form > .details, .top .hero-form > .demo',
              { y: 10, autoAlpha: 0, duration: 0.45, stagger: 0.05 },
              0.52,
            )
        }
      },
      root.current ?? undefined,
    )
    return () => mm.revert()
  }, { scope: root })

  const front = page === 'home' || page === 'borrow' || page === 'lend'
  const lending = page === 'lend'
  const { snapshot, loading, error, stale } = markets.find((m) => m.market.id === marketId)!

  const owes = !!snapshot?.user && snapshot.user.debt > 0n
  const currentLink = page === 'dashboard' || page === 'leaderboard' || page === 'docs' || page === 'nft-loans' ? page : part
  // All front-page views (hero, borrow, lend) belong to Markets until a section is chosen.
  const navActive = LINKS.some((l) => l.id === currentLink) ? currentLink : front ? 'markets' : currentLink

  return (
    <div ref={root}>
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
          <nav className="head-nav" aria-label="Main">
            {LINKS.map((l) => (
              <a key={l.id} href={`#${l.id}`} aria-current={l.id === navActive ? 'page' : undefined}>
                {l.id === navActive && (
                  <m.span layoutId="nav-marker" className="nav-marker" aria-hidden="true" transition={tabTransition} />
                )}
                {l.label}
              </a>
            ))}
          </nav>
          {/* The chain part only shows on a wrong network, where it is the only way to switch or disconnect. */}
          <ConnectButton chainStatus="full" showBalance={false} accountStatus="address" />
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        <div className="wide">
          <OraclePokeBanner />
        </div>
        {/* The ticket stays mounted, so changing page or token never loses a pending transaction. */}
        <div className="top" hidden={!front}>
          <div className="wide hero">
            <div className="hero-copy">
              <h1>Borrow ETH against your NFTs. Lend ETH and earn.</h1>
              <p>
                Get ETH for the tokens behind your WIRED, QUOTRON and SIPHON NFTs, without selling them — or deposit
                the NFT itself in NFT loans and get the exact same piece back when you repay. Or supply ETH to a pool
                and earn the interest borrowers pay.
              </p>
              <div className="hero-cta">
                <Magnetic>
                  <m.a className="btn" href={`#borrow/${marketId}`} whileTap={{ scale: 0.98 }}>
                    Borrow ETH <ArrowRight size={16} aria-hidden="true" />
                  </m.a>
                </Magnetic>
                <Magnetic>
                  <m.a className="btn btn-quiet" href={`#lend/${marketId}`} whileTap={{ scale: 0.98 }}>
                    Lend ETH <ArrowRight size={16} aria-hidden="true" />
                  </m.a>
                </Magnetic>
              </div>
              <HeroMetrics />
            </div>
            <div className="hero-form">
              <section
                className="ticket" id="ticket" aria-label={lending ? 'Lend' : 'Borrow'} aria-describedby="hero-metrics-note"
              >
                <nav className="tabs ticket-tabs" aria-label="Borrow or lend">
                  <a href={`#borrow/${marketId}`} aria-current={!lending ? 'page' : undefined}>
                    {!lending && (
                      <m.span layoutId="ticket-tab" className="tab-indicator" aria-hidden="true" transition={tabTransition} />
                    )}
                    {owes ? 'Your loan' : 'Borrow'}
                  </a>
                  <a href={`#lend/${marketId}`} aria-current={lending ? 'page' : undefined}>
                    {lending && (
                      <m.span layoutId="ticket-tab" className="tab-indicator" aria-hidden="true" transition={tabTransition} />
                    )}
                    Lend
                  </a>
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
              </section>
              <MarketScope id={marketId}>
                {lending ? <LendDetails /> : <BorrowDetails />}
                {USE_MOCK && <DemoControls />}
              </MarketScope>
            </div>
          </div>
        </div>

        {front ? (
          <Home />
        ) : page === 'nft-loans' && NFT_LOANS_ENABLED ? (
          <m.div
            key="nft-loans"
            className="page-enter"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3, ease: EASE_OUT }}
          >
            <Suspense fallback={<div className="loading">Loading…</div>}>
              {NftLoans && <NftLoans collectionId={NFT_COLLECTIONS.find((c) => c.id === part)?.id as NftCollectionId | undefined} />}
            </Suspense>
          </m.div>
        ) : page === 'leaderboard' ? (
          <m.div
            key="leaderboard"
            className="page-enter"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3, ease: EASE_OUT }}
          >
            <Leaderboard />
          </m.div>
        ) : page === 'dashboard' ? (
          <m.div
            key="dashboard"
            className="page-enter"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3, ease: EASE_OUT }}
          >
            <Dashboard />
          </m.div>
        ) : (
          <m.div
            key="docs"
            className="page-enter"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3, ease: EASE_OUT }}
          >
            <div className="wide">
              <Docs section={part === 'docs' ? undefined : part} />
            </div>
          </m.div>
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
            <a className="footer-external" href="https://github.com/Hoouth33/Ink-" target="_blank" rel="noreferrer">
              GitHub <ArrowUpRight size={14} aria-hidden="true" />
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
              {MARKETS.map(({ id, symbol, token, contracts, liquidator }) => (
                <div key={id}>
                  <dt>{symbol}</dt>
                  <dd>
                    <a href={addressUrl(token)} target="_blank" rel="noreferrer" aria-label={`${symbol} token`}>Token</a>
                    {contracts && (
                      <>
                        <a href={addressUrl(contracts.pool)} target="_blank" rel="noreferrer" aria-label={`${symbol} pool`}>Pool</a>
                        <a href={addressUrl(contracts.vault)} target="_blank" rel="noreferrer" aria-label={`${symbol} vault`}>Vault</a>
                        <a href={addressUrl(contracts.oracle)} target="_blank" rel="noreferrer" aria-label={`${symbol} prices`}>Prices</a>
                        {liquidator && (
                          <a href={addressUrl(liquidator)} target="_blank" rel="noreferrer" aria-label={`${symbol} liquidator`}>Liquidator</a>
                        )}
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

      {/* Phones and tablets: the main links move to a floating bottom dock. */}
      <m.nav
        className="bottom-nav"
        style={{ gridTemplateColumns: `repeat(${LINKS.length}, minmax(0, 1fr))` }}
        aria-label="Main"
        initial={{ opacity: 0, y: 18 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, ease: EASE_OUT, delay: 0.15 }}
      >
        {LINKS.map(({ id, label, icon: Icon }) => {
          const active = id === navActive
          return (
            <m.a
              key={id}
              href={`#${id}`}
              className="bottom-nav-link"
              aria-current={active ? 'page' : undefined}
              whileTap={{ scale: 0.94 }}
            >
              {active && (
                <m.span
                  layoutId="bottom-nav-active"
                  className="bottom-nav-indicator"
                  aria-hidden="true"
                  transition={tabTransition}
                />
              )}
              <Icon size={19} aria-hidden="true" />
              <span>{label}</span>
            </m.a>
          )
        })}
      </m.nav>
    </div>
  )
}
