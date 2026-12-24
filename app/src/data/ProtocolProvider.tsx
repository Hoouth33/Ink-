import { createContext, useContext, type ReactNode } from 'react'
import { MARKETS, USE_MOCK, type MarketId } from '../config/markets'
import { useChainProtocol } from './chain'
import { useMockProtocol } from './mock'
import type { Protocol } from './types'

const All = createContext<Protocol[]>([])
const Current = createContext<MarketId>(MARKETS[0].id)

const useOne = USE_MOCK ? useMockProtocol : useChainProtocol

/** Loads every market. The list and the data layer are fixed at build time, so the hook order never changes. */
export function ProtocolProvider({ children }: { children: ReactNode }) {
  return <All.Provider value={MARKETS.map((m) => useOne(m))}>{children}</All.Provider>
}

/** Everything inside works on this market. */
export function MarketScope({ id, children }: { id: MarketId; children: ReactNode }) {
  return <Current.Provider value={id}>{children}</Current.Provider>
}

export const useMarkets = () => useContext(All)

export function useProtocol(): Protocol {
  const id = useContext(Current)
  const p = useContext(All).find((x) => x.market.id === id)
  if (!p) throw new Error('useProtocol must be used inside <ProtocolProvider>')
  return p
}
