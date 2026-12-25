import type { ReactNode, Ref } from 'react'

interface SectionHeadProps {
  id: string
  title: string
  about?: ReactNode
  /** For a panel that puts focus on its title when what had it goes. */
  titleRef?: Ref<HTMLHeadingElement>
  children?: ReactNode
}

/** The head of a panel on the account's page: its title, a line about it, and its main action. */
export function SectionHead({ id, title, about, titleRef, children }: SectionHeadProps) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 p-4 sm:p-6">
      <div className="min-w-0">
        <h2 id={id} ref={titleRef} tabIndex={titleRef ? -1 : undefined} className="text-xl font-semibold text-ink focus:outline-hidden">{title}</h2>
        {about}
      </div>
      {children}
    </div>
  )
}
