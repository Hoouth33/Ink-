import { toInput } from '../lib/format'

type Props = {
  value: string
  onChange: (v: string) => void
  unit: string
  max?: bigint
  maxLabel?: string
  onMax?: () => void
  disabled?: boolean
  id: string
}

export function AmountInput({ value, onChange, unit, max, maxLabel, onMax, disabled, id }: Props) {
  return (
    <div className="amount">
      <input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        placeholder="0.0"
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value.replace(',', '.'))}
      />
      <span className="amount-unit">{unit}</span>
      {max !== undefined && (
        <button
          type="button"
          className="amount-max"
          disabled={disabled || max === 0n}
          onClick={() => (onMax ? onMax() : onChange(toInput(max)))}
        >
          {maxLabel ?? 'Max'}
        </button>
      )}
    </div>
  )
}
