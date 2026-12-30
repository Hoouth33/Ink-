import { connectorsForWallets } from '@rainbow-me/rainbowkit'
import {
  coinbaseWallet,
  injectedWallet,
  metaMaskWallet,
  rabbyWallet,
  walletConnectWallet,
} from '@rainbow-me/rainbowkit/wallets'
import { isAddressEqual, type Address, type Hash } from 'viem'
import { createConfig, fallback, http } from 'wagmi'
import { getAccount, getPublicClient } from 'wagmi/actions'
import { ink, RPC_URLS } from './chain'

const projectId = import.meta.env.VITE_WALLETCONNECT_PROJECT_ID?.trim() ?? ''

// Without a WalletConnect project id we only offer browser-extension wallets.
const wallets = projectId
  ? [injectedWallet, metaMaskWallet, rabbyWallet, coinbaseWallet, walletConnectWallet]
  : [injectedWallet, rabbyWallet]

const connectors = connectorsForWallets([{ groupName: 'Wallets', wallets }], {
  appName: 'Inkpawn',
  // RainbowKit requires a value even when no WalletConnect-based wallet is listed.
  projectId: projectId || 'inkvault-no-walletconnect',
})

export const wagmiConfig = createConfig({
  chains: [ink],
  connectors,
  // Primary RPC first, reserve endpoint behind it (a VITE_RPC_URL override stands alone).
  transports: { [ink.id]: fallback(RPC_URLS.map((url) => http(url, { batch: true }))) },
})

/** Never continue a multi-step flow with a different wallet or network. */
export function requireInkWallet(expected: Address) {
  const { address, chainId, isConnected } = getAccount(wagmiConfig)
  if (!isConnected || !address || !isAddressEqual(address, expected))
    throw new Error('The connected wallet changed. Reconnect the original wallet to continue.')
  if (chainId !== ink.id) throw new Error('Switch to Ink before submitting this transaction.')
}

export class ConfirmationUnknown extends Error {
  constructor() {
    super('Check the transaction on Ink Explorer before trying again. It may still confirm.')
  }
}

export async function waitForInkTransaction(hash: Hash): Promise<Hash> {
  let replaced = false
  const receipt = await getPublicClient(wagmiConfig, { chainId: ink.id }).waitForTransactionReceipt({
    hash,
    timeout: 120_000,
    // A repriced transaction still executes the original call.
    onReplaced: ({ reason }) => { replaced = reason !== 'repriced' },
  }).catch(() => { throw new ConfirmationUnknown() })
  if (replaced) throw new Error('The transaction was cancelled or replaced in your wallet.')
  if (receipt.status !== 'success') throw new Error('The transaction was mined but reverted.')
  return receipt.transactionHash
}

declare module 'wagmi' {
  interface Register {
    config: typeof wagmiConfig
  }
}
