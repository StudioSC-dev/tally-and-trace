/** The longest a double press takes. A file of its own: every page loads it with its toasts. */
export const DOUBLE_PRESS_MS = 500
/** How far from the first press the second one can be. */
const NEAR_PX = 24

interface Down {
  at: number
  x: number
  y: number
}
let first: Down | null = null
let last: Down | null = null

if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', ({ timeStamp, clientX, clientY }) => {
    first = last
    last = { at: timeStamp, x: clientX, y: clientY }
  }, true)
  // A press of a key is no part of a double press.
  document.addEventListener('keydown', () => (last = null), true)
}

/**
 * Whether the press being answered is the second of a double one that began on what stood there before: a button that
 * records money, in a window which that press opened, mustn't take it (STU-1020). `came` is when the window opened. True once.
 */
export function isLeftOverPress(came: number): boolean {
  if (first === null || last === null) return false
  const left = first.at < came && last.at - first.at < DOUBLE_PRESS_MS && Math.hypot(last.x - first.x, last.y - first.y) < NEAR_PX
  if (left) last = null
  return left
}
