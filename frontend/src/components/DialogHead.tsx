import type { ReactNode, Ref } from 'react'
import { Button } from './Button'
import { Icon } from './Icon'

interface CloseProps {
  onClose: () => void
  disabled?: boolean
  /** For a window that opens with the focus on it. */
  ref?: Ref<HTMLButtonElement>
  /** Not what a window opens on: the first focus goes to the control after it (`Dialog`). */
  passedOver?: boolean
  className?: string
  'data-testid'?: string
}

/** The X that closes a window or a sheet: one look, and one name, "Close". */
export function CloseButton({ onClose, passedOver, className = '', ...rest }: CloseProps) {
  return (
    <Button variant="quiet" onClick={onClose} aria-label="Close" className={`min-h-11 min-w-11 !p-0 text-muted ${className}`} data-sheet-close={passedOver ? '' : undefined} {...rest}>
      <Icon name="close" />
    </Button>
  )
}

interface Props {
  /** How the title row is laid out. */
  className?: string
  /** What the X at the end of the row does. A question, with its own two buttons, leaves it out. */
  onClose?: () => void
  closeDisabled?: boolean
  closeRef?: Ref<HTMLButtonElement>
  passedOver?: boolean
  closeTestId?: string
  children: ReactNode
}

/**
 * The title row of a window: its title, then the X that closes it, over the end of the title's first line. Every
 * `Dialog` but a question starts with one. On a phone, where the window is a sheet, the handle is over it and both stay
 * at the top while the rest scrolls (index.css, `.dialog-head`).
 */
export function DialogHead({ className = 'flex items-start justify-between gap-4', onClose, closeDisabled, closeRef, passedOver, closeTestId, children }: Props) {
  return (
    <div className="dialog-head">
      <div className="sheet-handle" aria-hidden="true" />
      <div className={className}>
        {onClose ? <div className="min-w-0 flex-1">{children}</div> : children}
        {onClose && (
          <CloseButton ref={closeRef} onClose={onClose} disabled={closeDisabled} passedOver={passedOver} data-testid={closeTestId} className="-my-2 -mr-2 self-start" />
        )}
      </div>
    </div>
  )
}
