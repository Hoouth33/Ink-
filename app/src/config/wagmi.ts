import { connectorsForWallets } from '@rainbow-me/rainbowkit'
import {
  coinbaseWallet,
  injectedWallet,
  metaMaskWallet,
  rabbyWallet,
  walletConnectWallet,
} from '@rainbow-me/rainbowkit/wallets'
import { createConfig, http } from 'wagmi'
import { ink, RPC_URL } from './chain'

const projectId = import.meta.env.VITE_WALLETCONNECT_PROJECT_ID?.trim() ?? ''

// Without a WalletConnect project id we only offer browser-extension wallets.
const wallets = projectId
  ? [injectedWallet, metaMaskWallet, rabbyWallet, coinbaseWallet, walletConnectWallet]
  : [injectedWallet, rabbyWallet]

const connectors = connectorsForWallets([{ groupName: 'Wallets', wallets }], {
  appName: 'InkVault',
  // RainbowKit requires a value even when no WalletConnect-based wallet is listed.
  projectId: projectId || 'inkvault-no-walletconnect',
})

export const wagmiConfig = createConfig({
  chains: [ink],
  connectors,
  transports: { [ink.id]: http(RPC_URL, { batch: true }) },
})

declare module 'wagmi' {
  interface Register {
    config: typeof wagmiConfig
  }
}
