import type { OracleState, PoolState, UserState, VaultState } from '../data/types'
import { maxBig, minBig, MAX_UINT, WAD } from './format'

/** LTV in bps for a hypothetical position at the oracle price. */
export function ltvBps(collateral: bigint, debt: bigint, price: bigint): bigint {
  if (debt === 0n) return 0n
  const value = (collateral * price) / WAD
  if (value === 0n) return MAX_UINT
  return (debt * 10_000n) / value
}

/** Collateral that can leave the vault while staying at or under max LTV. */
export function maxWithdrawableCollateral(user: UserState, vault: VaultState, oracle: OracleState): bigint {
  if (user.debt === 0n) return user.collateral
  if (oracle.price === 0n || vault.maxLtvBps === 0n) return 0n
  const denom = vault.maxLtvBps * oracle.price
  // collateral needed = debt * 1e4 * 1e18 / (maxLtv * price), rounded up
  const needed = (user.debt * 10_000n * WAD + denom - 1n) / denom
  return user.collateral > needed ? user.collateral - needed : 0n
}

/** Collateral price (wei per token) at which the position reaches the liquidation LTV. */
export function liquidationPrice(user: Pick<UserState, 'debt' | 'collateral'>, vault: VaultState): bigint | undefined {
  if (user.debt === 0n || user.collateral === 0n) return undefined
  return (user.debt * 10_000n * WAD) / (vault.liquidationLtvBps * user.collateral)
}

/** Extra sent with "repay all" so interest accrued before the tx is mined is covered. The pool refunds the excess. */
export const repayAllValue = (debt: bigint) => debt + debt / 2_000n + 1n

// Interest accrues every second and the price moves, so an amount that is exactly at a limit when the page
// reads it is over the limit when the transaction runs. The "Max" amounts below stay slightly under.

export function maxBorrowAmount(user: UserState, pool: PoolState): bigint {
  const margin = user.maxBorrow / 200n + user.debt / 1_000n + pool.totalDebt / 100_000n
  return maxBig(0n, user.maxBorrow - margin)
}

export function maxCollateralWithdrawal(user: UserState, vault: VaultState, oracle: OracleState): bigint {
  return maxWithdrawableCollateral({ ...user, debt: (user.debt * 1_005n + 999n) / 1_000n }, vault, oracle)
}

/** Room under the pool's deposit cap, limited to `available`. */
export function maxDepositAmount(pool: PoolState, available: bigint): bigint {
  return minBig(maxBig(0n, pool.depositCap - pool.totalAssets - pool.totalDebt / 10_000n), available)
}

/**
 * Most a lender can take out. With loans open, balances grow and the free ETH shrinks a little every second, so leave a
 * margin when the free ETH is the limit. Without loans nothing moves and everything can go.
 */
export function maxWithdrawal(supplied: bigint, pool: PoolState): bigint {
  const free = pool.totalDebt > 0n ? pool.cash - pool.cash / 1000n : pool.cash
  return minBig(supplied, free)
}
