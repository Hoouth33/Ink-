import type { OracleState, PoolState, VaultState } from '../data/types'
import { maxBig, minBig, WAD } from './format'

type Market = { pool: PoolState; vault: VaultState; oracle: OracleState }

/** InkVaultCollateral.MIN_DEBT, fixed in the contract. */
export const MIN_LOAN = 10n ** 16n

/**
 * Largest new loan for `collateral` tokens. It stays slightly under the contract limits, which move with interest and
 * price while the wallet is confirming. `available` is false when the pool cannot lend now; `max` is then what the
 * same collateral would normally allow, so people can still see how a loan looks.
 */
export function loanFor(collateral: bigint, { pool, vault, oracle }: Market): { max: bigint; available: boolean } {
  const byValue = ((collateral * oracle.price) / WAD) * vault.maxLtvBps / 10_000n
  const normal = minBig(byValue, vault.walletDebtCap, vault.globalDebtCap)
  const room = minBig(maxBig(0n, vault.globalDebtCap - pool.totalDebt), pool.cash)
  const available = room >= MIN_LOAN + MIN_LOAN / 10n
  const limit = available ? minBig(normal, room) : normal
  return { max: maxBig(0n, limit - limit / 200n - pool.totalDebt / 100_000n), available }
}

/**
 * How far the price can fall, in bps, before the loan can be liquidated. Liquidations use the oracle average, but in
 * a crash that average is only catching up, so this counts from the lower of the average and the price now.
 */
export function priceCushionBps(debt: bigint, collateral: bigint, vault: VaultState, oracle: OracleState): bigint {
  if (debt === 0n) return 10_000n
  const price = minBig(oracle.price, oracle.liquidationPrice)
  if (collateral === 0n || price === 0n) return 0n
  const soldAt = (debt * 10_000n * WAD) / (vault.liquidationLtvBps * collateral)
  return maxBig(0n, 10_000n - (soldAt * 10_000n) / price)
}

export type Cushion = { level: 'ok' | 'warn' | 'err'; title: string }

/** Words for a cushion. Never "safe": any loan can be liquidated if the price falls enough. */
export function describeCushion(bps: bigint): Cushion {
  if (bps >= 5_500n) return { level: 'ok', title: 'Comfortable' }
  if (bps >= 4_000n) return { level: 'warn', title: 'Some room' }
  return { level: 'err', title: bps === 0n ? 'No room left' : 'Little room' }
}

/** What the smallest loan needs, with a fifth more than the minimum so a small price move does not stop it. */
export function smallestCollateral(vault: VaultState, oracle: OracleState): { tokens: bigint; worth: bigint } | undefined {
  if (oracle.price === 0n || vault.maxLtvBps === 0n) return undefined
  const worth = (MIN_LOAN * 10_000n * 12n) / (vault.maxLtvBps * 10n)
  return { tokens: (worth * WAD) / oracle.price, worth }
}

/** Whole NFT-linked tokens leaving the wallet: how many NFTs disappear. Not used for SIPHON. */
export const nftsLost = (balance: bigint, leaving: bigint) => balance / WAD - (balance - leaving) / WAD

/** Buttons for "use my NFTs": 1, 2, 3 and all of them, as far as the wallet's whole tokens go. */
export function nftChoices(balance: bigint): { count: number; label: string }[] {
  const whole = Number(balance / WAD)
  const few = [1, 2, 3].filter((n) => n <= whole).map((n) => ({ count: n, label: n === 1 ? '1 NFT' : `${n} NFTs` }))
  return whole > 3 ? [...few, { count: whole, label: `All ${whole}` }] : few
}
