import { defineChain } from 'viem'
import { ink as viemInk } from 'viem/chains'

export const RPC_URL = import.meta.env.VITE_RPC_URL?.trim() || 'https://rpc-gel.inkonchain.com'
export const EXPLORER_URL = 'https://explorer.inkonchain.com'

/** Ink mainnet (57073) with our RPC pinned. Multicall3 and the explorer come from viem's definition. */
export const ink = defineChain({
  ...viemInk,
  rpcUrls: { default: { http: [RPC_URL] } },
})

export const txUrl = (hash: string) => `${EXPLORER_URL}/tx/${hash}`
export const addressUrl = (address: string) => `${EXPLORER_URL}/address/${address}`
