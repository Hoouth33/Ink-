import '@rainbow-me/rainbowkit/styles.css'
import '@fontsource-variable/bricolage-grotesque'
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

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <RainbowKitProvider initialChain={ink} theme={darkTheme({ accentColor: '#8b7cf6', borderRadius: 'medium' })}>
          <ProtocolProvider>
            <App />
          </ProtocolProvider>
        </RainbowKitProvider>
      </QueryClientProvider>
    </WagmiProvider>
    </ErrorBoundary>
  </StrictMode>,
)
