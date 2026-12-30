import { getAddress, isAddress, type Address } from 'viem'

/**
 * Literal-NFT collateral loans: deposit the NFT itself, borrow ETH, repay and get the exact
 * same tokenId back. This whole surface is behind build-time configuration: a collection only
 * exists in the app when both its pool and vault addresses are set
 * (VITE_NFT_<COLLECTION>_POOL and VITE_NFT_<COLLECTION>_VAULT). With no such envs the page,
 * the nav link and every reference to it are absent, so the live site is unchanged until the
 * contracts are deployed and the Safe opens a market.
 */

export type NftCollectionId = 'wired' | 'quotron' | 'siphon'

export type NftCollection = {
  id: NftCollectionId
  symbol: string
  /** the ERC-721 collection the NFT lives in */
  collection: Address
  /** the fungible token of the same asset; the oracle prices the NFT from it */
  token: Address
  /** the existing fungible-market oracle the vault reads */
  oracle: Address
  /** on-chain kind enum in InkNftVault: 0 Wired, 1 Quotron, 2 Siphon */
  kind: number
  contracts?: { pool: Address; vault: Address }
}

const problems: string[] = []

function readPair(prefix: string, raw: (string | undefined)[]): { pool: Address; vault: Address } | undefined {
  const values = raw.map((v) => v?.trim() ?? '')
  if (values.every((v) => !v)) return undefined
  if (!values.every((v) => isAddress(v, { strict: false }))) {
    problems.push(`${prefix}POOL and ${prefix}VAULT must both be valid addresses.`)
    return undefined
  }
  const [pool, vault] = values.map((v) => getAddress(v))
  return { pool, vault }
}

const env = import.meta.env

const ALL: NftCollection[] = [
  {
    id: 'wired',
    symbol: 'WIRED',
    collection: '0x7c701C0148E0e965065AA05E008AC9341E6eFC6c',
    token: '0xC7d264d906B488ef6660005af5450c979F58006c',
    oracle: '0x2E0eB27AafC9896fa968a21b616fC8d421317734',
    kind: 0,
    contracts: readPair('VITE_NFT_WIRED_', [env.VITE_NFT_WIRED_POOL, env.VITE_NFT_WIRED_VAULT]),
  },
  {
    id: 'quotron',
    symbol: 'QUOTRON',
    collection: '0x69b56842c64bBEAa58A7B7659761059E34147Be1',
    token: '0xfe858a0Dd13DB45Cc11E89902B44e139865e2012',
    oracle: '0x3C73675e2C5Cbe9681B71699302Fd1865fea191d',
    kind: 1,
    contracts: readPair('VITE_NFT_QUOTRON_', [env.VITE_NFT_QUOTRON_POOL, env.VITE_NFT_QUOTRON_VAULT]),
  },
  {
    id: 'siphon',
    symbol: 'SIPHON',
    collection: '0x14ecc39161A4AC8B33c32952E37629CeE2B8eE19',
    token: '0xECFEF29306BFC7b8d4cE714A289a54f251e06338',
    oracle: '0x436b559C09D62E663879d1Fcf526e195261d4A44',
    kind: 2,
    contracts: readPair('VITE_NFT_SIPHON_', [env.VITE_NFT_SIPHON_POOL, env.VITE_NFT_SIPHON_VAULT]),
  },
]

/** Collections with both addresses configured. Empty means the feature does not exist in this build. */
export const NFT_COLLECTIONS: NftCollection[] = ALL.filter((c) => c.contracts)

/** True only when at least one NFT market is configured; gates the page and its nav link. */
export const NFT_LOANS_ENABLED = NFT_COLLECTIONS.length > 0

/** Set when NFT addresses were given but incomplete or invalid, shown on the NFT page only. */
export const NFT_CONFIG_PROBLEM = problems.length > 0 ? problems.join(' ') : undefined
