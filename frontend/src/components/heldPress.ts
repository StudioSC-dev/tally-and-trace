// Keeps a window in its place while something in it is pressed (STU-996). A window is centred over the toasts, or stands
// on a phone's keyboard, so it moves when one comes or goes, and what it says can change while it is open. A button that
// moved on under the pointer would miss the release, and with it the click.
import { awayBy } from './windowMoves'

/** A finger's click comes a moment after its release. */
const CLICK_MS = 500
const PRESSED = 'button, a, input, label'

/** What is held already, by a window that has more to do once it is let go of. */
const held = new WeakSet<HTMLElement>()

/**
 * For a sheet (sheet.ts) and for `Dialog`'s `moves`, given what holds the panel. From the press to its click the panel
 * keeps its place and size, a toast that comes up can't get between, and what is pressed keeps its place in the part that
 * scrolls (`data-window-scrolls`, or a sheet's panel). It takes its new place after. Only the first finger down clicks, so
 * the others neither hold it nor let it go. `after` is called once it is let go of, and `holds` says whether a press holds
 * it now: a window that scrolls with what is around it would go back to its top. Returns what ends it.
 */
export function holdForPress(middle: HTMLElement, after?: () => void, holds: () => boolean = () => true): () => void {
  if (held.has(middle)) return () => undefined
  held.add(middle)
  let letGo = (): void => undefined

  const hold = ({ isPrimary, button, target }: PointerEvent) => {
    const pressed = target instanceof Element ? target.closest(PRESSED) : null
    const frame = middle.firstElementChild
    const panel = frame?.firstElementChild
    if (!holds() || !isPrimary || button !== 0 || !pressed || !(frame instanceof HTMLElement) || !(panel instanceof HTMLElement)) return
    letGo()

    const { left, top, width, height } = frame.getBoundingClientRect()
    // A sheet that is still coming up is drawn away from its place.
    const [right, down] = awayBy(frame)
    // With animations off every change of size still takes one frame, starting from the whole window's width.
    for (const { style } of [frame, panel]) style.transition = 'none'
    Object.assign(frame.style, { position: 'fixed', left: `${left - right}px`, top: `${top - down}px`, width: `${width}px`, height: `${height}px`, maxWidth: 'none' })
    // A sheet ends with the toasts' room, which can grow.
    Object.assign(panel.style, { height: '100%', maxHeight: 'none', paddingBottom: getComputedStyle(panel).paddingBottom })
    const toasts = document.querySelector<HTMLElement>('[data-toast-host]')
    if (toasts) toasts.style.pointerEvents = 'none'

    const scroller = pressed.closest('[data-window-scrolls], .overscroll-contain, .sheet-panel')
    const place = pressed.getBoundingClientRect().top
    const observer = new ResizeObserver(() => {
      if (scroller && pressed.isConnected) scroller.scrollTop += pressed.getBoundingClientRect().top - place
    })
    for (const part of scroller?.children ?? []) observer.observe(part)

    const listening = new AbortController()
    const { signal } = listening
    let timer: ReturnType<typeof setTimeout> | undefined
    letGo = () => {
      if (signal.aborted) return
      listening.abort()
      clearTimeout(timer)
      observer.disconnect()
      Object.assign(frame.style, { position: '', left: '', top: '', width: '', height: '', maxWidth: '' })
      Object.assign(panel.style, { height: '', maxHeight: '', paddingBottom: '' })
      for (const { style } of [frame, panel]) style.transition = ''
      if (toasts) toasts.style.pointerEvents = ''
      after?.()
    }
    window.addEventListener('click', () => letGo(), { capture: true, signal })
    window.addEventListener('pointerup', (event) => {
      if (event.isPrimary) timer = setTimeout(letGo, CLICK_MS)
    }, { capture: true, signal })
    window.addEventListener('pointercancel', (event) => {
      if (event.isPrimary) letGo()
    }, { capture: true, signal })
    // A window that loses the focus may never hear of the release. A field's blur doesn't come here.
    window.addEventListener('blur', () => letGo(), { signal })
  }

  middle.addEventListener('pointerdown', hold, true)
  return () => {
    middle.removeEventListener('pointerdown', hold, true)
    held.delete(middle)
    letGo()
  }
}
