import type { ReactNode } from 'react'
import { fmt, maxBig, parseAmount, toInput } from '../lib/format'

type Props = {
  id: string
  label: string
  unit: string
  value: string
  onChange: (v: string) => void
  min?: bigint
  max: bigint
  /** the slider rounds to this many decimals; typing allows all 18 */
  decimals: number
  disabled?: boolean
  problem?: string
  children?: ReactNode
}

const STEPS = 1000n

/** An amount you can drag or type. */
export function SliderField({ id, label, unit, value, onChange, min = 0n, max, decimals, disabled, problem, children }: Props) {
  const range = maxBig(0n, max - min)
  const amount = parseAmount(value) ?? min
  const position = range === 0n ? 0 : Number((maxBig(0n, amount - min) * STEPS) / range)
  const drag = (pos: bigint) => {
    if (pos >= STEPS) return onChange(toInput(max))
    if (pos <= 0n) return onChange(toInput(min))
    const unitSize = 10n ** BigInt(18 - decimals)
    const exact = min + (range * pos) / STEPS
    onChange(toInput(maxBig(min, (exact / unitSize) * unitSize)))
  }
  return (
    <div className="slide">
      <div className="slide-top">
        <label htmlFor={id}>{label}</label>
        <span className="slide-value">
          <input
            id={id}
            className={value.length > 7 ? 'long' : undefined}
            inputMode="decimal"
            autoComplete="off"
            value={value}
            disabled={disabled}
            aria-invalid={!!problem}
            aria-describedby={problem ? `${id}-problem` : undefined}
            onChange={(e) => onChange(e.target.value)}
          />
          <span>{unit}</span>
        </span>
      </div>
      <input
        type="range"
        min={0}
        max={Number(STEPS)}
        value={Math.min(Number(STEPS), position)}
        disabled={disabled || range === 0n}
        aria-label={`${label} slider`}
        aria-valuetext={`${value} ${unit}`}
        style={{ '--fill': `${Math.min(100, position / 10)}%` } as React.CSSProperties}
        onChange={(e) => drag(BigInt(e.target.value))}
      />
      <div className="slide-ends">
        <span>{fmt(min, 2)}</span>
        <button type="button" disabled={disabled || range === 0n} onClick={() => onChange(toInput(max))}>
          Max {fmt(max, decimals)}
        </button>
        {children}
      </div>
      {problem && (
        <p className="problem" id={`${id}-problem`}>
          {problem}
        </p>
      )}
    </div>
  )
}
