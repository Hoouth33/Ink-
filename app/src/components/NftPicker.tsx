import { useProtocol } from '../data/ProtocolProvider'
import { toInput, WAD } from '../lib/format'
import { nftChoices } from '../lib/loan'

/** People think in NFTs, the contract in tokens: one ordinary NFT is one token that is already in the wallet. SIPHON's creature is separate, so there the picker only explains that. */
export function NftPicker({ value, onPick, disabled }: { value: bigint | undefined; onPick: (v: string) => void; disabled: boolean }) {
  const { snapshot, market } = useProtocol()
  const { symbol, nft } = market
  const user = snapshot?.user
  const inVault = user?.collateral ?? 0n
  const choices = nftChoices(user?.wiredBalance ?? 0n)
  if (!market.nftLinked)
    return (
      <details className="nfts">
        <summary>Have a {nft.one}?</summary>
        <p>
          <strong>The creature itself cannot be left here.</strong> Only the fungible {symbol} coin is collateral. A{' '}
          {nft.one} is an ERC-721 that stays in your wallet; converting it back through its own contract returns 0.95{' '}
          {symbol} and burns 5%, and that conversion is outside Inkpawn.
        </p>
      </details>
    )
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
