import { formatUnits, parseUnits } from 'viem'

export const WAD = 10n ** 18n
export const SECONDS_PER_YEAR = 31_536_000n
export const MAX_UINT = 2n ** 256n - 1n

/** Format a 1e18 amount with at most `digits` decimals, trimming trailing zeros. */
export function fmt(value: bigint | undefined, digits = 4): string {
  if (value === undefined) return '—'
  const negative = value < 0n
  const abs = negative ? -value : value
  const [int, frac = ''] = formatUnits(abs, 18).split('.')
  const cut = frac.slice(0, digits).replace(/0+$/, '')
  const intFmt = BigInt(int).toLocaleString('en-US')
  let out = cut ? `${intFmt}.${cut}` : intFmt
  if (out === '0' && abs > 0n) out = `<0.${'0'.repeat(Math.max(digits - 1, 0))}1`
  return negative ? `-${out}` : out
}

export const fmtEth = (v: bigint | undefined, digits = 4) => `${fmt(v, digits)} ETH`
export const fmtWired = (v: bigint | undefined, digits = 4) => `${fmt(v, digits)} WIRED`

/** 1e18 = 100% */
export function fmtWadPct(v: bigint | undefined, digits = 2): string {
  if (v === undefined) return '—'
  return `${(Number(formatUnits(v, 18)) * 100).toFixed(digits)}%`
}

export function fmtBps(v: bigint | undefined, digits = 1): string {
  if (v === undefined) return '—'
  if (v >= MAX_UINT / 2n) return '∞'
  return `${(Number(v) / 100).toFixed(digits)}%`
}

/** Simple (non-compounded) APR from a per-second 1e18 rate, as a 1e18 fraction. */
export const aprFromRate = (ratePerSecond: bigint) => ratePerSecond * SECONDS_PER_YEAR

/**
 * Parse a user-typed decimal amount; a point or a comma can mark the decimals. Returns undefined for empty or
 * invalid input, and for "1,000", which could mean one or one thousand.
 */
export function parseAmount(input: string): bigint | undefined {
  if (/^\s*0*[1-9]\d*,\d{3}\s*$/.test(input)) return undefined
  const s = input.trim().replace(',', '.')
  if (!s || !/^\d*\.?\d*$/.test(s) || s === '.') return undefined
  const [, frac = ''] = s.split('.')
  if (frac.length > 18) return undefined
  try {
    return parseUnits(s, 18)
  } catch {
    return undefined
  }
}

/** For "Max" buttons: exact decimal string of a 1e18 value. */
export const toInput = (v: bigint) => formatUnits(v, 18)

export function fmtAge(unixSeconds: bigint): string {
  if (unixSeconds === 0n) return 'never'
  const s = Math.max(0, Math.floor(Date.now() / 1000) - Number(unixSeconds))
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  return `${(s / 3600).toFixed(1)} h ago`
}

export const minBig = (...xs: bigint[]) => xs.reduce((a, b) => (b < a ? b : a))
export const maxBig = (...xs: bigint[]) => xs.reduce((a, b) => (b > a ? b : a))

/** Kept back by "Max" on ETH inputs so the wallet can still pay gas. */
export const GAS_RESERVE = 10n ** 15n // 0.001 ETH
