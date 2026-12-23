import { useConnectModal } from '@rainbow-me/rainbowkit'
import type { ReactNode } from 'react'
import { useSwitchChain } from 'wagmi'
import { ink } from '../config/chain'
import { useProtocol } from '../data/ProtocolProvider'

/** The main button of a form. Until the wallet is ready it becomes the step that makes it ready. */
export function WalletButton({ children, disabled, onClick }: { children: ReactNode; disabled?: boolean; onClick: () => void }) {
  const { account, wrongChain, refresh } = useProtocol()
  const { openConnectModal } = useConnectModal()
  const { switchChain, isPending } = useSwitchChain()
  if (wrongChain)
    return (
      <button className="btn btn-block" disabled={isPending} onClick={() => switchChain({ chainId: ink.id })}>
        Switch to the Ink network
      </button>
    )
  if (account === 'disconnected')
    return (
      <button className="btn btn-block" onClick={openConnectModal}>
        Connect wallet to continue
      </button>
    )
  if (account === 'loading')
    return (
      <button className="btn btn-block" disabled>
        Loading your wallet…
      </button>
    )
  if (account === 'error')
    return (
      <button className="btn btn-block" onClick={refresh}>
        Could not read your wallet. Try again
      </button>
    )
  return (
    <button className="btn btn-block" disabled={disabled} onClick={onClick}>
      {children}
    </button>
  )
}
