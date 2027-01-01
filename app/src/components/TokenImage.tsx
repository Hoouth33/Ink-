import type { MarketId } from '../config/markets'

/** The collection's own artwork, served from public/tokens. Decorative: the symbol sits beside it. */
export function TokenImage({ market }: { market: MarketId }) {
  return (
    <img
      className="token-image"
      src={`${import.meta.env.BASE_URL}tokens/${market}.svg`}
      alt=""
      aria-hidden
      width="128"
      height="128"
      loading="lazy"
      decoding="async"
    />
  )
}
