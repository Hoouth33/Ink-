import { getAddress, isAddress, type Address } from 'viem'

/**
 * PAWN drip incentives: PAWN paid to lenders and borrowers in published epochs, vesting
 * linearly, with a multiplier for mature PAWN stake. See docs/PAWN_DRIP.md.
 *
 * This surface is behind build-time configuration. Without VITE_PAWN_DRIP (the distributor
 * address) nothing renders, so the live site is unchanged until the contract is deployed, the
 * treasury funds a budget and the Safe publishes the first epoch.
 * VITE_PAWN_DRIP_ALLOCATIONS_URL optionally points at the published allocation file (the
 * Merkle leaves and proofs per epoch); without it the card shows contract figures only and
 * offers no claim, because a claim needs the wallet's proof.
 */

const env = import.meta.env

function readAddress(raw: string | undefined): Address | undefined {
  const value = raw?.trim() ?? ''
  if (!value || !isAddress(value, { strict: false })) return undefined
  return getAddress(value)
}

export const PAWN_DRIP: Address | undefined = readAddress(env.VITE_PAWN_DRIP)

const allocationsUrl = env.VITE_PAWN_DRIP_ALLOCATIONS_URL?.trim() ?? ''
export const PAWN_DRIP_ALLOCATIONS_URL: string | undefined =
  allocationsUrl && /^https:\/\//.test(allocationsUrl) ? allocationsUrl : undefined
