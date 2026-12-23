import type { ReactNode } from 'react'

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

export function Alert({ kind, title, children, id }: { kind: 'warn' | 'err' | 'info'; title: string; children?: ReactNode; id?: string }) {
  return (
    <div id={id} className={`alert alert-${kind}`} role={kind === 'err' ? 'alert' : undefined}>
      <strong>{title}</strong>
      {children && <div>{children}</div>}
    </div>
  )
}

/** Extra numbers for people who want them, closed by default. */
export function Details({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="card details">
      <summary>{title}</summary>
      {children}
    </details>
  )
}
