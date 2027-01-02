/**
 * When the site offers a visitor the chance to record a fresh oracle price.
 *
 * Each oracle accepts a new observation at most once per MIN_INTERVAL (60 seconds, a
 * constant in InkVaultOracle), and the keeper normally pokes every minute. Offering a
 * poke the second an observation turns 61 seconds old would race the keeper and nag
 * every visitor, so the offer appears only after a whole interval has been missed:
 * the price is at least twice the minimum interval old. Nothing is ever sent without
 * the visitor clicking and signing in their own wallet.
 */
export const ORACLE_MIN_INTERVAL_SEC = 60
export const POKE_OFFER_AFTER_SEC = 2 * ORACLE_MIN_INTERVAL_SEC

/** Age of an observation in whole seconds; never negative, even with clock skew. */
export function oracleAgeSec(lastObservation: bigint, nowSec: number): number {
  if (lastObservation === 0n) return Number.POSITIVE_INFINITY
  return Math.max(0, Math.floor(nowSec) - Number(lastObservation))
}

/** True when an oracle has missed a whole poke interval and a fresh price is due. */
export function needsPoke(lastObservation: bigint, nowSec: number): boolean {
  return oracleAgeSec(lastObservation, nowSec) >= POKE_OFFER_AFTER_SEC
}

export type PokeCandidate<T> = { item: T; ageSec: number }

/** The stale entries of a list, oldest price first. Fresh and unread entries drop out. */
export function staleOracles<T>(
  items: readonly T[],
  lastObservationOf: (item: T) => bigint | undefined,
  nowSec: number,
): PokeCandidate<T>[] {
  return items
    .flatMap((item) => {
      const last = lastObservationOf(item)
      if (last === undefined || !needsPoke(last, nowSec)) return []
      return [{ item, ageSec: oracleAgeSec(last, nowSec) }]
    })
    .sort((a, b) => b.ageSec - a.ageSec)
}
