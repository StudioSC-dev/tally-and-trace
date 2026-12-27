// Keeps a sheet (STU-998) clear of what a phone puts over it: its keyboard and the toasts. The entry form is held the same
// way on desktop (STU-996). index.css reads the lengths that are set here (`.sheet-panel`).
import { isWide, onWidth } from '../hooks/useTopBar'
import { topDialog } from './openDialogs'
import { MAX_VISIBLE_TOASTS, TOAST_ROOM_GAP_PX } from './Toast'

/** The room kept between a field and the title. */
const ROOM = 8

/** Scrolls the field that has the focus to between the title and the buttons. */
function showFocused(place: HTMLElement): void {
  const field = document.activeElement
  if (!field || !place.contains(field) || field.closest('.dialog-head')) return
  let fields = field.parentElement
  while (fields && !(fields.scrollHeight > fields.clientHeight && getComputedStyle(fields).overflowY === 'auto')) fields = fields.parentElement
  if (!fields || !place.contains(fields)) return
  const [box, seen] = [field.getBoundingClientRect(), fields.getBoundingClientRect()]
  // The title may be among what scrolls, and stays at the top of it.
  const head = fields.querySelector('.dialog-head')
  const above = box.top - ROOM - (head ? head.getBoundingClientRect().bottom : seen.top)
  // More than that at the bottom, where the fields end higher and toasts may stand over them.
  const below = box.bottom + parseFloat(getComputedStyle(fields).paddingBottom) - seen.bottom
  // One that is higher than its room shows its top.
  if (above < 0) fields.scrollTop += above
  else if (below > 0) fields.scrollTop += Math.min(above, below)
}

/**
 * Keeps `place`, which holds the panel, on what is seen of the window: less than all of it while a phone's keyboard is
 * up, and further down when the page was pushed up for it. Without `visualViewport` it is the whole window. From 768px
 * only for the entry form, `atEdge` (index.css says what it reads, and the toasts read the entry form's). Returns what ends it.
 */
export function fitToView(place: HTMLElement, atEdge: boolean): () => void {
  const root = document.documentElement
  const view = window.visualViewport
  let [wide, high] = [0, Infinity]
  const fit = () => {
    if (isWide() && !atEdge) {
      for (const held of ['top', 'height', '--view', '--below']) place.style.removeProperty(held)
      return
    }
    // Pinched larger: the reader looks around in the form, which stays as it is.
    if (!view || view.scale > 1) return
    const top = Math.max(0, view.offsetTop)
    const below = `${Math.max(0, (place.parentElement?.clientHeight ?? 0) - top - view.height)}px`
    place.style.top = `${top}px`
    place.style.height = `${view.height}px`
    place.style.setProperty('--view', `${view.height}px`)
    place.style.setProperty('--below', below)
    if (atEdge) root.style.setProperty('--entry-below', below)
    // With more room than before what is being read stays, whatever has the focus.
    if (view.height < high || view.width !== wide) showFocused(place)
    ;[wide, high] = [view.width, view.height]
  }
  // Not for a button that is being pressed: moved from under the pointer, it would lose the press. Nor when the focus comes
  // back from a question, which leaves what is under it where it was.
  const onFocus = ({ relatedTarget }: FocusEvent) => {
    if ((atEdge || !isWide()) && relatedTarget instanceof Node && place.contains(relatedTarget) && document.activeElement?.matches(':focus-visible')) showFocused(place)
  }
  fit()
  view?.addEventListener('resize', fit)
  view?.addEventListener('scroll', fit)
  const stop = onWidth(fit)
  place.addEventListener('focusin', onFocus)
  return () => {
    view?.removeEventListener('resize', fit)
    view?.removeEventListener('scroll', fit)
    stop()
    place.removeEventListener('focusin', onFocus)
    if (atEdge) root.style.removeProperty('--entry-below')
  }
}

/**
 * Keeps the room that the toasts have taken since the sheet opened, as an empty end of what scrolls: that of the folded
 * stack, which stays when they go, so nothing moves under a finger (`--sheet-room`). Returns what ends it.
 */
export function keepToastRoom(place: HTMLElement): () => void {
  const root = document.documentElement
  let most = 0
  const keep = () => {
    const stack = document.querySelector('.toast-stack')
    if (!stack) return
    // Read from the stack itself, which may be lower now that a sheet is open.
    const room = root.clientHeight - stack.getBoundingClientRect().top + TOAST_ROOM_GAP_PX
    const unfolded = stack.querySelectorAll('[data-toast-key]').length > MAX_VISIBLE_TOASTS
    if (room <= most || (unfolded && most > 0)) return
    most = room
    place.style.setProperty('--sheet-room', `${room}px`)
  }
  keep()
  const observer = new MutationObserver(keep)
  observer.observe(root, { attributeFilter: ['style'] })
  return () => observer.disconnect()
}

/**
 * Keeps what is scrolled to clear of the head, which stays at the top of the same part (`--head`), and marks a title that
 * fits, by which the sheet can be dragged. One that doesn't is scrolled. It is looked at again when its words change too:
 * at its highest it can overflow without a change of size.
 */
export function measureHead(place: HTMLElement): () => void {
  const head = place.querySelector<HTMLElement>('.dialog-head')
  if (!head) return () => undefined
  const look = () => {
    place.style.setProperty('--head', `${head.offsetHeight}px`)
    const title = head.querySelector('h2')
    title?.toggleAttribute('data-fits', title.scrollHeight <= title.clientHeight)
  }
  const [sizes, words] = [new ResizeObserver(look), new MutationObserver(look)]
  for (const part of [head, ...head.querySelectorAll('h2')]) sizes.observe(part)
  words.observe(head, { childList: true, characterData: true, subtree: true })
  return () => {
    sizes.disconnect()
    words.disconnect()
  }
}

/**
 * When what has the focus goes, the library gives it to the window's first control. On a phone that can be the "Close" which
 * only a phone has, so it goes on to the control that has it from 768px.
 *
 * That "Close" goes from 768px. If it had the focus, the window gets it back before that is drawn, and
 * once all that goes with it has gone: the control that would have it can be one of them.
 */
export function passFocusOn(place: HTMLElement): () => void {
  let last = document.activeElement
  const onFocus = ({ target }: FocusEvent) => {
    const gone = last?.isConnected === false
    last = target as Element
    if (gone && last.matches('[data-sheet-close]')) topDialog()?.focusInside()
  }
  place.addEventListener('focusin', onFocus)
  const stop = onWidth(() => {
    if (isWide() && last?.matches('[data-sheet-close]')) requestAnimationFrame(() => {
      const top = topDialog()
      if (document.activeElement === document.body && top && place.contains(top.panel)) top.focusInside()
    })
  })
  return () => {
    place.removeEventListener('focusin', onFocus)
    stop()
  }
}
