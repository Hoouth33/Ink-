import { getAddress, isAddress, type Address } from 'viem'

/** Fixed Ink mainnet addresses, from contracts/src/libraries/InkAddresses.sol. */
export const WIRED: Address = '0xC7d264d906B488ef6660005af5450c979F58006c'
export const WETH: Address = '0x4200000000000000000000000000000000000006'
export const WIRED_COLLECTION: Address = '0x7c701C0148E0e965065AA05E008AC9341E6eFC6c'

function readAddress(name: string, raw: string | undefined): Address | undefined {
  const value = raw?.trim()
  if (!value) return undefined
  if (!isAddress(value, { strict: false })) {
    console.warn(`[inkvault] ${name}="${value}" is not a valid address; ignoring it.`)
    return undefined
  }
  return getAddress(value)
}

/** InkVault contracts, filled from env at build time. */
export const POOL = readAddress('VITE_POOL', import.meta.env.VITE_POOL)
export const VAULT = readAddress('VITE_VAULT', import.meta.env.VITE_VAULT)
export const ORACLE = readAddress('VITE_ORACLE', import.meta.env.VITE_ORACLE)

const RAW = [import.meta.env.VITE_POOL, import.meta.env.VITE_VAULT, import.meta.env.VITE_ORACLE]
const configured = [POOL, VAULT, ORACLE].every(Boolean)

/** With no (or invalid) contract addresses the app runs entirely on the in-browser mock layer. */
export const USE_MOCK = !configured

/** Set when addresses were given but some are missing or invalid, so a bad configuration is obvious. */
export const CONFIG_PROBLEM =
  !configured && RAW.some((v) => v?.trim())
    ? 'VITE_POOL, VITE_VAULT and VITE_ORACLE must all be valid addresses. Running on mock data.'
    : undefined

export type ContractAddresses = { pool: Address; vault: Address; oracle: Address; wired: Address }

export const CONTRACTS: ContractAddresses | undefined = USE_MOCK
  ? undefined
  : { pool: POOL!, vault: VAULT!, oracle: ORACLE!, wired: WIRED }
