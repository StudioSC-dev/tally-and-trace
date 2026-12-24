import { createContext, useContext, useLayoutEffect, useRef } from 'react'
import type { ReactNode, RefObject } from 'react'

/** The strip around a segment or tab: it holds the part the pill was last drawn in. */
const StripContext = createContext<RefObject<Element | null> | null>(null)

/** Makes the segments or tabs inside it one strip, so the chosen one's fill slides from the last choice. */
export function SelectionStrip({ children }: { children: ReactNode }) {
  return <StripContext.Provider value={useRef<Element>(null)}>{children}</StripContext.Provider>
}

/**
 * The fill behind the chosen segment or tab of a strip; outside a strip it draws nothing. Render it in the chosen one
 * only. `.seg-pill` in assets/index.css sets its look and how it moves.
 *
 * React Aria's own `SelectionIndicator` is not used: it measures while the page's old content is already gone and the
 * new is not in yet, and measuring a page that short makes the browser scroll it to the top. A layout effect runs with
 * the new content in place.
 */
export function SelectionPill() {
  const strip = useContext(StripContext)
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const pill = ref.current
    const part = pill?.parentElement
    if (!pill || !part || !strip) return
    const last = strip.current
    strip.current = part
    if (!last?.isConnected || last === part) return
    const [from, to] = [last.getBoundingClientRect(), part.getBoundingClientRect()]
    // Put on the last choice at once, then let go of: the stylesheet moves it from there.
    pill.style.transitionProperty = 'none'
    pill.style.translate = `${from.left - to.left}px ${from.top - to.top}px`
    pill.getBoundingClientRect()
    pill.style.transitionProperty = ''
    pill.style.translate = ''
  }, [strip])
  return strip && <span ref={ref} aria-hidden="true" className="seg-pill" data-testid="selection-pill" />
}
