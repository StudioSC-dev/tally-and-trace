import { useEffect, useLayoutEffect, useRef } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode, RefObject } from 'react'
import { Dialog as AriaDialog } from 'react-aria-components/Dialog'
import { Modal, ModalOverlay } from 'react-aria-components/Modal'
import { focusablesIn } from './accountOverlay'
import { addOpenDialog, topDialog } from './openDialogs'
import { OverlayHostContext, useOverlayHostSurface } from './OverlayHost'
import { sheetCode } from './sheetCode'
import type { Unsaved } from './unsaved'
import { showWindow } from './windowMoves'

type Named =
  | { 'aria-label': string; 'aria-labelledby'?: undefined }
  | { 'aria-labelledby': string; 'aria-label'?: undefined }

/** What it holds that can be lost, from `useUnsaved`: Escape then closes it by way of that, which asks first. Or `null` and how it closes. */
export type Holds = { values: Unsaved; onClose?: undefined } | { values: null; onClose: () => void }

type DialogProps = Named & Holds & {
  /** Whether a press on the dark area closes it. */
  closesOutside?: boolean
  /** Work in progress: Escape and a press outside do nothing. */
  busy?: boolean
  /** Open but not shown yet: what is behind is switched off and Escape works, with nothing on the screen. */
  unseen?: boolean
  /** The control that takes focus when it opens: the first enabled one when left out, `panel` for the panel itself. */
  initialFocus?: RefObject<HTMLElement | null> | 'panel'
  /** What takes focus when it closes. The element that had it when the dialog opened is used when this gives nothing. */
  returnFocus?: () => HTMLElement | null | undefined
  role?: 'dialog' | 'alertdialog'
  'aria-describedby'?: string
  'aria-busy'?: 'true' | undefined
  /** A question: above the toasts too, which wait until it is answered. */
  question?: boolean
  /** What else it does while it is open: called with what holds the panel as it opens, and what it returns as it closes. */
  moves?: (middle: HTMLElement) => () => void
  /** The entry form's (STU-996): at the right edge on desktop and at the bottom on a phone, as high as `.entry-overlay` says. */
  atEdge?: boolean
  /** The panel's widest, such as `max-w-md`. */
  width?: string
  /** The panel's padding and the space between its parts. `dialog-pad` is `p-6` less the border, for the forms that need the room. */
  className?: string
  overlayTestId?: string
  'data-testid'?: string
  children: ReactNode
}

/** Moves focus to `target`. False when it cannot take it. */
function takesFocus(target: HTMLElement | null | undefined): boolean {
  target?.focus()
  return target !== null && target !== undefined && document.activeElement === target
}

/**
 * Runs `onLeave` as the dialog closes. It is drawn inside the library's parts, so that it runs after they let go of the
 * focus, and before the next dialog in a chain reads what has it.
 */
function OnLeave({ onLeave }: { onLeave: RefObject<(() => void) | null> }) {
  useLayoutEffect(() => () => onLeave.current?.(), [onLeave])
  return null
}

/**
 * The one pop-up, on React Aria: a panel over the dimmed page. While it is open the page behind can't be reached or
 * scrolled, focus stays inside and goes back to the opener on closing, and Escape closes the one on top. The toasts stay
 * usable over it. Render it only while it is open.
 *
 * The library draws it on `<body>`, switches off what is behind, stops the scroll and answers Escape. Ours are the
 * first focus and the return (the library returns a frame later, too late for one dialog that follows another), Tab
 * (the library's skips the parts of a date field), and Escape while focus is on a toast or nowhere.
 */
