import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { isAddress } from 'viem'

/** A build without the contract addresses would publish the demo as if it were the real app. */
const requireAddresses: Plugin = {
  name: 'require-addresses',
  apply: 'build',
  configResolved({ env, logger }) {
    if (env.VITE_DEMO === '1') return
    const names = ['VITE_POOL', 'VITE_VAULT', 'VITE_ORACLE']
    const quotron = ['VITE_QUOTRON_POOL', 'VITE_QUOTRON_VAULT', 'VITE_QUOTRON_ORACLE']
    // QUOTRON is optional, but all or nothing.
    if (quotron.some((k) => env[k]?.trim())) names.push(...quotron)
    const bad = names.filter((k) => !isAddress(env[k]?.trim() ?? '', { strict: false }))
    if (bad.length > 0) throw new Error(`${bad.join(', ')} must be set to an address. For a demo build, set VITE_DEMO=1.`)
    if (!env.VITE_WALLETCONNECT_PROJECT_ID)
      logger.warn('VITE_WALLETCONNECT_PROJECT_ID is not set: most people on phones will not be able to connect.')
  },
}

// `base: './'` keeps asset paths relative, so `dist/` works from any static host or sub-path.
export default defineConfig({
  plugins: [react(), requireAddresses],
  base: './',
  // wagmi + RainbowKit make one ~850 kB chunk (~265 kB gzip); fine for this app.
  build: { chunkSizeWarningLimit: 1000 },
})
