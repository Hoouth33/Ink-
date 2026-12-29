import { useMemo, useSyncExternalStore } from 'react'
import { useAccount } from 'wagmi'
import type { Address, Hash } from 'viem'
import type { Market, MarketId } from '../config/markets'
import { SECONDS_PER_YEAR, WAD, maxBig, minBig } from '../lib/format'
import { borrowApr } from '../lib/rates'
import { ltvBps } from '../lib/risk'
import type { Protocol, ProtocolActions, Snapshot } from './types'

/**
 * In-browser simulation of the pool, vault and oracle, used when contract addresses are not configured.
 * It follows the parameters and rules in docs/DESIGN.md closely enough to exercise every screen,
 * including the warning states (see the demo controls). State lives in memory and resets on reload.
 */

const DEMO_ADDRESS: Address = '0xDe30000000000000000000000000000000000001'
const e = (n: number) => BigInt(Math.round(n * 1e6)) * 10n ** 12n

type MockState = {
  // pool
  cash: bigint
  /** debt of other borrowers (not the demo user) */
  otherDebt: bigint
  userDebt: bigint
  reserves: bigint
  totalShares: bigint
  userShares: bigint
  lastAccrual: number
  // vault
  maxLtvBps: bigint
  liquidationLtvBps: bigint
  liquidationRewardBps: bigint
  globalDebtCap: bigint
  walletDebtCap: bigint
  whitelistEnabled: boolean
  userWhitelisted: boolean
  borrowPaused: boolean
  depositCap: bigint
  // oracle
  spot: bigint
  twap: bigint
  oracleSafe: boolean
  lastObservation: bigint
  // user wallet
  ethBalance: bigint
  wiredBalance: bigint
  wiredAllowance: bigint
  collateral: bigint
}

const RESERVE_FACTOR_BPS = 1500n

/** Demo parameters per market, mirroring the live caps and LTVs so the demo screens look alike. */
function initialState(market: Market): MockState {
  const price = market.demoPrice
  const siphon = market.id === 'siphon'
  const cash = siphon ? e(0.5) : e(1.2)
  const otherDebt = siphon ? e(0.1) : e(0.2)
  return {
    cash,
    otherDebt,
    userDebt: 0n,
    reserves: 0n,
    // 1 share == 1 ETH at start
    totalShares: cash + otherDebt,
    userShares: 0n,
    lastAccrual: Date.now(),
    maxLtvBps: siphon ? 2500n : 3500n,
    liquidationLtvBps: siphon ? 4000n : 5000n,
    liquidationRewardBps: siphon ? 800n : 500n,
    globalDebtCap: siphon ? e(0.35) : e(0.7),
    walletDebtCap: siphon ? e(0.1) : e(0.7),
    depositCap: siphon ? e(1) : e(2),
    whitelistEnabled: false,
    userWhitelisted: true,
    borrowPaused: false,
    spot: e(price),
    twap: e(price * 1.0154),
    oracleSafe: true,
    lastObservation: BigInt(Math.floor(Date.now() / 1000) - 140),
    ethBalance: e(2.5),
    wiredBalance: siphon ? e(20) : e(3.5),
    wiredAllowance: 0n,
    collateral: 0n,
  }
}

/** Interest curve from DESIGN.md. */
const RATE_MODEL = { base: e(0.02), atKink: e(0.2), max: e(1), kink: e(0.8), reserveBps: RESERVE_FACTOR_BPS }

class MockStore {
  state: MockState
  private listeners = new Set<() => void>()
  private snap: Snapshot
  private ticker?: ReturnType<typeof setInterval>

  constructor(private market: Market) {
    this.state = initialState(market)
    this.snap = this.compute()
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    if (!this.ticker) this.ticker = setInterval(() => this.update(() => {}), 4000)
    return () => {
      this.listeners.delete(fn)
      if (this.listeners.size === 0 && this.ticker) {
        clearInterval(this.ticker)
        this.ticker = undefined
      }
    }
  }

  getSnapshot = () => this.snap

