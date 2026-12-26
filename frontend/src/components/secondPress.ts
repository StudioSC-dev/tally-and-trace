import { useLayoutEffect, useRef } from 'react'
import type { PointerEvent } from 'react'
import type { PressEvent } from 'react-aria-components/Button'

/** The longest a double press takes. */
const DOUBLE_PRESS_MS = 500

/**
 * For a button that acts at once, in a window that a press may open right under the pointer (STU-996): the second press of
 * a double one lands on it, and must do nothing. A press by mouse or finger is `second` when it began within that time
 * of the button's coming. One from the keyboard or a screen reader is not made by where the pointer is, so it counts.
 */
export function useSecondPress() {
  const came = useRef(0)
  const began = useRef(0)
  const second = useRef(false)
  useLayoutEffect(() => {
    came.current = performance.now()
  }, [])
  return {
    /** For what is around the button: it hears of the press first. */
    onPointerDownCapture: (event: PointerEvent) => {
      // When it happened, which is earlier than now if the page was busy.
      began.current = event.timeStamp
    },
    onPressStart: ({ pointerType }: PressEvent) => {
      second.current = pointerType !== 'keyboard' && pointerType !== 'virtual' && began.current - came.current < DOUBLE_PRESS_MS
    },
    isSecond: () => second.current,
  }
}
