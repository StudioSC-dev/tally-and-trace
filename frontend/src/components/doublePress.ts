// The second press of a double one, where the first brought something else under the pointer. Every press is kept here, once,
// for two rules. One where the first was does nothing at all while a sheet, a question or its answer has just come (STU-998).
// One that began on what stood there before a window opened records no money in it, wherever in it it is (STU-1020).

/** The longest a double press takes. A file of its own: every page loads it with its toasts. */
export const DOUBLE_PRESS_MS = 500
/** How far apart the two presses of a double one can be, in px. */
const SAME_PLACE = 24
/** What a press is made of, for whatever hears of it. */
export const PRESSES = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'keydown'] as const

/** Where a press was and when it began. */
interface Press {
  x: number
  y: number
  at: number
}
/** The last two presses that counted, unless a key, or Back or Forward, came after them. */
let first: Press | null = null
let last: Press | null = null
/** Until when a press where the last one was is the second of a double one. */
let doubleUntil = 0
/**
 * The pointers whose press is dropped, each for itself: another finger beside one that is held mustn't take its release. A
 * press by any finger is kept above, since a button answers each of them.
 */
const dropped = new Set<number>()
/** The first finger down, or the mouse. A click and the mouse's own events are always its. */
let main = -1

/**
 * The second press of a double one lands on what is there now, or on what a question that closed had covered: Save, or
 * "Discard changes". A key or a screen reader makes a click of no place, which counts.
 */
function onPress(event: Event): void {
  if (event.type === 'keydown') {
    last = null
    return
  }
  if (event instanceof PointerEvent && event.type === 'pointerdown') {
    const { clientX: x, clientY: y, timeStamp: at, pointerId } = event
    if (event.isPrimary) main = pointerId
    if (last !== null && at < doubleUntil && Math.hypot(x - last.x, y - last.y) < SAME_PLACE) dropped.add(pointerId)
    else {
      dropped.delete(pointerId)
      first = last
      last = { x, y, at }
      // Two presses after this one are the person's own.
      doubleUntil = 0
    }
  }
  const isClick = event.type === 'click'
  const by = event instanceof PointerEvent && !isClick ? event.pointerId : main
  if (!dropped.has(by) || (isClick && event instanceof MouseEvent && event.detail === 0)) return
  event.stopImmediatePropagation()
  event.preventDefault()
}
if (typeof window !== 'undefined') for (const press of PRESSES) window.addEventListener(press, onPress, { capture: true })

/** Something else is under the pointer now, so the second press of a double one is dropped. */
export const awaitSecond = (): void => {
  doubleUntil = performance.now() + DOUBLE_PRESS_MS
}

/** The next press is the first of its own. */
export const forgetPress = (): void => {
  last = null
}

/**
 * Whether the press being answered is the second of a double one that began on what stood there before: a button that
 * records money, in a window which that press opened, mustn't take it. `came` is when the window opened: the first press
 * began before it and the second one after it. True once.
 */
export function isLeftOverPress(came: number): boolean {
  const left = first !== null && last !== null && first.at < came && last.at >= came && last.at - first.at < DOUBLE_PRESS_MS
  if (left) last = null
  return left
}
