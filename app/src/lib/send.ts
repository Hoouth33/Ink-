import { TxSimulationError, WalletSendError } from './errors'

/**
 * Simulate, estimate gas through the site RPC, then hand the wallet an explicit gas limit.
 *
 * Mobile wallets estimate gas through their own RPC for the Ink chain, and that estimate is
 * where sends were dying with a generic RPC error even though the simulation had passed.
 * With an explicit limit the wallet only has to sign and broadcast. Unused gas is not charged,
 * so the margin only guards against state changing between estimate and inclusion.
 */
export const GAS_MARGIN_NUMERATOR = 3n
export const GAS_MARGIN_DENOMINATOR = 2n

export function withGasMargin(estimated: bigint): bigint {
  return (estimated * GAS_MARGIN_NUMERATOR) / GAS_MARGIN_DENOMINATOR
}

export type SendDeps<T> = {
  simulate: () => Promise<unknown>
  estimateGas: () => Promise<bigint>
  /** Re-check the connected wallet right before signing; its errors are not wrapped. */
  beforeWrite?: () => void
  write: (gas: bigint) => Promise<T>
}

export async function simulateEstimateAndSend<T>(deps: SendDeps<T>): Promise<T> {
  let estimated: bigint
  try {
    await deps.simulate()
    estimated = await deps.estimateGas()
  } catch (error) {
    throw new TxSimulationError(error)
  }
  deps.beforeWrite?.()
  try {
    return await deps.write(withGasMargin(estimated))
  } catch (error) {
    throw new WalletSendError(error)
  }
}
