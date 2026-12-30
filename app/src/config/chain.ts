import { defineChain } from 'viem'
import { ink as viemInk } from 'viem/chains'

const rpcOverride = import.meta.env.VITE_RPC_URL?.trim()

/**
 * Ink RPC endpoints, in order. A VITE_RPC_URL override is used on its own; otherwise the
 * gel endpoint is primary and the qnd endpoint is the fallback if gel stops answering.
 */
export const RPC_URLS: string[] = rpcOverride
  ? [rpcOverride]
  : ['https://rpc-gel.inkonchain.com', 'https://rpc-qnd.inkonchain.com']
export const RPC_URL = RPC_URLS[0]
export const EXPLORER_URL = 'https://explorer.inkonchain.com'

/** Ink mainnet (57073) with our RPCs pinned. Multicall3 and the explorer come from viem's definition. */
export const ink = defineChain({
  ...viemInk,
  rpcUrls: { default: { http: RPC_URLS } },
})

export const txUrl = (hash: string) => `${EXPLORER_URL}/tx/${hash}`
export const addressUrl = (address: string) => `${EXPLORER_URL}/address/${address}`
