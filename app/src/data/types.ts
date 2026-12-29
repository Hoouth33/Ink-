import type { Address, Hash } from 'viem'
import type { Market } from '../config/markets'

/** Everything the screens read. All amounts in wei / collateral-token base units (1e18). */
export type PoolState = {
  cash: bigint
  totalDebt: bigint
  totalAssets: bigint
  /** most ETH the pool accepts in total; deposits above it revert */
  depositCap: bigint
  /** 1e18 = 100% */
  utilization: bigint
  /** per second, 1e18 scale */
  supplyRatePerSecond: bigint
  borrowRatePerSecond: bigint
  rateModel: RateModel
}

/** The interest curve. Rates are per year, 1e18 = 100%. */
export type RateModel = {
  base: bigint
  /** rate at the kink */
  atKink: bigint
  max: bigint
  /** utilization where the curve gets steep, 1e18 = 100% */
  kink: bigint
  /** part of the interest the protocol keeps */
  reserveBps: bigint
}

export type VaultState = {
  maxLtvBps: bigint
  liquidationLtvBps: bigint
  liquidationRewardBps: bigint
  globalDebtCap: bigint
  walletDebtCap: bigint
  whitelistEnabled: boolean
  borrowPaused: boolean
  /** wallets without debt cannot add collateral */
  collateralPaused: boolean
  /** collateral tokens held for all borrowers (vault totalCollateral) */
  totalCollateral: bigint
}

export type OracleState = {
  /** conservative price used by the vault: min(spot, twap), net of the hook fee; wei per 1e18 collateral tokens */
  price: bigint
  safe: boolean
  spot: bigint
  twap: bigint
  /** unix seconds */
  lastObservation: bigint
  maxStaleness: bigint
  /** twap with the fee capped at 3%: the price liquidations use */
  liquidationPrice: bigint
  /** the token's team has stopped all transfers */
  tokenPaused: boolean
}

export type UserState = {
  address: Address
  ethBalance: bigint
  // lender
  shares: bigint
  supplied: bigint
  // borrower
  wiredBalance: bigint
  wiredAllowance: bigint
  collateral: bigint
  collateralValue: bigint
  debt: bigint
  /** bps; type(uint256).max when debt > 0 and no collateral */
  ltvBps: bigint
  maxBorrow: bigint
  isWhitelisted: boolean
  isLiquidatable: boolean
}

export type Snapshot = {
  pool: PoolState
  vault: VaultState
  oracle: OracleState
  /** undefined when no wallet is connected (chain mode only) */
  user?: UserState
}

/** Each action returns once the transaction is submitted. Use `wait` to follow it. */
export type ProtocolActions = {
  deposit(assets: bigint): Promise<Hash>
  /** Withdraw `assets` ETH (converted to shares), or every share when `all`. */
  withdraw(assets: bigint, all: boolean): Promise<Hash>
  approveWired(amount: bigint): Promise<Hash>
  depositCollateral(amount: bigint): Promise<Hash>
  withdrawCollateral(amount: bigint): Promise<Hash>
  /** `collateral`: wait until the vault shows at least this much, when a deposit was made just before. */
  borrow(amount: bigint, collateral?: bigint): Promise<Hash>
  /** Sends `value` to pool.repayFor(user); the pool refunds anything above the debt. */
  repay(value: bigint): Promise<Hash>
  /** Records a new oracle price. Anyone can call it. */
  poke(): Promise<Hash>
}

/** Why `snapshot.user` is or is not there. */
export type AccountStatus = 'disconnected' | 'loading' | 'error' | 'ready'

export type Protocol = {
  market: Market
  mode: 'mock' | 'chain'
  snapshot?: Snapshot
  loading: boolean
  /** set when reads fail and there is nothing to show */
  error?: string
  /** the last refresh failed: `snapshot` holds the previous values */
  stale: boolean
  account: AccountStatus
  /** a connected wallet on the wrong network: actions must not be sent */
  wrongChain: boolean
  actions: ProtocolActions
  /** resolves when mined; throws a readable error when reverted */
  wait(hash: Hash): Promise<Hash | void>
  refresh(): void | Promise<unknown>
}
