import { createContext, useContext, useLayoutEffect, useRef } from 'react'
import type { ReactNode, RefObject } from 'react'

/** Where a strip's fill was last drawn, for the next one to slide from. */
interface LastFill {
  part: Element
  /** Set if it left before its own slide ended: how far it still was from its part, and where the part was then. */
  midway?: { x: number; y: number; partAt: number }
}

/** The strip around a segment or tab. */
const StripContext = createContext<RefObject<LastFill | null> | null>(null)

/** Makes the segments or tabs inside it one strip, so the chosen one's fill slides from the last choice. */
export function SelectionStrip({ children }: { children: ReactNode }) {
  return <StripContext.Provider value={useRef<LastFill>(null)}>{children}</StripContext.Provider>
}

/** How far along its strip a part is, however far the strip is scrolled. */
const along = (part: Element): number => {
  const strip = part.parentElement
  return part.getBoundingClientRect().left - (strip ? strip.getBoundingClientRect().left - strip.scrollLeft : 0)
}

/**
 * The fill behind the chosen segment or tab of a strip; outside a strip it draws nothing. Render it in the chosen one
 * only. `.seg-pill` in assets/index.css sets its look and how it moves, and `.nav-mark` the look of the bars' own (`onBar`).
 * Pressed again midway, it goes on from where it is. With no choice left in the strip, the next one's just appears.
 *
 * React Aria's own `SelectionIndicator` is not used: it measures while the page's old content is already gone and the
 * new is not in yet, and measuring a page that short makes the browser scroll it to the top. A layout effect runs with
 * the new content in place.
 */
export function SelectionPill({ onBar = false }: { onBar?: boolean }) {
  const strip = useContext(StripContext)
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const pill = ref.current
    const part = pill?.parentElement
    if (!pill || !part || !strip) return
    const last = strip.current
    const fill: LastFill = { part }
    strip.current = fill
    let partAt = 0
    // Measured only to slide: a page whose list has just gone may be too short to stay scrolled.
    if (last?.part.isConnected && last.part !== part) {
      partAt = along(part)
      const [from, to] = [last.part.getBoundingClientRect(), part.getBoundingClientRect()]
      let [x, y] = [from.left - to.left, from.top - to.top]
      if (last.midway) {
        // Its part may be elsewhere now: a chosen part's text is bold, so the parts after it shift.
        x += last.midway.x + last.midway.partAt - along(last.part)
        y += last.midway.y
      }
      // Put on the last choice at once, then let go of: the stylesheet moves it from there.
      pill.style.transitionProperty = 'none'
      pill.style.translate = `${x}px ${y}px`
      pill.getBoundingClientRect()
      pill.style.transitionProperty = ''
      pill.style.translate = ''
    }
    return () => {
      // The page's old content may be gone here, so nothing may be measured, and in Chrome even the computed `translate`
      // measures. How far it has slid comes from the slide itself, which ends at no translate.
      const slide = pill.getAnimations().find((running) => running instanceof CSSTransition && running.transitionProperty === 'translate')
      const progress = slide?.effect?.getComputedTiming().progress
      if (slide?.effect instanceof KeyframeEffect && typeof progress === 'number') {
        const [x, y = 0] = String(slide.effect.getKeyframes()[0].translate).split(' ').map(parseFloat)
        fill.midway = { x: x * (1 - progress), y: y * (1 - progress), partAt }
      }
      // The next choice's fill is drawn in the same go. If there was none, there is nothing to slide from later.
      queueMicrotask(() => {
        if (strip.current === fill) strip.current = null
      })
    }
  }, [strip])
  return strip && <span ref={ref} aria-hidden="true" className={onBar ? 'seg-pill nav-mark' : 'seg-pill'} data-testid={onBar ? undefined : 'selection-pill'} />
}
