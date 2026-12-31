import { defineChain } from 'viem'
import { ink as viemInk } from 'viem/chains'

const rpcOverride = import.meta.env.VITE_RPC_URL?.trim()

/**
 * Ink RPC endpoints, in order. A VITE_RPC_URL override is used on its own; otherwise the
 * qnd endpoint is primary and the gel endpoint is the fallback if qnd stops answering.
 * The first entry is also the RPC wallets are offered when adding Ink, so it stays the
 * fastest healthy endpoint.
 */
export const RPC_URLS: string[] = rpcOverride
  ? [rpcOverride]
  : ['https://rpc-qnd.inkonchain.com', 'https://rpc-gel.inkonchain.com']
export const RPC_URL = RPC_URLS[0]
export const EXPLORER_URL = 'https://explorer.inkonchain.com'

/** Ink mainnet (57073) with our RPCs pinned. Multicall3 and the explorer come from viem's definition. */
export const ink = defineChain({
  ...viemInk,
  rpcUrls: { default: { http: RPC_URLS } },
})

export const txUrl = (hash: string) => `${EXPLORER_URL}/tx/${hash}`
export const addressUrl = (address: string) => `${EXPLORER_URL}/address/${address}`
