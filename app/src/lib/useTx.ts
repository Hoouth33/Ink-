import { useCallback, useState } from 'react'
import type { Hash } from 'viem'
import { useProtocol } from '../data/ProtocolProvider'
import { readableError } from './errors'

export type TxState =
  | { status: 'idle' }
  | { status: 'signing'; label: string }
  | { status: 'pending'; label: string; hash: Hash }
  | { status: 'success'; label: string; hash: Hash }
  | { status: 'error'; label: string; message: string; hash?: Hash }

/** Runs one transaction: wallet confirmation → pending → success / error, then refreshes reads. */
export function useTx() {
  const { wait, refresh } = useProtocol()
  const [state, setState] = useState<TxState>({ status: 'idle' })

  const run = useCallback(
    async (label: string, send: () => Promise<Hash>): Promise<boolean> => {
      setState({ status: 'signing', label })
      let hash: Hash | undefined
      try {
        hash = await send()
        setState({ status: 'pending', label, hash })
        await wait(hash)
        setState({ status: 'success', label, hash })
        return true
      } catch (err) {
        setState({ status: 'error', label, message: readableError(err), hash })
        return false
      } finally {
        refresh()
      }
    },
    [wait, refresh],
  )

  const reset = useCallback(() => setState({ status: 'idle' }), [])
  const busy = state.status === 'signing' || state.status === 'pending'
  return { state, run, reset, busy }
}
