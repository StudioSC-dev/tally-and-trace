// The second press of a double one, where the first brought something else under the pointer (STU-998): a question, its
// answer, or a sheet that is still coming up. It does nothing.
import { DOUBLE_PRESS_MS } from './secondPress'

/** How far apart the two presses of a double one can be, in px. */
const SAME_PLACE = 24
/** What a press is made of, for whatever hears of it. */
export const PRESSES = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'keydown'] as const
/** Where the last press was, unless a key, or Back or Forward, came after it. */
let pressed: { x: number; y: number } | null = null
/** Until when a press where the last one was is the second of a double one. */
let doubleUntil = 0
let isSecond = false

/**
 * The second press of a double one lands on what is there now, or on what a question that closed had covered: Save, or
 * "Discard changes". A key or a screen reader makes a click of no place, which counts.
 */
function onPress(event: Event): void {
  if (event.type === 'keydown') {
    pressed = null
    return
  }
  if (event instanceof PointerEvent && event.type === 'pointerdown') {
    isSecond = pressed !== null && event.timeStamp < doubleUntil && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < SAME_PLACE
    if (!isSecond) {
      pressed = { x: event.clientX, y: event.clientY }
      // Two presses after this one are the person's own.
      doubleUntil = 0
    }
  }
  if (!isSecond || (event instanceof MouseEvent && event.type === 'click' && event.detail === 0)) return
  event.stopImmediatePropagation()
  event.preventDefault()
}

/** Hears of every press from now on. There is only ever this one, however often it is called. */
export function watchPresses(): void {
  for (const press of PRESSES) window.addEventListener(press, onPress, { capture: true })
}

/** Something else is under the pointer now, so the second press of a double one is dropped. */
export const awaitSecond = (): void => {
  doubleUntil = performance.now() + DOUBLE_PRESS_MS
}

/** The next press is the first of its own. */
export const forgetPress = (): void => {
  pressed = null
}
