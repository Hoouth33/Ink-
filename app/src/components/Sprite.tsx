import type { MarketId } from '../config/markets'

const LOOKS: { back: string; front: string; spot: string }[] = [
  { back: '#1b3fd6', front: '#fff', spot: '#0a0d14' },
  { back: '#fff', front: '#0a0d14', spot: '#1b3fd6' },
  { back: '#5c7bff', front: '#0a0d14', spot: '#fff' },
  { back: '#0a0d14', front: '#fff', spot: '#5c7bff' },
  { back: '#dfe6ff', front: '#0a0d14', spot: '#fff' },
]
const SEED: Record<MarketId, number> = { wired: 4, quotron: 21, siphon: 47 }

function hash(x: number, y: number, seed: number) {
  const n = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453
  return n - Math.floor(n)
}

/** A small mirrored figure that stands for an NFT. Drawn from a seed: it is not anyone's art. */
export function Sprite({ market, n = 0, look = 0 }: { market: MarketId; n?: number; look?: number }) {
  const { back, front, spot } = LOOKS[look]
  const seed = SEED[market] + n * 4
  const cells = []
  for (let y = 1; y < 9; y++)
    for (let x = 1; x < 5; x++) {
      const eye = y === 4 && x === 3
      if (!eye && hash(x, y, seed) <= (x > 2 ? 0.24 : 0.42)) continue
      const fill = eye || hash(x, y, seed + 9) > 0.84 ? spot : front
      for (const at of [x, 9 - x]) cells.push(<rect key={`${at}-${y}`} x={at} y={y} width="1.05" height="1.05" fill={fill} />)
    }
  return (
    <svg className="sprite" viewBox="0 0 10 10" aria-hidden>
      <rect width="10" height="10" fill={back} />
      {cells}
    </svg>
  )
}
