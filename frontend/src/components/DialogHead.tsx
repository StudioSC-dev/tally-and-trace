import type { ReactNode } from 'react'
import { useTopBar } from '../hooks/useTopBar'
import { Button } from './Button'

interface Props {
  /** How the title row is laid out. */
  className?: string
  /** For a window with nothing at the top that closes it: what its Cancel or way back does. On a phone it gets a "Close" there. */
  onClose?: () => void
  /** Whenever that Cancel is. */
  closeDisabled?: boolean
  children: ReactNode
}

/**
 * The title row of a window: its title, then what closes it. Every `Dialog` but a question starts with one. On a phone,
 * where the window is a sheet, the handle is over it and both stay at the top while the rest scrolls (index.css,
 * `.dialog-head`).
 */
export function DialogHead({ className = 'flex items-start justify-between gap-4', onClose, closeDisabled, children }: Props) {
  const wide = useTopBar()
  return (
    <div className="dialog-head">
      <div className="sheet-handle" aria-hidden="true" />
      <div className={className}>
        {onClose ? <div className="min-w-0 flex-1">{children}</div> : children}
        {onClose && !wide && <Button variant="secondary" onClick={onClose} disabled={closeDisabled} data-sheet-close="">Close</Button>}
      </div>
    </div>
  )
}
