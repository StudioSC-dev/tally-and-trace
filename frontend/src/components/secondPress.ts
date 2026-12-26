import { useLayoutEffect, useRef } from 'react'
import type { MouseEvent, PointerEvent } from 'react'
import type { PressEvent } from 'react-aria-components/Button'

/** The longest a double press takes. */
export const DOUBLE_PRESS_MS = 500

/**
 * For a button that acts at once, in a window that a press may open right under the pointer (STU-996): the second press
 * of a double one lands on it, and must do nothing, nor leave the focus there for the next Enter. A press by mouse or
 * finger is `second` when it began within that time of the button's coming. One from the keyboard or a screen reader is
 * not made by where the pointer is, so it counts. `what` says which button it is and what puts it where it is: when that
 * changes, the button has come anew.
 */
export function useSecondPress(what: string) {
  const came = useRef(0)
  const began = useRef(0)
  const second = useRef(false)
  useLayoutEffect(() => {
    came.current = performance.now()
  }, [what])
  return {
    /** For what is around the button: it hears of the press first. */
    around: {
      onPointerDownCapture: (event: PointerEvent) => {
        // When it happened, which is earlier than now if the page was busy.
        began.current = event.timeStamp
        second.current = false
      },
      // This comes after the button's `onPressStart`, and is what moves the focus.
      onMouseDownCapture: (event: MouseEvent) => {
        if (second.current) event.preventDefault()
      },
    },
    onPressStart: ({ pointerType }: PressEvent) => {
      second.current = pointerType !== 'keyboard' && pointerType !== 'virtual' && began.current - came.current < DOUBLE_PRESS_MS
    },
    isSecond: () => second.current,
  }
}
