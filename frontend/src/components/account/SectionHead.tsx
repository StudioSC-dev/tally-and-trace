import type { ReactNode } from 'react'

/** The head of a panel on the account's page: its title, a line about it, and its main action. */
export function SectionHead({ id, title, about, children }: { id: string; title: string; about?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 p-4 sm:p-6">
      <div className="min-w-0">
        <h2 id={id} className="text-xl font-semibold text-ink">{title}</h2>
        {about}
      </div>
      {children}
    </div>
  )
}
