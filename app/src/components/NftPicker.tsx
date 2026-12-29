import { useProtocol } from '../data/ProtocolProvider'
import { toInput, WAD } from '../lib/format'
import { nftChoices } from '../lib/loan'

/** People think in NFTs, the contract in tokens: one ordinary NFT is one token that is already in the wallet. */
export function NftPicker({ value, onPick, disabled }: { value: bigint | undefined; onPick: (v: string) => void; disabled: boolean }) {
  const { snapshot, market } = useProtocol()
  const { symbol, nft } = market
  const user = snapshot?.user
  const inVault = user?.collateral ?? 0n
  const choices = nftChoices(user?.wiredBalance ?? 0n)
  return (
    <details className="nfts">
      <summary>Use NFTs</summary>
      <p>
        <strong>Have a {nft.one}?</strong> Each one that is {nft.plain} comes with 1 {symbol}, already in your wallet. You
        leave the token, and its NFT goes with it.
      </p>
      {choices.length > 0 && (
        <div className="quick" role="group" aria-label={`How many ${nft.many} to use`}>
          {choices.map(({ count, label }) => {
            const amount = inVault + BigInt(count) * WAD
            return (
              <button key={label} type="button" disabled={disabled} aria-pressed={value === amount} onClick={() => onPick(toInput(amount))}>
                {label}
              </button>
            )
          })}
        </div>
      )}
    </details>
  )
}
