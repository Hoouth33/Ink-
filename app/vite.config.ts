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
    // QUOTRON and SIPHON are optional, but each is all or nothing.
    for (const prefix of ['VITE_QUOTRON_', 'VITE_SIPHON_']) {
      const market = [`${prefix}POOL`, `${prefix}VAULT`, `${prefix}ORACLE`]
      if (market.some((k) => env[k]?.trim())) names.push(...market)
    }
    // NFT loan markets are optional and off unless configured, but each is all or nothing.
    for (const prefix of ['VITE_NFT_WIRED_', 'VITE_NFT_QUOTRON_', 'VITE_NFT_SIPHON_']) {
      const market = [`${prefix}POOL`, `${prefix}VAULT`]
      if (market.some((k) => env[k]?.trim())) names.push(...market)
    }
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
