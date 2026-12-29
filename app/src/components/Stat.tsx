import { m } from 'framer-motion'
import type { ReactNode } from 'react'
import { EASE_OUT } from '../lib/motion'

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  )
}

export function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="row">
      <span>{label}</span>
      <span>{value}</span>
    </div>
  )
}

type AlertProps = { kind: 'ok' | 'warn' | 'err' | 'info'; title: string; children?: ReactNode; id?: string; onClose?: () => void }

export function Alert({ kind, title, children, id, onClose }: AlertProps) {
  return (
    <m.div
      id={id}
      className={`alert alert-${kind}`}
      role={kind === 'err' ? 'alert' : undefined}
      initial={{ opacity: 0, y: -6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={{ duration: 0.22, ease: EASE_OUT }}
    >
      <strong>{title}</strong>
      {children && <div>{children}</div>}
      {onClose && (
        <button className="close" onClick={onClose} aria-label="Dismiss">
          ×
        </button>
      )}
    </m.div>
  )
}

/** Extra numbers for people who want them, closed by default. */
export function Details({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="details">
      <summary>{title}</summary>
      {children}
    </details>
  )
}
