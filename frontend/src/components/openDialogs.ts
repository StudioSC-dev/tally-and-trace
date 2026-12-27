/** One open `Dialog`: its panel, how to put focus back inside it, and for a question its Cancel, which does nothing while that is at work. */
interface OpenDialog {
  panel: HTMLElement
  focusInside: () => void
  cancel?: () => void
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

/** How to close the list of a `Select` at once, while one is open. */
export const openList: { close?: () => void } = {}

/** Does `then` once no window has anything unsaved to lose, after asking if one has (unsaved.ts, which comes with the first such window). */
export let withNothingUnsaved = (then: () => void): void => then()
let onMove = (event: PopStateEvent): void => void event
export function guardWindows(guard: typeof withNothingUnsaved, move: typeof onMove): void {
  withNothingUnsaved = guard
  onMove = move
}

/**
 * Closes an open list, and lets the windows see Back and Forward before the router does. Call it before the router is made: browsers call what
 * listens on the window itself in the order it was added, whatever `capture` says.
 */
export const watchMoves = (): void => window.addEventListener('popstate', (event) => {
  openList.close?.()
  onMove(event)
}, { capture: true })