  /** Accrue interest, apply a change, recompute the snapshot, notify. */
  update(change: (s: MockState) => void) {
    this.accrue()
    change(this.state)
    this.snap = this.compute()
    this.listeners.forEach((fn) => fn())
  }

  reset() {
    this.state = initialState(this.market)
    this.update(() => {})
  }

  private totalDebt(s = this.state) {
    return s.otherDebt + s.userDebt
  }

  private util(s = this.state) {
    const debt = this.totalDebt(s)
    const denom = s.cash + debt
    return denom === 0n ? 0n : (debt * WAD) / denom
  }

  private accrue() {
    const s = this.state
    const now = Date.now()
    const dt = BigInt(Math.floor((now - s.lastAccrual) / 1000))
    if (dt <= 0n) return
    s.lastAccrual += Number(dt) * 1000
    const rate = borrowApr(RATE_MODEL, this.util()) / SECONDS_PER_YEAR
    const userInterest = (s.userDebt * rate * dt) / WAD
    const otherInterest = (s.otherDebt * rate * dt) / WAD
    s.userDebt += userInterest
    s.otherDebt += otherInterest
    s.reserves += ((userInterest + otherInterest) * RESERVE_FACTOR_BPS) / 10_000n
    // keep the oracle "fresh" while safe
    if (s.oracleSafe) s.lastObservation = BigInt(Math.floor(now / 1000) - 60)
  }

  totalAssets(s = this.state) {
    return s.cash + this.totalDebt(s) - s.reserves
  }

  convertToShares(assets: bigint) {
    const ta = this.totalAssets()
    return ta === 0n || this.state.totalShares === 0n ? assets : (assets * this.state.totalShares) / ta
  }

  convertToAssets(shares: bigint) {
    const s = this.state
    return s.totalShares === 0n ? shares : (shares * this.totalAssets()) / s.totalShares
  }

  price() {
    const s = this.state
    return minBig(s.spot, s.twap)
  }

  maxBorrow() {
    const s = this.state
    if (s.borrowPaused || !s.oracleSafe || (s.whitelistEnabled && !s.userWhitelisted)) return 0n
    const value = (s.collateral * this.price()) / WAD
    const byLtv = (value * s.maxLtvBps) / 10_000n - s.userDebt
    const byWallet = s.walletDebtCap - s.userDebt
    const byGlobal = s.globalDebtCap - this.totalDebt()
    return maxBig(0n, minBig(byLtv, byWallet, byGlobal, s.cash))
  }

