import type { ReactNode } from 'react'

/** One line of an item's details: what it is, and its value at the end of the line. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2" data-fact={label}>
      <dt className="shrink-0 text-muted">{label}</dt>
      <dd className="flex min-w-0 flex-col items-end text-right break-words text-ink">{children}</dd>
    </div>
  )
}
