// A window whose title and buttons keep their place while what is between them scrolls (STU-996). On a short screen, or
// over a phone's keyboard, those two can leave nothing between them. Then all of it scrolls, the buttons too.

/** The least room between the title and the buttons that is still of use. */
const LEAST = 200
/** On the one part that scrolls (heldPress.ts reads it too). */
const SCROLLS = 'data-window-scrolls'

/** The classes of the box around the three parts, and of the one between the title and the buttons. */
export const WINDOW_PARTS = 'flex min-h-0 flex-1 flex-col data-window-scrolls:overflow-y-auto data-window-scrolls:overscroll-contain'
export const WINDOW_BETWEEN =
  'grow shrink-0 basis-auto data-window-scrolls:min-h-0 data-window-scrolls:flex-1 data-window-scrolls:overflow-y-auto data-window-scrolls:overscroll-contain'

/**
 * Keeps the window in what is seen of the screen, and picks the part that scrolls: `parts` holds the title, what is
 * between, which starts with `data-window-scrolls`, and the buttons if there are any. `middle` is what `Dialog`'s `moves`
 * is given. `fit` does it again: call it after each render, and once a press is over, because nothing changes in the
 * middle of one.
 */
export function fitParts(middle: HTMLElement, parts: HTMLElement): { fit: () => void; end: () => void } {
  const panel = parts.parentElement
  const view = window.visualViewport
  let highest = Infinity
  /** Where what is between stood in the window when it was last read, and how high the window was. */
  let read = { place: 0, height: 0 }

  const placeOf = (part: Element | null | undefined): number => (part && panel ? part.getBoundingClientRect().top - panel.getBoundingClientRect().top : 0)
  const setScroller = (whole: boolean) => {
    const [title, between, buttons] = parts.children
    const [from, to] = whole ? [between, parts] : [parts, between]
    if (!from || !to || to.hasAttribute(SCROLLS)) return
    // The line being read stays where it is, or on a short screen what has the focus: it may be one of the buttons.
    const content = between?.firstElementChild
    const focused = document.activeElement
    const anchor = whole && focused && focused !== parts && parts.contains(focused) && !title?.contains(focused) ? focused : content
    // A window that grew may have scrolled back by itself already, for want of more to show.
    const place = whole ? placeOf(anchor) : read.place
    from.removeAttribute(SCROLLS)
    from.scrollTop = 0
    to.setAttribute(SCROLLS, '')
    to.scrollTop += placeOf(anchor) - place
    // A refusal by the buttons may be why there is no room, and it has to be seen.
    if (whole && buttons?.querySelector('[role="alert"]')) buttons.scrollIntoView({ block: 'nearest' })
  }

  const fit = () => {
    if (!panel) return
    // Held in its place by a press, it has no greatest height.
    const height = parseFloat(getComputedStyle(panel).maxHeight)
    if (Number.isNaN(height)) return
    const [title, between, buttons] = parts.children
    const taken = [title, buttons].reduce((sum, part) => sum + (part instanceof HTMLElement ? part.offsetHeight : 0), panel.offsetHeight - panel.clientHeight)
    setScroller(height - taken < LEAST)
    // Less of it is seen than before, so what is typed in may be out of sight.
    const field = document.activeElement
    if (height < highest && between?.contains(field) && field?.matches('input, select, textarea')) field.scrollIntoView({ block: 'nearest' })
    highest = height
    read = { place: placeOf(between?.firstElementChild), height: panel.offsetHeight }
  }
  const onScroll = () => {
    if (panel?.offsetHeight === read.height) read.place = placeOf(parts.children[1]?.firstElementChild)
  }

  /** The keyboard is over the bottom of the window, and may have pushed the page up. */
  const fitView = () => {
    // Pinched larger, the reader looks around in it.
    if (!view || view.scale > 1) return
    const covered = view.height + 1 < document.documentElement.clientHeight
    middle.style.marginTop = covered ? `${Math.max(0, view.offsetTop)}px` : ''
    middle.style.minHeight = covered ? `calc(${view.height}px - 3rem)` : ''
    fit()
  }

  const observer = new ResizeObserver(fit)
  if (panel) observer.observe(panel)
  // A scroll doesn't bubble.
  parts.addEventListener('scroll', onScroll, true)
  view?.addEventListener('resize', fitView)
  view?.addEventListener('scroll', fitView)
  fitView()
  return {
    fit,
    end: () => {
      observer.disconnect()
      parts.removeEventListener('scroll', onScroll, true)
      view?.removeEventListener('resize', fitView)
      view?.removeEventListener('scroll', fitView)
    },
  }
}
