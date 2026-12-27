// Where the entry form stands (STU-996), for the form and for the outline that holds its place: the classes of the parts
// they share. What keeps it in the part of the window that is seen is every sheet's (sheetPlace.ts).

/** The fields, between the title and the buttons: the only part that scrolls. */
export const ENTRY_FIELDS = 'min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5 pt-1'
export const ENTRY_FOOTER = 'flex shrink-0 flex-wrap gap-x-3 border-t border-line px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))]'
/** The three recent entries. Their place is this high with or without them. */
export const RECENT_PLACE = 'grid h-13 grid-cols-3 gap-2'
/** The date and the tags. */
export const DATE_AND_TAGS = 'grid grid-cols-1 gap-5 md:grid-cols-2 md:gap-4'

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
