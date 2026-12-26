import type { ReactNode } from 'react'

/** The title row of a window: its title, then what closes it. */
export function DialogHead({ className = 'flex items-start justify-between gap-4', children }: { className?: string; children: ReactNode }) {
  return (
    <div className="dialog-head">
      <div className={className}>{children}</div>
    </div>
  )
}
