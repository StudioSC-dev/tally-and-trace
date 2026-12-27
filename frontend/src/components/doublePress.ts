/** The longest a double press takes. A file of its own: every page loads it with its toasts. */
export const DOUBLE_PRESS_MS = 500

/** When the last two presses began. NaN, which is neither before nor after anything, is none. */
let first = NaN
let last = NaN

if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', ({ timeStamp }) => {
    first = last
    last = timeStamp
  }, true)
  // A press of a key is no part of a double press.
  document.addEventListener('keydown', () => (last = NaN), true)
}

/**
 * Whether the press being answered is the second of a double one that began on what stood there before: a button that
 * records money, in a window which that press opened, mustn't take it, wherever on it (STU-1020). `came` is when the window
 * opened: the first press began before it and the second one after it. True once.
 */
export function isLeftOverPress(came: number): boolean {
  const left = first < came && last >= came && last - first < DOUBLE_PRESS_MS
  if (left) last = NaN
  return left
}
