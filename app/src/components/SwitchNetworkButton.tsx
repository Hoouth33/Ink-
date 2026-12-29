import { useState } from 'react'
import { toast } from 'react-toastify/unstyled'
import { useSwitchChain } from 'wagmi'
import { ink } from '../config/chain'
import { readableError } from '../lib/errors'
import { runWalletOperation, useWalletBusy } from '../lib/walletOperation'
import { BusyButton } from './BusyButton'

export function SwitchNetworkButton({ className }: { className: string }) {
  const { switchChainAsync } = useSwitchChain()
  const busy = useWalletBusy()
  const [switching, setSwitching] = useState(false)

  const switchNetwork = () => runWalletOperation(async () => {
    setSwitching(true)
    try {
      await switchChainAsync({ chainId: ink.id })
    } catch (error) {
      toast.error(readableError(error), { role: 'alert' })
    } finally {
      setSwitching(false)
    }
  })

  return (
    <BusyButton className={className} pending={switching} pendingLabel="Switching to Ink…" disabled={busy} onClick={() => void switchNetwork()}>
      Switch to Ink
    </BusyButton>
  )
}
