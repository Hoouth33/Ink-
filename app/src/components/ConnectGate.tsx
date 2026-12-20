import { ConnectButton } from '@rainbow-me/rainbowkit'
import type { ReactNode } from 'react'
import { useSwitchChain } from 'wagmi'
import { ink } from '../config/chain'
import { useProtocol } from '../data/ProtocolProvider'

/** Renders children only with a connected wallet on Ink (always in mock mode). */
export function ConnectGate({ children }: { children: ReactNode }) {
  const { snapshot, wrongChain } = useProtocol()
  const { switchChain, isPending } = useSwitchChain()
  if (wrongChain)
    return (
      <div className="gate">
        <p>Your wallet is on another network. Inkwell runs on Ink.</p>
        <button className="btn" disabled={isPending} onClick={() => switchChain({ chainId: ink.id })}>
          Switch to Ink
        </button>
      </div>
    )
  if (!snapshot?.user)
    return (
      <div className="gate">
        <p>Connect a wallet to see your position.</p>
        <ConnectButton />
      </div>
    )
  return <>{children}</>
}
