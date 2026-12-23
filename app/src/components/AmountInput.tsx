import { toInput } from '../lib/format'

const PARTS: [string, bigint][] = [
  ['25%', 4n],
  ['50%', 2n],
]

type Props = {
  value: string
  onChange: (v: string) => void
  unit: string
  max?: bigint
  onMax?: () => void
  disabled?: boolean
  id: string
  /** set when the typed amount cannot be used */
  problem?: string
}

export function AmountInput({ value, onChange, unit, max, onMax, disabled, id, problem }: Props) {
  return (
    <>
    <div className="amount">
      <input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        placeholder="0.0"
        value={value}
        disabled={disabled}
        aria-invalid={!!problem}
        aria-describedby={problem ? `${id}-problem` : undefined}
        onChange={(e) => onChange(e.target.value)}
      />
      <span className="amount-unit">{unit}</span>
    </div>
      {max !== undefined && (
        <div className="quick">
          {PARTS.map(([label, part]) => (
            <button key={label} type="button" disabled={disabled || max < part} onClick={() => onChange(toInput(max / part))}>
              {label}
            </button>
          ))}
          <button type="button" disabled={disabled || max === 0n} onClick={() => (onMax ? onMax() : onChange(toInput(max)))}>
            Max
          </button>
        </div>
      )}
    </>
  )
}