export function Dialog({
  onClose, values, closesOutside = false, busy = false, unseen = false, initialFocus, returnFocus, role = 'dialog', question = false, moves, atEdge = false,
  width = 'max-w-md', className = 'space-y-4 p-5 sm:p-6', overlayTestId, 'aria-busy': ariaBusy, children, ...panelProps
}: DialogProps) {
  const panel = useRef<HTMLElement>(null)
  const middle = useRef<HTMLDivElement>(null)
  /** On a phone, what takes a press beside the sheet. */
  const dim = useRef<HTMLDivElement>(null)
  const host = useOverlayHostSurface()
  /** Escape, and a press outside when `closesOutside`. */
  const dismiss = () => {
    if (!busy) (values?.close ?? onClose)?.()
  }
  const latest = useRef({ busy, dismiss })
  latest.current = { busy, dismiss }
  const returnTo = useRef(returnFocus)
  returnTo.current = returnFocus
  const onLeave = useRef<(() => void) | null>(null)

  useLayoutEffect(() => {
    if (panel.current) return values?.attach(panel.current)
  }, [values])

  // Out here, not in the panel, so that it runs once the library knows of the panel. Before that, a dialog underneath
  // takes the focus back.
  useLayoutEffect(() => {
    const shown = panel.current
    if (!shown) return
    const opener = document.activeElement
    const focusInside = () => {
      const wanted = initialFocus === 'panel' ? shown : initialFocus?.current
      // Not an X that is passed over: the first field, as in the middle of the window.
      const first = focusablesIn(shown).find((control) => control.dataset.sheetClose === undefined)
      if (!takesFocus(wanted) && !takesFocus(first)) shown.focus()
    }
    focusInside()
    const remove = addOpenDialog({ panel: shown, focusInside, cancel: question ? () => latest.current.dismiss() : undefined })
    const toasts = question ? document.querySelector('[data-toast-host]') : null
    toasts?.setAttribute('inert', '')
    onLeave.current = () => {
      onLeave.current = null
      const onTop = topDialog()?.panel === shown
      remove()
      toasts?.removeAttribute('inert')
      if (!onTop) return
      const given = returnTo.current?.()
      const target = given?.isConnected ? given : opener
      const below = topDialog()
      if (!(target instanceof HTMLElement) || !target.isConnected || (below && !below.panel.contains(target))) {
        below?.focusInside()
        return
      }
      // The library switches the page behind back on a moment later, and until then it can't take focus.
      for (let el = target.closest('[inert]'); el; el = el.closest('[inert]')) el.removeAttribute('inert')
      // A question leaves what is under it where it was scrolled.
      target.focus({ preventScroll: question })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as it opens
  }, [])

  // After the first focus, which would scroll to a panel that is not in its place yet.
  useLayoutEffect(() => {
    if (!question && !unseen && middle.current) return showWindow(middle.current, atEdge)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as it is first seen
  }, [unseen])
  useLayoutEffect(() => {
    if (middle.current) return moves?.(middle.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as it opens
  }, [])

  useLayoutEffect(() => {
    if (question) return
    let end: (() => void) | undefined
    const attach = () => {
      if (middle.current) end ??= sheetCode.snapshot().page?.attachSheet(middle.current, atEdge, latest)
    }
    const stop = sheetCode.subscribe(attach)
    void sheetCode.ask()
    attach()
    return () => {
      stop()
      end?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as it opens
  }, [])

  // On the root element: after the library, which stops what it answers, and before listeners on the document.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const shown = panel.current
      if (event.key !== 'Escape' || !shown || topDialog()?.panel !== shown) return
      if (event.target instanceof Node && shown.contains(event.target)) return
      event.stopPropagation()
      latest.current.dismiss()
    }
    const root = document.documentElement
    root.addEventListener('keydown', onKey)
    return () => root.removeEventListener('keydown', onKey)
  }, [])

  const onOutside = (event: ReactMouseEvent) => {
    event.stopPropagation()
    if (closesOutside && [event.currentTarget, dim.current, middle.current].some((dark) => dark === event.target)) dismiss()
  }

  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key !== 'Tab') return
    // The library would move the focus as well.
    event.stopPropagation()
    // A phone sheet open over the dialog owns Tab until it closes.
    if (host.trapSuspended()) return
    const items = focusablesIn(panel.current)
    const [first, last] = [items[0], items[items.length - 1]]
    const active = document.activeElement
    const inside = active instanceof HTMLElement && active !== panel.current && panel.current?.contains(active)
    if (inside && active !== (event.shiftKey ? first : last)) return
    event.preventDefault()
    const next = event.shiftKey ? last : first
    if (next) next.focus()
    else panel.current?.focus()
  }

  return (
    <ModalOverlay
      isOpen
      onOpenChange={dismiss}
      className={`modal-backdrop fixed inset-0 ${question ? 'z-[100]' : 'z-[60]'} overflow-y-auto bg-scrim/60 ${unseen ? 'invisible' : ''} ${question ? '' : 'sheet-overlay'} ${atEdge ? 'entry-overlay' : ''}`}
      onClick={onOutside}
      data-testid={overlayTestId}
    >
      {!question && <div ref={dim} className="sheet-dim" />}
      <div ref={middle} className="flex min-h-full items-center justify-center" onKeyDown={onKeyDown}>
        <Modal className={question ? `w-full ${width}` : atEdge ? 'sheet-frame' : `sheet-frame w-full ${width}`}>
          <AriaDialog
            {...panelProps}
            ref={panel}
            role={role}
            className={atEdge ? 'sheet-panel entry-panel flex h-full flex-col border-line bg-surface outline-hidden md:border-l' : `${question ? '' : 'sheet-panel '}rounded border border-line bg-surface outline-hidden ${className}`}
            render={(props) => <section {...props} aria-busy={ariaBusy} />}
          >
            <OverlayHostContext.Provider value={host.value}>{children}</OverlayHostContext.Provider>
            <div ref={host.hostRef} className="contents" data-overlay-host="" />
            <OnLeave onLeave={onLeave} />
          </AriaDialog>
        </Modal>
      </div>
    </ModalOverlay>
  )
}
