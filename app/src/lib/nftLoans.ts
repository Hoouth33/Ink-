/**
 * Pure helpers for the literal-NFT loan page. Kept free of React and chain reads so the
 * rules that guard a deposit can be unit-tested: what counts as eligible, when a deposit
 * is blocked, and how much room a position has.
 */

export type CandidateState =
  | 'checking'
  | 'eligible'
  | 'not-owned'
  | 'wrong-kind'
  | 'already-registered'
  | 'not-found'

export type Candidate = { tokenId: bigint; state: CandidateState }

/** Parse a tokenId the user typed. Ids are plain non-negative integers; anything else is refused. */
export function parseTokenId(input: string): bigint | undefined {
  const s = input.trim()
  if (!/^\d+$/.test(s)) return undefined
  try {
    return BigInt(s)
  } catch {
    return undefined
  }
}

export function candidateProblem(state: CandidateState, piece: string): string | undefined {
  switch (state) {
    case 'eligible':
    case 'checking':
      return undefined
    case 'not-owned':
      return 'This NFT is not in your wallet.'
    case 'wrong-kind':
      return `Only a ${piece} counts as collateral here.`
    case 'already-registered':
      return 'This NFT is already deposited as collateral.'
    case 'not-found':
      return 'No NFT with this id exists in the collection.'
  }
}

/**
 * Why a deposit cannot be sent right now, or undefined when it can. Mirrors the vault hook:
 * deposits pause only for wallets without debt (a borrower can always add collateral), and
 * the per-wallet NFT cap is a hard stop.
 */
export function depositBlocker(args: {
  depositPaused: boolean | undefined
  debt: bigint | undefined
  positionCount: bigint | undefined
  maxNftsPerWallet: bigint | undefined
}): string | undefined {
  const { depositPaused, debt, positionCount, maxNftsPerWallet } = args
  if (depositPaused === undefined || debt === undefined || positionCount === undefined || maxNftsPerWallet === undefined)
    return 'Loading market state…'
  if (positionCount >= maxNftsPerWallet)
    return `This market takes at most ${maxNftsPerWallet.toString()} NFTs per wallet, and you are at the cap.`
  if (depositPaused && debt === 0n) return 'Deposits are paused in this market right now.'
  return undefined
}

/** Reference value of one NFT: the fungible oracle price scaled by the vault's reference share. */
export function referenceValuePerNft(oraclePrice: bigint, referenceBps: bigint): bigint {
  return (oraclePrice * referenceBps) / 10_000n
}

/**
 * How far the reference value can fall, in bps, before the position reaches the liquidation
 * LTV. Undefined with no debt (nothing to liquidate) or no value.
 */
export function fallBeforeLiquidationBps(args: {
  debt: bigint
  collateralValue: bigint
  liquidationLtvBps: bigint
}): bigint | undefined {
  const { debt, collateralValue, liquidationLtvBps } = args
  if (debt === 0n || collateralValue === 0n || liquidationLtvBps === 0n) return undefined
  // Value at which debt is exactly liquidationLtvBps of it.
  const liquidationValue = (debt * 10_000n) / liquidationLtvBps
  if (liquidationValue >= collateralValue) return 0n
  return ((collateralValue - liquidationValue) * 10_000n) / collateralValue
}

const maxBig = (a: bigint, b: bigint) => (a > b ? a : b)
const minBig = (a: bigint, b: bigint) => (a < b ? a : b)

/**
 * Room left under an NFT pool's lender deposit cap. Interest accrues every second, so an
 * amount exactly at the cap when the page reads it is over it when the transaction runs:
 * leave a margin proportional to the debt, as the fungible markets do.
 */
export function lenderDepositRoom(args: {
  depositCap: bigint
  totalAssets: bigint
  totalDebt: bigint
}): bigint {
  return maxBig(0n, args.depositCap - args.totalAssets - args.totalDebt / 10_000n)
}

/** Most ETH a lender can deposit right now: the cap room, limited to what they can spend. */
export function maxLenderDeposit(args: {
  depositCap: bigint
  totalAssets: bigint
  totalDebt: bigint
  available: bigint
}): bigint {
  return minBig(lenderDepositRoom(args), maxBig(0n, args.available))
}

/**
 * Most a lender can take out. With loans open, balances grow and the free ETH shrinks a
 * little every second, so leave a margin when the free ETH is the limit. Without loans
 * nothing moves and everything supplied can go.
 */
export function maxLenderWithdrawal(args: {
  supplied: bigint
  cash: bigint
  totalDebt: bigint
}): bigint {
  const free = args.totalDebt > 0n ? args.cash - args.cash / 1000n : args.cash
  return minBig(args.supplied, maxBig(0n, free))
}

/** Auction timing: Dutch auction runs 3 days from startTime, then sits at the floor. */
export const AUCTION_DURATION_SECONDS = 3n * 24n * 60n * 60n

export function auctionState(
  startTime: bigint,
  nowSeconds: bigint,
): { live: boolean; expired: boolean; endsAt: bigint } {
  if (startTime === 0n) return { live: false, expired: false, endsAt: 0n }
  const endsAt = startTime + AUCTION_DURATION_SECONDS
  return { live: nowSeconds <= endsAt, expired: nowSeconds > endsAt, endsAt }
}
