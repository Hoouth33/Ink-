import { ConnectButton } from '@rainbow-me/rainbowkit'
import { useEffect, useState } from 'react'
import { Borrow } from './components/Borrow'
import { DemoControls } from './components/DemoControls'
import { Lend } from './components/Lend'
import { Alert } from './components/Stat'
import { CONFIG_PROBLEM, CONTRACTS, WIRED } from './config/addresses'
import { addressUrl } from './config/chain'
import { useProtocol } from './data/ProtocolProvider'

type Page = 'lend' | 'borrow'

function pageFromHash(): Page {
  return window.location.hash === '#lend' ? 'lend' : 'borrow'
}

export default function App() {
  const { mode, snapshot, loading, error } = useProtocol()
  const [page, setPage] = useState<Page>(pageFromHash)

  useEffect(() => {
    const onHash = () => setPage(pageFromHash())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <svg viewBox="0 0 32 32" width="28" height="28" aria-hidden>
            <path d="M16 4c-4.5 6.5-8 10.5-8 14.5a8 8 0 0 0 16 0C24 14.5 20.5 10.5 16 4z" fill="currentColor" />
          </svg>
          <span>Inkwell</span>
          {mode === 'mock' && <span className="pill pill-demo">Demo data</span>}
        </div>
        <ConnectButton chainStatus="icon" showBalance={false} accountStatus={{ smallScreen: 'avatar', largeScreen: 'address' }} />
      </header>

      <nav className="tabs" role="tablist">
        {(['borrow', 'lend'] as Page[]).map((p) => (
          <a key={p} href={`#${p}`} role="tab" aria-selected={page === p} className={page === p ? 'on' : ''}>
            {p === 'borrow' ? 'Borrow' : 'Lend'}
          </a>
        ))}
      </nav>

      <main>
        {CONFIG_PROBLEM && <Alert kind="err" title="Configuration problem">{CONFIG_PROBLEM}</Alert>}
        {mode === 'mock' && (
          <Alert kind="info" title="Demo mode">
            No contract addresses are configured, so everything here is simulated in your browser. No transaction is
            sent and nothing is on chain.
          </Alert>
        )}
        <Alert kind="warn" title="Unaudited beta">
          These contracts have not been audited. Only deposit what you can afford to lose.
        </Alert>
        {error && <Alert kind="err" title="Could not load protocol data">{error}</Alert>}
        {loading && !snapshot && <div className="card loading">Loading protocol data…</div>}
        {snapshot && (page === 'lend' ? <Lend /> : <Borrow />)}
        {mode === 'mock' && <DemoControls />}
      </main>

      <footer className="footer">
        <span>Ink mainnet · Unaudited beta with small caps and a borrower whitelist. Use at your own risk.</span>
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
