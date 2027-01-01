/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_POOL?: string
  readonly VITE_VAULT?: string
  readonly VITE_ORACLE?: string
  readonly VITE_QUOTRON_POOL?: string
  readonly VITE_QUOTRON_VAULT?: string
  readonly VITE_QUOTRON_ORACLE?: string
  readonly VITE_SIPHON_POOL?: string
  readonly VITE_SIPHON_VAULT?: string
  readonly VITE_SIPHON_ORACLE?: string
  readonly VITE_PAWN_STAKING?: string
  readonly VITE_PAWN_DRIP?: string
  readonly VITE_PAWN_DRIP_ALLOCATIONS_URL?: string
  readonly VITE_NFT_WIRED_POOL?: string
  readonly VITE_NFT_WIRED_VAULT?: string
  readonly VITE_NFT_QUOTRON_POOL?: string
  readonly VITE_NFT_QUOTRON_VAULT?: string
  readonly VITE_NFT_SIPHON_POOL?: string
  readonly VITE_NFT_SIPHON_VAULT?: string
  readonly VITE_RPC_URL?: string
  readonly VITE_WALLETCONNECT_PROJECT_ID?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
