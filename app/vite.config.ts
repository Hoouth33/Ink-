import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// `base: './'` keeps asset paths relative, so `dist/` works from any static host or sub-path.
export default defineConfig({
  plugins: [react()],
  base: './',
  // wagmi + RainbowKit make one ~850 kB chunk (~265 kB gzip); fine for this app.
  build: { chunkSizeWarningLimit: 1000 },
})
