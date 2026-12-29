import { getAddress, isAddress, type Address } from 'viem'

/** Inkpawn's own token, name Inkpawn, symbol PAWN. */
export const PAWN: Address = '0xf5a34B640d5Ec57B96bf947Fd638899A1256e798'

export type MarketId = 'wired' | 'quotron' | 'siphon'
export type MarketContracts = { pool: Address; vault: Address; oracle: Address }

/** A token people can borrow against. Each market is a separate pool: a loss in one never reaches the others. */
export type Market = {
  id: MarketId
  symbol: string
  /** liquidation contract, when it is worth listing beside the pool/vault/oracle */
  liquidator?: Address
  /**
   * True when one whole token in a wallet is paired with an NFT that disappears and returns with the
   * token (WIRED, QUOTRON). SIPHON is a plain fungible coin: its creature ERC-721 is a separate
   * asset that is never collateral and never moves with the coin.
   */
  nftLinked: boolean
  /** how long the oracle average behind new loans and liquidations runs, in words */
  priceWindow: string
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
    nftLinked: true,
    priceWindow: '30 minutes',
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
    nftLinked: true,
    priceWindow: '30 minutes',
    token: '0xfe858a0Dd13DB45Cc11E89902B44e139865e2012',
    contracts: readContracts('VITE_QUOTRON_', [env.VITE_QUOTRON_POOL, env.VITE_QUOTRON_VAULT, env.VITE_QUOTRON_ORACLE]),
    nft: { one: 'QUOTRONS terminal', many: 'QUOTRONS terminals', plain: 'not hardwired', active: 'Hardwired terminals' },
    risks: {
      lend: 'The team behind QUOTRON can pause the token, and can take all the ETH out of its only market, at any time. The QUOTRON could then not be sold, and lenders could lose their ETH.',
      borrow: 'The team behind QUOTRON can pause the token at any time. While it is paused, you cannot get your QUOTRON back.',
    },
    demoPrice: 2.06,
  },
  {
    id: 'siphon',
    symbol: 'SIPHON',
    token: '0xECFEF29306BFC7b8d4cE714A289a54f251e06338',
    liquidator: '0x1816f278a68c6f32Ea18D5df71170CeC6cDe2713',
    contracts: readContracts('VITE_SIPHON_', [env.VITE_SIPHON_POOL, env.VITE_SIPHON_VAULT, env.VITE_SIPHON_ORACLE]),
    nftLinked: false,
    priceWindow: '1 hour',
    nft: { one: 'SIPHON creature', many: 'SIPHON creatures', plain: 'not converted', active: 'Creature NFTs (ERC-721)' },
    risks: {
      lend:
        'Only the fungible SIPHON coin is collateral here; the creature ERC-721 is not, and converting a creature back burns 5%. SIPHON is priced through two Hookit/Uniswap v4 pools (SIPHON to HKT to ETH) with about 3.97% in combined hook fees, so a fall in either pool, or HKT itself, can leave a sale short and lenders can lose ETH. The caps are deliberately conservative: 0.35 ETH of loans in total, 0.1 ETH per wallet, at most 50 SIPHON of collateral per wallet.',
      borrow:
        'Only the fungible SIPHON coin can be left here; the creature ERC-721 cannot, and converting a creature back to SIPHON burns 5%, so you get 0.95 SIPHON per creature. SIPHON is priced through two Hookit/Uniswap v4 pools (SIPHON to HKT to ETH) with about 3.97% in combined hook fees, and you can borrow at most 25% of its value, up to 0.1 ETH per wallet and 50 SIPHON of collateral per wallet. If the loan reaches 40% of the value, all of it can be sold.',
    },
    demoPrice: 0.06,
  },
]

const live = ALL.filter((m) => m.contracts)

/** With no contract addresses the app runs on the in-browser demo, with every market. */
export const USE_MOCK = live.length === 0
export const MARKETS: Market[] = USE_MOCK ? ALL : live

/** Set when addresses were given but some are missing or invalid, so a bad configuration is obvious. */
export const CONFIG_PROBLEM = problems.length > 0 ? problems.join(' ') : undefined
