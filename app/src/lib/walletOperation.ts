import { useSyncExternalStore } from 'react'

let busy = false
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function setBusy(value: boolean) {
  busy = value
  listeners.forEach((listener) => listener())
}

export const useWalletBusy = () => useSyncExternalStore(subscribe, () => busy)

/** Acquire synchronously so two clicks in the same render cannot both reach the wallet. */
export async function runWalletOperation<T>(operation: () => Promise<T>): Promise<T | undefined> {
  if (busy) return undefined
  setBusy(true)
  try {
    return await operation()
  } finally {
    setBusy(false)
  }
}
