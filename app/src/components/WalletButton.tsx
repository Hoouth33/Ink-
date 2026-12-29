import { useConnectModal } from '@rainbow-me/rainbowkit'
import { useState, type ReactNode } from 'react'
import { useProtocol } from '../data/ProtocolProvider'
import { runWalletOperation, useWalletBusy } from '../lib/walletOperation'
import { BusyButton } from './BusyButton'
import { SwitchNetworkButton } from './SwitchNetworkButton'

/** The main button of a form. Until the wallet is ready it becomes the step that makes it ready. */
export function WalletButton({ children, disabled, pending, onClick }: {
  children: ReactNode; disabled?: boolean; pending?: boolean; onClick: () => void
}) {
  const { account, wrongChain, refresh } = useProtocol()
  const { openConnectModal } = useConnectModal()
  const busy = useWalletBusy()
  const [refreshing, setRefreshing] = useState(false)
  if (pending) return <BusyButton className="btn btn-block" pending pendingLabel="Transaction in progress…">{children}</BusyButton>
  if (wrongChain)
    return <SwitchNetworkButton className="btn btn-block" />
  if (account === 'disconnected')
    return (
      <button type="button" className="btn btn-block" disabled={busy} onClick={openConnectModal}>
        Connect wallet to continue
      </button>
    )
  if (account === 'loading')
    return <BusyButton className="btn btn-block" pending pendingLabel="Loading your wallet…" />
  if (account === 'error')
    return (
      <BusyButton className="btn btn-block" disabled={busy} pending={refreshing} pendingLabel="Refreshing wallet…" onClick={() => {
        void runWalletOperation(async () => {
          setRefreshing(true)
          try { await refresh() } catch { /* Keep the retry button available. */ } finally { setRefreshing(false) }
        })
      }}>
        Could not read your wallet. Try again
      </BusyButton>
    )
  return (
    <BusyButton className="btn btn-block" disabled={disabled || busy} onClick={onClick}>
      {children}
    </BusyButton>
  )
}
