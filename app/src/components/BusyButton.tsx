import { m, type HTMLMotionProps } from 'framer-motion'
import type { ReactNode } from 'react'

type Props = HTMLMotionProps<'button'> & { pending?: boolean; pendingLabel?: ReactNode }

export function BusyButton({ pending, pendingLabel = 'Working…', disabled, children, ...props }: Props) {
  return (
    <m.button type="button" {...props} disabled={disabled || pending} aria-busy={pending || undefined}
      whileTap={disabled || pending ? undefined : { scale: 0.98 }}
    >
      {pending ? <><span className="spinner button-spinner" aria-hidden="true" />{pendingLabel}</> : children}
    </m.button>
  )
}
