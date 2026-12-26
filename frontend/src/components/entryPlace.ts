// Where the entry form stands (STU-996), for the form and for the outline that holds its place: the classes of the parts
// they share, and what keeps the panel in the part of the window that is seen.

/** The fields, between the title and the buttons: the only part that scrolls. */
export const ENTRY_FIELDS = 'min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5 pt-1'
export const ENTRY_FOOTER = 'flex shrink-0 flex-wrap gap-x-3 border-t border-line px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))]'
/** The three recent entries. Their place is this high with or without them. */
export const RECENT_PLACE = 'grid h-13 grid-cols-3 gap-2'
/** The date and the tags. */
export const DATE_AND_TAGS = 'grid grid-cols-1 gap-5 md:grid-cols-2 md:gap-4'

/** The room kept between a field and the title. */
const ROOM = 8

/** Scrolls the field that has the focus to between the title and the buttons. */
function showFocused(place: HTMLElement): void {
  const field = document.activeElement
  const fields = field?.closest('[data-entry-fields]')
  if (!field || !fields || !place.contains(fields)) return
  const [box, seen] = [field.getBoundingClientRect(), fields.getBoundingClientRect()]
  const above = box.top - ROOM - seen.top
  // More than that at the bottom, where the fields end higher and toasts may stand over them.
  const below = box.bottom + parseFloat(getComputedStyle(fields).paddingBottom) - seen.bottom
  // One that is higher than its room shows its top.
  if (above < 0) fields.scrollTop += above
  else if (below > 0) fields.scrollTop += Math.min(above, below)
}

/**
 * Keeps `place`, which holds the panel, on what is seen of the window: less than all of it while a phone's keyboard is
 * up, and further down when the page was pushed up for it. Without `visualViewport` it is the whole window. The toasts
 * read how far that is from the bottom (`--entry-below`). Returns what ends it.
 */
export function fitToView(place: HTMLElement): () => void {
  const root = document.documentElement
  const view = window.visualViewport
  const fit = () => {
    // Pinched larger: the reader looks around in the form, which stays as it is.
    if (!view || view.scale > 1) return
    const top = Math.max(0, view.offsetTop)
    place.style.top = `${top}px`
    place.style.height = `${view.height}px`
    root.style.setProperty('--entry-below', `${Math.max(0, (place.parentElement?.clientHeight ?? 0) - top - view.height)}px`)
    showFocused(place)
  }
  // Not for a button that is being pressed: moved from under the pointer, it would lose the press.
  const onFocus = () => {
    if (document.activeElement?.matches(':focus-visible')) showFocused(place)
  }
  fit()
  view?.addEventListener('resize', fit)
  view?.addEventListener('scroll', fit)
  place.addEventListener('focusin', onFocus)
  return () => {
    view?.removeEventListener('resize', fit)
    view?.removeEventListener('scroll', fit)
    place.removeEventListener('focusin', onFocus)
    root.style.removeProperty('--entry-below')
  }
}

/** Keeps the height of the form's buttons, with what is said over them, where the toasts read it (`--entry-buttons`). */
export function measureFooter(footer: HTMLElement): () => void {
  const root = document.documentElement
  const measure = () => root.style.setProperty('--entry-buttons', `${footer.offsetHeight}px`)
  measure()
  const observer = new ResizeObserver(measure)
  observer.observe(footer)
  return () => {
    observer.disconnect()
    root.style.removeProperty('--entry-buttons')
  }
}
