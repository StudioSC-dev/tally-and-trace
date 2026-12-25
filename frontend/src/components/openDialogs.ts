/** One open `Dialog`: its panel, and how to put focus back inside it. */
interface OpenDialog {
  panel: HTMLElement
  focusInside: () => void
}

const open: OpenDialog[] = []
const openings = new Set<() => void>()
/** The panels that have opened. In development StrictMode adds each a second time, which is no opening (STU-1005). */
const announced = new WeakSet<HTMLElement>()

/** Adds a dialog on top of those already open. Returns what takes it out. */
export function addOpenDialog(dialog: OpenDialog): () => void {
  open.push(dialog)
  if (!announced.has(dialog.panel)) {
    announced.add(dialog.panel)
    openings.forEach((opened) => opened())
  }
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
