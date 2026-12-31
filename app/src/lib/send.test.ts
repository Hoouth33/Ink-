import { expect, it, vi } from 'vitest'
import { readableError, TxSimulationError, WalletSendError } from './errors'
import { simulateEstimateAndSend, withGasMargin } from './send'

it('hands the wallet an explicit gas limit with margin over the site estimate', async () => {
  const write = vi.fn(async (gas: bigint) => gas)
  const gas = await simulateEstimateAndSend({
    simulate: async () => undefined,
    estimateGas: async () => 46_451n,
    write,
  })
  expect(gas).toBe(withGasMargin(46_451n))
  expect(gas).toBeGreaterThan(46_451n)
  expect(write).toHaveBeenCalledWith(gas)
})

it('never reaches the wallet when simulation fails', async () => {
  const write = vi.fn(async () => '0x0')
  await expect(
    simulateEstimateAndSend({
      simulate: async () => { throw new Error('execution reverted') },
      estimateGas: async () => 1n,
      write,
    }),
  ).rejects.toBeInstanceOf(TxSimulationError)
  expect(write).not.toHaveBeenCalled()
})

it('wraps wallet broadcast failures separately from simulation failures', async () => {
  await expect(
    simulateEstimateAndSend({
      simulate: async () => undefined,
      estimateGas: async () => 1n,
      write: async () => { throw Object.assign(new Error('An unknown RPC error occurred.'), { code: -32603 }) },
    }),
  ).rejects.toBeInstanceOf(WalletSendError)
})

it('explains a wallet RPC failure instead of repeating the generic error', () => {
  const err = new WalletSendError(
    Object.assign(new Error('An unknown RPC error occurred.'), { code: -32603 }),
  )
  const message = readableError(err)
  expect(message).toContain('nothing was sent')
  expect(message).toContain('rpc-qnd.inkonchain.com')
})

it('marks simulation failures as not sent', () => {
  const message = readableError(new TxSimulationError(new Error('execution reverted: Paused')))
  expect(message).toContain('Not sent')
  expect(message).toContain('simulation')
})

it('keeps user rejection readable through the wallet wrapper', () => {
  const message = readableError(new WalletSendError(new Error('User rejected the request.')))
  expect(message).toBe('You rejected the request in your wallet.')
})
