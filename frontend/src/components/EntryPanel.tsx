// The panel the entry form opens in (STU-996): at the right edge on desktop, at the bottom on a phone. Its title and its
// buttons have their places, and only the fields between them scroll. The form and the outline that holds its place are
// both drawn in it, so one takes the other's place without a move.
import { useId, useLayoutEffect, useRef } from 'react'
import type { ReactNode, RefObject } from 'react'
import { Button } from './Button'
import { Dialog } from './Dialog'
import { DialogHead } from './DialogHead'
import type { Holds } from './Dialog'
import { showEntryForm } from './entryFormMoves'
import { ENTRY_FOOTER, measureFooter } from './entryPlace'
import { Icon } from './Icon'

type EntryPanelProps = Holds & {
  title: string
  /** As `Dialog`'s. */
  returnFocus?: () => HTMLElement | null | undefined
  initialFocus?: RefObject<HTMLElement | null>
  'aria-busy'?: 'true' | undefined
  children: ReactNode
}

export function EntryPanel({ title, children, ...dialog }: EntryPanelProps) {
  const titleId = useId()
  return (
    <Dialog moves={showEntryForm} atEdge aria-labelledby={titleId} {...dialog}>
      <DialogHead className="flex shrink-0 items-center justify-between gap-3 py-2 pl-5 pr-2">
        <h2 id={titleId} className="text-xl font-semibold text-ink">{title}</h2>
        <Button variant="quiet" onClick={dialog.values ? dialog.values.close : dialog.onClose} aria-label="Close" className="min-h-11 min-w-11 !p-0 text-muted">
          <Icon name="close" />
        </Button>
      </DialogHead>
      {children}
    </Dialog>
  )
}

/** The row of buttons, always in view, with what the form says about a save over them. */
export function EntryFooter({ children }: { children: ReactNode }) {
  const footer = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => (footer.current ? measureFooter(footer.current) : undefined), [])
  return <div ref={footer} className={ENTRY_FOOTER} data-entry-buttons="">{children}</div>
}
