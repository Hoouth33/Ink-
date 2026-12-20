import { createContext, useContext, type ReactNode } from 'react'
import { USE_MOCK } from '../config/addresses'
import { useChainProtocol } from './chain'
import { useMockProtocol } from './mock'
import type { Protocol } from './types'

const Ctx = createContext<Protocol | null>(null)

function MockProvider({ children }: { children: ReactNode }) {
  return <Ctx.Provider value={useMockProtocol()}>{children}</Ctx.Provider>
}

function ChainProvider({ children }: { children: ReactNode }) {
  return <Ctx.Provider value={useChainProtocol()}>{children}</Ctx.Provider>
}

/** Picks the data layer once, at build time: mock when contract addresses are missing. */
export function ProtocolProvider({ children }: { children: ReactNode }) {
  return USE_MOCK ? <MockProvider>{children}</MockProvider> : <ChainProvider>{children}</ChainProvider>
}

export function useProtocol(): Protocol {
  const p = useContext(Ctx)
  if (!p) throw new Error('useProtocol must be used inside <ProtocolProvider>')
  return p
}
