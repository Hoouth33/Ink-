import { expect, it, vi } from 'vitest'
import { runWalletOperation } from './walletOperation'

it('blocks a second operation through approval and confirmation, then allows another', async () => {
  let approve!: () => void
  let confirm!: () => void
  const approval = new Promise<void>((resolve) => { approve = resolve })
  const confirmation = new Promise<void>((resolve) => { confirm = resolve })
  const second = vi.fn(async () => true)
  const first = runWalletOperation(async () => {
    await approval
    await confirmation
    return true
  })

  await expect(runWalletOperation(second)).resolves.toBeUndefined()
  approve()
  await expect(runWalletOperation(second)).resolves.toBeUndefined()
  expect(second).not.toHaveBeenCalled()

  confirm()
  await expect(first).resolves.toBe(true)
  await expect(runWalletOperation(second)).resolves.toBe(true)
  expect(second).toHaveBeenCalledOnce()
})

it('releases the wallet after a rejected operation', async () => {
  await expect(runWalletOperation(async () => { throw new Error('Rejected') })).rejects.toThrow('Rejected')
  await expect(runWalletOperation(async () => true)).resolves.toBe(true)
})
