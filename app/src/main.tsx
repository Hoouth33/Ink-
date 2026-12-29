import '@rainbow-me/rainbowkit/styles.css'
import '@fontsource-variable/inter/wght.css'
import './styles.css'
import { darkTheme, RainbowKitProvider } from '@rainbow-me/rainbowkit'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { WagmiProvider } from 'wagmi'
import App from './App'
import { ink } from './config/chain'
import { wagmiConfig } from './config/wagmi'
import { ErrorBoundary } from './components/ErrorBoundary'
import { ProtocolProvider } from './data/ProtocolProvider'

const queryClient = new QueryClient()
const walletTheme = darkTheme({ accentColor: '#2f4bff', accentColorForeground: '#ffffff', borderRadius: 'medium' })
walletTheme.fonts.body = "'Inter Variable', system-ui, sans-serif"

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <RainbowKitProvider initialChain={ink} theme={walletTheme} locale="en-US">
          <ProtocolProvider>
            <App />
          </ProtocolProvider>
        </RainbowKitProvider>
      </QueryClientProvider>
    </WagmiProvider>
    </ErrorBoundary>
  </StrictMode>,
)
