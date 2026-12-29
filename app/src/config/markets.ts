import { getAddress, isAddress, type Address } from 'viem'

/** Inkpawn's own token, name Inkpawn, symbol PAWN. */
export const PAWN: Address = '0xf5a34B640d5Ec57B96bf947Fd638899A1256e798'

export type MarketId = 'wired' | 'quotron'
export type MarketContracts = { pool: Address; vault: Address; oracle: Address }

/** A token people can borrow against. Each market is a separate pool: a loss in one never reaches the other. */
export type Market = {
  id: MarketId
  symbol: string
  token: Address
  contracts?: MarketContracts
  /** names used by the collection */
  nft: { one: string; many: string; plain: string; active: string }
  /** risks of this token only, shown before anyone uses it */
  risks: { lend: string; borrow: string }
  /** price in the demo, in ETH */
  demoPrice: number
}

function readContracts(prefix: string, raw: (string | undefined)[]): MarketContracts | undefined {
  const values = raw.map((v) => v?.trim() ?? '')
  if (values.every((v) => !v)) return undefined
  if (!values.every((v) => isAddress(v, { strict: false }))) {
    problems.push(`${prefix}POOL, ${prefix}VAULT and ${prefix}ORACLE must all be valid addresses.`)
    return undefined
  }
  const [pool, vault, oracle] = values.map((v) => getAddress(v))
  return { pool, vault, oracle }
}

const problems: string[] = []
const env = import.meta.env

/**
 * The PAWN staking vault, once it is deployed. Unset means staking is not live: the site shows the
 * tiers as planned and offers no stake transaction, so nobody sends PAWN anywhere by mistake.
 */
function readStaking(raw: string | undefined): Address | undefined {
  const value = raw?.trim() ?? ''
  if (!value) return undefined
  if (!isAddress(value, { strict: false })) {
    problems.push('VITE_PAWN_STAKING must be a valid address.')
    return undefined
  }
  return getAddress(value)
}

export const PAWN_STAKING: Address | undefined = readStaking(env.VITE_PAWN_STAKING)

const ALL: Market[] = [
  {
    id: 'wired',
    symbol: 'WIRED',
    token: '0xC7d264d906B488ef6660005af5450c979F58006c',
    contracts: readContracts('VITE_', [env.VITE_POOL, env.VITE_VAULT, env.VITE_ORACLE]),
    nft: { one: 'WIRED NFT', many: 'WIRED NFTs', plain: 'not activated', active: 'Activated NFTs (the ones that earn)' },
    risks: {
      lend: 'WIRED is an upgradeable contract run by another team, which can replace its rules at any time, and the fee of its market can be raised. That could trap collateral and hurt lenders.',
      borrow: 'WIRED is an upgradeable contract run by another team, which can replace its rules at any time, and the fee of its market can be raised. That could trap your WIRED.',
    },
    demoPrice: 2.35,
  },
  {
    id: 'quotron',
    symbol: 'QUOTRON',
    token: '0xfe858a0Dd13DB45Cc11E89902B44e139865e2012',
    contracts: readContracts('VITE_QUOTRON_', [env.VITE_QUOTRON_POOL, env.VITE_QUOTRON_VAULT, env.VITE_QUOTRON_ORACLE]),
    nft: { one: 'QUOTRONS terminal', many: 'QUOTRONS terminals', plain: 'not hardwired', active: 'Hardwired terminals' },
    risks: {
      lend: 'The team behind QUOTRON can pause the token, and can take all the ETH out of its only market, at any time. The QUOTRON could then not be sold, and lenders could lose their ETH.',
      borrow: 'The team behind QUOTRON can pause the token at any time. While it is paused, you cannot get your QUOTRON back.',
    },
    demoPrice: 2.06,
  },
]

const live = ALL.filter((m) => m.contracts)

/** With no contract addresses the app runs on the in-browser demo, with every market. */
export const USE_MOCK = live.length === 0
export const MARKETS: Market[] = USE_MOCK ? ALL : live

/** Set when addresses were given but some are missing or invalid, so a bad configuration is obvious. */
export const CONFIG_PROBLEM = problems.length > 0 ? problems.join(' ') : undefined
