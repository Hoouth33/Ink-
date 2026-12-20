/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_POOL?: string
  readonly VITE_VAULT?: string
  readonly VITE_ORACLE?: string
  readonly VITE_RPC_URL?: string
  readonly VITE_WALLETCONNECT_PROJECT_ID?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
