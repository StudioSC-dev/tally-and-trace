/** One open `Dialog`: its panel, and how to put focus back inside it. */
interface OpenDialog {
  panel: HTMLElement
  focusInside: () => void
}

const open: OpenDialog[] = []
const openings = new Set<() => void>()

/** Adds a dialog on top of those already open. Returns what takes it out. */
export function addOpenDialog({ panel, focusInside }: OpenDialog): () => void {
  const dialog: OpenDialog = {
    panel,
    focusInside: () => {
      // As the one over it closes, the library switches this one back on a moment later. Until then it can't take focus.
      for (let el = panel.closest('[inert]'); el; el = el.closest('[inert]')) el.removeAttribute('inert')
      focusInside()
    },
  }
  open.push(dialog)
  openings.forEach((opened) => opened())
  return () => {
    open.splice(open.indexOf(dialog), 1)
  }
}

/** Calls `opened` for each dialog that opens from now on. Returns what stops it. */
export function onDialogOpened(opened: () => void): () => void {
  openings.add(opened)
  return () => void openings.delete(opened)
}

/** The dialog on top, if any is open. */
export const topDialog = (): OpenDialog | undefined => open[open.length - 1]

/** Puts focus back on a control of the dialog on top when none has it, such as after the button in use left with its toast. */
export function focusOpenDialog(): void {
  const top = topDialog()
  const active = document.activeElement
  if (active === null || active === document.body || active === top?.panel) top?.focusInside()
}
