import type { ReactNode } from 'react'

interface Props {
  children: ReactNode
  /** The figure's hover text (an estimate's rate, a statement that may be low), when it has one. */
  tip?: string | undefined
  /** The row's opener (`DueRowTitle`'s `onOpen`), when it has one: a click on a figure with hover text calls it. */
  onOpen?: (() => void) | undefined
  /** Its colour. */
  className?: string
}

/**
 * A Due and overdue row's figure. One with hover text sits above the row's stretched opener (`.row-tip`), like the
 * row's own controls, so the pointer reaches it and the browser shows its text, and a click on it still opens the row.
 * Tab reaches it too, and keyboard focus shows the same text under it (STU-811).
 */
export function DueRowAmount({ children, tip, onOpen, className = 'text-ink' }: Props) {
  if (tip === undefined) {
    return (
      <p className={`text-sm font-semibold ${className}`} data-testid="due-amount">
        {children}
      </p>
    )
  }
  return (
    <p className={`row-tip text-sm font-semibold ${className}`} data-testid="due-amount" title={tip} tabIndex={0} onClick={onOpen}>
      {children}
    </p>
  )
}
