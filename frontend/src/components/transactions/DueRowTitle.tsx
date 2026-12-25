import type { ReactNode } from 'react'

interface Props {
  children: ReactNode
  /**
   * Opens the record behind the row (STU-811). The title becomes a button named after the row, and its hit area
   * stretches over the whole row (`.row-open`, as `Row` draws it), so a click anywhere but the row's own controls
   * opens it. Absent: the row has no usable target, and the title is plain text.
   */
  onOpen?: (() => void) | undefined
  className?: string
  'data-testid'?: string
}

/**
 * A Due and overdue row's title: the row's one opener when it has a target, otherwise its plain name. The row's own
 * buttons stay its siblings, never inside it, and sit above the stretched area (`.row-opener`), so each does only its
 * own job. The row passes `dueRowOpenerClass(onOpen)` on its `<li>`.
 */
export function DueRowTitle({ children, onOpen, className = 'text-sm font-medium text-ink', 'data-testid': testId }: Props) {
  if (onOpen === undefined) {
    return (
      <p className={className} data-testid={testId}>
        {children}
      </p>
    )
  }
  // The button sits inside the title's paragraph, so the row keeps the markup it had as plain text (its first `<p>` is
  // still its name) and the button inherits the title's type.
  return (
    <p className={className} data-testid={testId}>
      <button type="button" className="row-open align-top text-left" data-row-title onClick={onOpen}>
        {children}
      </button>
    </p>
  )
}
