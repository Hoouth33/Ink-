import '@rainbow-me/rainbowkit/styles.css'
import '@fontsource-variable/ibm-plex-sans'
import './styles.css'
import { darkTheme, lightTheme, RainbowKitProvider } from '@rainbow-me/rainbowkit'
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
const walletTheme = {
  lightMode: lightTheme({ accentColor: '#0c0f12', borderRadius: 'small' }),
  darkMode: darkTheme({ accentColor: '#eceff1', accentColorForeground: '#0d0f11', borderRadius: 'small' }),
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <RainbowKitProvider initialChain={ink} theme={walletTheme}>
          <ProtocolProvider>
            <App />
          </ProtocolProvider>
        </RainbowKitProvider>
      </QueryClientProvider>
    </WagmiProvider>
    </ErrorBoundary>
  </StrictMode>,
)
