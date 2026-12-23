import { ConnectButton } from '@rainbow-me/rainbowkit'
import type { ReactNode } from 'react'
import { useSwitchChain } from 'wagmi'
import { ink } from '../config/chain'
import { useProtocol } from '../data/ProtocolProvider'

/** Renders children only with a connected wallet on Ink (always in mock mode). */
export function ConnectGate({ children }: { children: ReactNode }) {
  const { snapshot, wrongChain, account, refresh } = useProtocol()
  const { switchChain, isPending } = useSwitchChain()
  if (wrongChain)
    return (
      <div className="gate">
        <p>Your wallet is on another network. Inkwell works on the Ink network.</p>
        <button className="btn" disabled={isPending} onClick={() => switchChain({ chainId: ink.id })}>
          Switch to Ink
        </button>
      </div>
    )
  if (account === 'loading') return <div className="gate">Loading your position…</div>
  if (account === 'error')
    return (
      <div className="gate">
        <p>Could not load your position from Ink. Your funds are not affected.</p>
        <button className="btn" onClick={refresh}>
          Try again
        </button>
      </div>
    )
  if (!snapshot?.user)
    return (
      <div className="gate">
        <p>Connect your wallet to start. Nothing moves without your approval.</p>
        <ConnectButton />
        <a href="#home">New here? See how it works</a>
      </div>
    )
  return <>{children}</>
}
