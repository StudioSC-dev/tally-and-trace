import type { HTMLAttributes, Ref } from 'react'

/** The first and last rows' outer corners follow the sheet's inner corner. */
const CORNERS = '[&>:first-child]:rounded-t-[calc(var(--radius)_-_1px)] [&>:last-child]:rounded-b-[calc(var(--radius)_-_1px)]'

/**
 * One list as one surface (docs/design-system.md, "Ledger and Row"): a leaf sheet with
 * the radius, one `line` border and the panel shadow. Its children are `Row`s, ruled and square but for the sheet's corners.
 * The sheet clips nothing, so a focused row's keyboard ring (2px, 2px off the row) shows in
 * full; instead the first and last rows round their outer corners to the sheet's inner
 * radius (12px less the 1px border), which keeps a row's hover or state background
 * inside the sheet's corners.
 */
export function ListSheet({ className = '', children, ...rest }: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement> }) {
  return (
    <div data-testid="list-sheet" className={`rounded border border-line bg-surface shadow-panel ${CORNERS} ${className}`} {...rest}>
      {children}
    </div>
  )
}