  private compute(): Snapshot {
    const s = this.state
    const totalDebt = this.totalDebt()
    const util = this.util()
    const borrowRate = borrowApr(RATE_MODEL, util) / SECONDS_PER_YEAR
    const supplyRate = (borrowRate * util * (10_000n - RESERVE_FACTOR_BPS)) / WAD / 10_000n
    const price = this.price()
    const ltv = ltvBps(s.collateral, s.userDebt, price)
    // Liquidations use the TWAP only, like the oracle's liquidationPrice().
    const liquidationLtv = ltvBps(s.collateral, s.userDebt, s.twap)
    return {
      pool: {
        cash: s.cash,
        totalDebt,
        totalAssets: this.totalAssets(),
        depositCap: s.depositCap,
        utilization: util,
        supplyRatePerSecond: supplyRate,
        borrowRatePerSecond: borrowRate,
        rateModel: RATE_MODEL,
      },
      vault: {
        maxLtvBps: s.maxLtvBps,
        liquidationLtvBps: s.liquidationLtvBps,
        liquidationRewardBps: s.liquidationRewardBps,
        globalDebtCap: s.globalDebtCap,
        walletDebtCap: s.walletDebtCap,
        whitelistEnabled: s.whitelistEnabled,
        borrowPaused: s.borrowPaused,
        collateralPaused: false,
        // The demo user's collateral plus enough backing the other borrowers' debt at max LTV.
        totalCollateral:
          s.collateral + (price === 0n ? 0n : (s.otherDebt * 10_000n * WAD) / (s.maxLtvBps * price)),
      },
      oracle: {
        price,
        safe: s.oracleSafe,
        spot: s.spot,
        twap: s.twap,
        lastObservation: s.lastObservation,
        maxStaleness: 3600n,
        liquidationPrice: s.twap,
        tokenPaused: false,
      },
      user: {
        address: DEMO_ADDRESS,
        ethBalance: s.ethBalance,
        shares: s.userShares,
        supplied: this.convertToAssets(s.userShares),
        wiredBalance: s.wiredBalance,
        wiredAllowance: s.wiredAllowance,
        collateral: s.collateral,
        collateralValue: (s.collateral * price) / WAD,
        debt: s.userDebt,
        ltvBps: ltv,
        maxBorrow: this.maxBorrow(),
        isWhitelisted: s.userWhitelisted,
        isLiquidatable: liquidationLtv > s.liquidationLtvBps,
      },
    }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function fakeHash(): Hash {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}` as Hash
}

function req(cond: boolean, message: string) {
  if (!cond) throw new Error(message)
}

function createMock(market: Market) {
  const mockStore = new MockStore(market)

  /** Demo controls: flip the states the UI must handle. */
  const controls = {
    setOracleSafe(safe: boolean) {
      mockStore.update((s) => {
        s.oracleSafe = safe
        // an unsafe oracle in the demo looks like a big spot/twap divergence
        s.spot = safe ? s.twap - s.twap / 64n : (s.twap * 80n) / 100n
        if (!safe) s.lastObservation = BigInt(Math.floor(Date.now() / 1000) - 120)
      })
    },
    setBorrowPaused(paused: boolean) {
      mockStore.update((s) => void (s.borrowPaused = paused))
    },
    setWhitelisted(ok: boolean) {
      mockStore.update((s) => {
        s.whitelistEnabled = !ok
        s.userWhitelisted = ok
      })
    },
    movePrice(pct: number) {
      mockStore.update((s) => {
        const f = BigInt(Math.round((1 + pct / 100) * 10_000))
        s.spot = (s.spot * f) / 10_000n
        s.twap = (s.twap * f) / 10_000n
      })
    },
    reset() {
      mockStore.reset()
    },
  }

  /** Simulates "confirm in wallet", then queues the state change for when the tx "mines". */
  const pending = new Map<Hash, () => void>()

  async function send(check: () => void, apply: (s: MockState) => void): Promise<Hash> {
    await sleep(700)
    mockStore.update(() => {}) // accrue first so checks see current debt
    check()
    const hash = fakeHash()
    pending.set(hash, () => {
      mockStore.update((s) => {
        check() // state may have moved while "pending"
        apply(s)
      })
    })
    return hash
  }

  const actions: ProtocolActions = {
    deposit(assets) {
      const s = mockStore.state
      return send(
        () => {
          req(assets > 0n, 'Enter a valid amount.')
          req(assets <= s.ethBalance, 'Not enough ETH in your wallet to cover this transaction and gas.')
          req(mockStore.totalAssets() + assets <= s.depositCap, 'This would exceed the pool deposit cap.')
        },
        (s) => {
          const shares = mockStore.convertToShares(assets)
          s.ethBalance -= assets
          s.cash += assets
          s.totalShares += shares
          s.userShares += shares
        },
      )
    },
    withdraw(assets, all) {
      const s = mockStore.state
      return send(
        () => {
          const shares = all ? s.userShares : mockStore.convertToShares(assets)
          req(shares > 0n, 'Enter a valid amount.')
          req(shares <= s.userShares, 'Insufficient balance.')
          req(mockStore.convertToAssets(shares) <= s.cash, 'The pool does not have enough idle ETH for this right now.')
        },
        (s) => {
          const shares = all ? s.userShares : mockStore.convertToShares(assets)
          const out = mockStore.convertToAssets(shares)
          s.userShares -= shares
          s.totalShares -= shares
          s.cash -= out
          s.ethBalance += out
        },
      )
    },
    approveWired(amount) {
      return send(
        () => {},
        (s) => void (s.wiredAllowance = amount),
      )
    },
    depositCollateral(amount) {
      const s = mockStore.state
      return send(
        () => {
          req(amount > 0n, 'Enter a valid amount.')
          req(amount <= s.wiredBalance, `Insufficient ${market.symbol} balance.`)
          req(amount <= s.wiredAllowance, `Approve ${market.symbol} for the vault first.`)
          if (market.id === 'siphon') req(s.collateral + amount <= e(50), 'That is above the 50 SIPHON collateral limit for one wallet.')
        },
        (s) => {
          s.wiredBalance -= amount
          s.wiredAllowance -= amount
          s.collateral += amount
        },
      )
    },
    withdrawCollateral(amount) {
      const s = mockStore.state
      return send(
        () => {
          req(amount > 0n, 'Enter a valid amount.')
          req(amount <= s.collateral, 'Insufficient collateral.')
          if (s.userDebt > 0n) {
            req(s.oracleSafe, 'The price oracle is not safe right now, so new borrows and collateral withdrawals are paused.')
            const after = ltvBps(s.collateral - amount, s.userDebt, mockStore.price())
            req(after <= s.maxLtvBps, 'This would take the position above the maximum LTV.')
          }
        },
        (s) => {
          s.collateral -= amount
          s.wiredBalance += amount
        },
      )
    },
    borrow(amount) {
      const s = mockStore.state
      return send(
        () => {
          req(amount > 0n, 'Enter a valid amount.')
          req(!s.borrowPaused, 'Borrowing is paused by the admin.')
          req(!s.whitelistEnabled || s.userWhitelisted, 'This wallet is not on the borrower whitelist yet.')
          req(s.oracleSafe, 'The price oracle is not safe right now, so new borrows and collateral withdrawals are paused.')
          req(amount <= mockStore.maxBorrow(), 'This would take the position above the maximum LTV or a debt cap.')
        },
        (s) => {
          s.userDebt += amount
          s.cash -= amount
          s.ethBalance += amount
        },
      )
    },
    repay(value) {
      const s = mockStore.state
      return send(
        () => {
          req(value > 0n, 'Enter a valid amount.')
          req(value <= s.ethBalance, 'Not enough ETH in your wallet to cover this transaction and gas.')
          req(s.userDebt > 0n, 'You have no debt to repay.')
        },
        (s) => {
          const repaid = minBig(value, s.userDebt)
          s.userDebt -= repaid
          s.cash += repaid
          s.ethBalance -= repaid // excess is refunded
        },
      )
    },
    poke() {
      return send(
        () => {},
        (s) => void (s.lastObservation = BigInt(Math.floor(Date.now() / 1000))),
      )
    },
  }

  async function wait(hash: Hash) {
    await sleep(1500)
    const apply = pending.get(hash)
    pending.delete(hash)
    apply?.()
  }

  return { store: mockStore, controls, actions, wait }
}

const mocks = new Map<MarketId, ReturnType<typeof createMock>>()
function mockOf(market: Market) {
  let mock = mocks.get(market.id)
  if (!mock) mocks.set(market.id, (mock = createMock(market)))
  return mock
}

export const mockControls = (market: Market) => mockOf(market).controls

export function useMockProtocol(market: Market): Protocol {
  const { store: mockStore, actions, wait } = mockOf(market)
  const snapshot = useSyncExternalStore(mockStore.subscribe, mockStore.getSnapshot)
  const { address } = useAccount()
  // Show the connected wallet's address if there is one; the mock position is the same either way.
  const withAddress = useMemo<Snapshot>(
    () => (address && snapshot.user ? { ...snapshot, user: { ...snapshot.user, address } } : snapshot),
    [snapshot, address],
  )
  return {
    market,
    mode: 'mock',
    snapshot: withAddress,
    loading: false,
    stale: false,
    account: 'ready',
    wrongChain: false,
    actions,
    wait,
    refresh: () => mockStore.update(() => {}),
  }
}

