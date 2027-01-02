import { getAddress, isAddress, type Address, type Hex } from 'viem'

/**
 * Pure helpers behind the PAWN drip card. The distributor pays PAWN in published epochs:
 * allocations are computed off-chain from on-chain use, published as a Merkle root on-chain,
 * and vest linearly. See docs/PAWN_DRIP.md for the formula and the trust assumption.
 *
 * The published allocation file is a JSON document of this shape:
 *
 *   {
 *     "epochs": [
 *       {
 *         "epochId": 0,
 *         "allocations": [
 *           { "account": "0x…", "amount": "400000000000000000000000", "proof": ["0x…", "0x…"] }
 *         ]
 *       }
 *     ]
 *   }
 *
 * Amounts are PAWN wei as decimal strings. Anything malformed is ignored, never guessed: a
 * wrong proof simply fails the contract's `claimable` read and no claim is offered.
 */

export type DripAllocation = {
  epochId: bigint
  account: Address
  /** total PAWN allocated to this wallet in this epoch, wei */
  amount: bigint
  proof: Hex[]
}

const DECIMAL = /^[0-9]+$/
const HEX32 = /^0x[0-9a-fA-F]{64}$/

function parseAllocation(epochId: bigint, raw: unknown): DripAllocation | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  const { account, amount, proof } = raw as Record<string, unknown>
  if (typeof account !== 'string' || !isAddress(account, { strict: false })) return undefined
  if (typeof amount !== 'string' || !DECIMAL.test(amount)) return undefined
  if (!Array.isArray(proof) || !proof.every((p) => typeof p === 'string' && HEX32.test(p))) return undefined
  const value = BigInt(amount)
  if (value === 0n) return undefined
  return { epochId, account: getAddress(account), amount: value, proof: proof as Hex[] }
}

/** Every allocation in a published file, in file order. Malformed entries are skipped. */
export function parseAllocations(raw: unknown): DripAllocation[] {
  if (typeof raw !== 'object' || raw === null) return []
  const { epochs } = raw as Record<string, unknown>
  if (!Array.isArray(epochs)) return []
  const out: DripAllocation[] = []
  for (const epoch of epochs) {
    if (typeof epoch !== 'object' || epoch === null) continue
    const { epochId, allocations } = epoch as Record<string, unknown>
    const id =
      typeof epochId === 'number' && Number.isSafeInteger(epochId) && epochId >= 0
        ? BigInt(epochId)
        : typeof epochId === 'string' && DECIMAL.test(epochId)
          ? BigInt(epochId)
          : undefined
    if (id === undefined || !Array.isArray(allocations)) continue
    for (const entry of allocations) {
      const parsed = parseAllocation(id, entry)
      if (parsed) out.push(parsed)
    }
  }
  return out
}

/** One wallet's allocations across epochs, oldest epoch first. */
export function allocationsFor(allocations: readonly DripAllocation[], account: Address): DripAllocation[] {
  return allocations
    .filter((a) => a.account.toLowerCase() === account.toLowerCase())
    .sort((a, b) => (a.epochId < b.epochId ? -1 : a.epochId > b.epochId ? 1 : 0))
}

/**
 * Linear vesting, mirroring PawnDripDistributor._vested exactly: nothing at or before the
 * start, everything once the duration has run, pro rata in between. The card reads vested and
 * claimable amounts from the contract; this mirror only labels progress, and the contract
 * figure always wins.
 */
export function vestedAmount(amount: bigint, vestingStart: bigint, vestingDuration: bigint, now: bigint): bigint {
  if (now <= vestingStart) return 0n
  const elapsed = now - vestingStart
  if (elapsed >= vestingDuration) return amount
  return (amount * elapsed) / vestingDuration
}
