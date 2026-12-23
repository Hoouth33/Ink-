import { ConnectButton } from '@rainbow-me/rainbowkit'
import { useEffect, useState } from 'react'
import { Borrow } from './components/Borrow'
import { DemoControls } from './components/DemoControls'
import { Home } from './components/Home'
import { Lend } from './components/Lend'
import { Risks } from './components/Risks'
import { Alert } from './components/Stat'
import { CONFIG_PROBLEM, CONTRACTS, WIRED } from './config/addresses'
import { addressUrl } from './config/chain'
import { useProtocol } from './data/ProtocolProvider'

type Page = 'home' | 'borrow' | 'lend' | 'risks'
const PAGES: { id: Page; label: string }[] = [
  { id: 'home', label: 'Home' },
  { id: 'borrow', label: 'Borrow' },
  { id: 'lend', label: 'Lend' },
  { id: 'risks', label: 'Risks' },
]

function pageFromHash(): Page {
  return PAGES.find((p) => window.location.hash === `#${p.id}`)?.id ?? 'home'
}

export default function App() {
  const { mode, snapshot, loading, error, stale } = useProtocol()
  const [page, setPage] = useState<Page>(pageFromHash)

  useEffect(() => {
    const onHash = () => {
      setPage(pageFromHash())
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  return (
    <div className="app">
      <header className="header">
        <a className="brand" href="#home">
          <svg viewBox="0 0 32 32" width="28" height="28" aria-hidden>
            <path d="M16 4c-4.5 6.5-8 10.5-8 14.5a8 8 0 0 0 16 0C24 14.5 20.5 10.5 16 4z" fill="currentColor" />
          </svg>
          <span>Inkwell</span>
          {mode === 'mock' && <span className="pill pill-demo">Demo</span>}
        </a>
        <ConnectButton chainStatus="icon" showBalance={false} accountStatus={{ smallScreen: 'avatar', largeScreen: 'address' }} />
      </header>

      <nav className="tabs">
        {PAGES.map((p) => (
          <a key={p.id} href={`#${p.id}`} aria-current={page === p.id ? 'page' : undefined} className={page === p.id ? 'on' : ''}>
            {p.label}
          </a>
        ))}
      </nav>

      <main>
        {CONFIG_PROBLEM && <Alert kind="err" title="Configuration problem">{CONFIG_PROBLEM}</Alert>}
        {mode === 'mock' && (
          <p className="notice notice-demo">
            <strong>Demo.</strong> Inkwell is not live yet. Try everything: the numbers are made up and no real money moves.
          </p>
        )}
        {mode !== 'mock' && page !== 'home' && page !== 'risks' && (
          <p className="notice">
            <strong>New and not audited.</strong> Only use what you can afford to lose.
          </p>
        )}
        {error && <Alert kind="err" title="Something is wrong">{error}</Alert>}
        {stale && (
          <Alert kind="warn" title="Connection problem">
            The numbers below may be out of date. Retrying every few seconds.
          </Alert>
        )}
        {page === 'home' && <Home />}
        {loading && !snapshot && page !== 'home' && page !== 'risks' && <div className="card loading">Loading…</div>}
        {/* Both forms stay mounted, so changing page never loses a pending transaction. */}
        {snapshot && (
          <>
            <div hidden={page !== 'borrow'}>
              <Borrow />
            </div>
            <div hidden={page !== 'lend'}>
              <Lend />
            </div>
          </>
        )}
        {page === 'risks' && <Risks />}
        {mode === 'mock' && page !== 'home' && page !== 'risks' && <DemoControls />}
      </main>

      <footer className="footer">
        <span>Runs on the Ink network. New and not audited: use at your own risk.</span>
        <span className="footer-links">
          <a href={addressUrl(WIRED)} target="_blank" rel="noreferrer">WIRED</a>
          {CONTRACTS && (
            <>
              <a href={addressUrl(CONTRACTS.pool)} target="_blank" rel="noreferrer">Pool</a>
              <a href={addressUrl(CONTRACTS.vault)} target="_blank" rel="noreferrer">Vault</a>
              <a href={addressUrl(CONTRACTS.oracle)} target="_blank" rel="noreferrer">Oracle</a>
            </>
          )}
        </span>
      </footer>
    </div>
  )
}
