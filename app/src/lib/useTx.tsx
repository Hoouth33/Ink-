import { useState } from 'react'
import { toast } from 'react-toastify/unstyled'
import type { Hash } from 'viem'
import { txUrl } from '../config/chain'
import { ConfirmationUnknown } from '../config/wagmi'
import { useProtocol } from '../data/ProtocolProvider'
import { readableError } from './errors'
import { runWalletOperation, useWalletBusy } from './walletOperation'

type Step = { label: string; send: () => Promise<Hash> }
type TxOptions = {
  mode: 'mock' | 'chain'
  wait: (hash: Hash) => Promise<Hash | void>
  refresh: () => void | Promise<unknown>
}

function message(title: string, detail: string, mode: TxOptions['mode'], hash?: Hash) {
  return (
    <div className="transaction-toast">
      <strong>{title}</strong>
      <p>{detail}</p>
      {mode === 'mock' ? <small>Demo transaction</small> : hash && (
        <a href={txUrl(hash)} target="_blank" rel="noreferrer">View on Ink Explorer</a>
      )}
    </div>
  )
}

export function useTx(options?: TxOptions) {
  const protocol = useProtocol()
  const { mode, wait, refresh } = options ?? protocol
  const busy = useWalletBusy()
  const [progress, setProgress] = useState<{ label: string; steps: string[]; current: number }>()

  const runSteps = async (label: string, steps: Step[]) => (await runWalletOperation(async () => {
    const preparing = mode === 'mock' ? 'Simulating this transaction…' : 'Confirm in your wallet when prompted.'
    const id = toast.loading(message(label, preparing, mode), { closeOnClick: false, draggable: false })
    const labels = steps.map((step) => step.label)
    let hash: Hash | undefined
    let confirmed = 0

    try {
      for (const step of steps) {
        hash = undefined
        const stepLabel = steps.length > 1 ? `Step ${confirmed + 1} of ${steps.length}: ${step.label}. ` : ''
        setProgress({ label, steps: labels, current: confirmed })
        toast.update(id, { render: message(label, stepLabel + preparing, mode), delay: 0 })
        hash = await step.send()
        toast.update(id, { render: message(label, stepLabel + 'Waiting for confirmation…', mode, hash), delay: 0 })
        hash = (await wait(hash)) ?? hash
        confirmed++
      }
      toast.update(id, {
        render: message(label, steps.length > 1 ? `All ${confirmed} transactions confirmed.` : 'Transaction confirmed.', mode, hash),
        type: 'success',
        isLoading: false,
        autoClose: 6500,
        closeButton: true,
        delay: 0,
      })
      return true
    } catch (error) {
      const unknown = error instanceof ConfirmationUnknown
      const detail = confirmed > 0 ? `${confirmed} of ${steps.length} steps confirmed. ` : ''
      toast.update(id, {
        render: message(unknown ? 'Confirmation unavailable' : `${label} failed`, detail + readableError(error), mode, hash),
        type: unknown ? 'warning' : 'error',
        role: 'alert',
        isLoading: false,
        autoClose: false,
        closeButton: true,
        delay: 0,
      })
      return false
    } finally {
      // A failed refresh must not turn a confirmed on-chain transaction into a failed one.
      try { await refresh() } catch { /* Query state reports the read failure. */ }
      setProgress(undefined)
    }
  })) ?? false

  const run = (label: string, send: Step['send']) => runSteps(label, [{ label, send }])
  return { progress, busy, run, runSteps }
}
