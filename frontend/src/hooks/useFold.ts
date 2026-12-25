import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { MOTION, mayMove, move } from '../utils/motion'

/** Where a part is within its box, and the type it is set in. */
interface Spot {
  left: number
  top: number
  fontSize: string
  lineHeight: string
  color: string
}

interface Seen {
  height: number
  parts: Map<string, Spot>
}

/** The part that shows only while the box is open. */
const MORE = 'more'

const partsOf = (box: HTMLElement): HTMLElement[] => [...box.querySelectorAll<HTMLElement>('[data-part]')]

function spotOf(part: HTMLElement, base: DOMRect): Spot {
  const { left, top } = part.getBoundingClientRect()
  const { fontSize, lineHeight, color } = getComputedStyle(part)
  return { left: left - base.left, top: top - base.top, fontSize, lineHeight, color }
}

/** What draws a part as it was at `from`. A text changes its font size, never its scale. Call it while nothing moves the part. */
function framesOf(part: HTMLElement, base: DOMRect, from: Spot): Keyframe[] {
  const end = spotOf(part, base)
  const look = ({ fontSize, lineHeight, color }: Spot) => ({ fontSize, lineHeight, color })
  const changes = from.fontSize !== end.fontSize || from.lineHeight !== end.lineHeight || from.color !== end.color
  const style = part.style.cssText
  if (changes) Object.assign(part.style, { fontSize: from.fontSize, lineHeight: from.lineHeight })
  const start = part.getBoundingClientRect()
  part.style.cssText = style
  return [
    { transform: `translate(${from.left - (start.left - base.left)}px, ${from.top - (start.top - base.top)}px)`, ...(changes ? look(from) : {}) },
    { transform: 'none', ...(changes ? look(end) : {}) },
  ]
}

/**
 * A box that opens in place and folds back (docs/design-system.md, "Motion"). Its state changes on the press. Then its
 * height moves, and what is below it on the page with it, while each `data-part` inside goes to its new place. Pressed
 * again midway, everything goes on from where it is on screen. `data-part="more"` is what shows only while it is open:
 * render it while `shown`, which lasts until the box has closed.
 */
export function useFold() {
  const box = useRef<HTMLElement>(null)
  const seen = useRef<Seen | null>(null)
  const running = useRef<Animation[]>([])
  const [open, setOpen] = useState(false)
  const [moving, setMoving] = useState(false)

  const toggle = useCallback(() => {
    const element = box.current
    const moves = element !== null && mayMove()
    if (moves) {
      const base = element.getBoundingClientRect()
      seen.current = { height: base.height, parts: new Map(partsOf(element).map((part) => [part.dataset.part!, spotOf(part, base)])) }
    }
    setMoving(moves)
    setOpen((now) => !now)
  }, [])

  useLayoutEffect(() => {
    const element = box.current
    const from = seen.current
    seen.current = null
    for (const last of running.current) last.cancel()
    running.current = []
    if (!element || !from) return
    const base = element.getBoundingClientRect()
    const parts = partsOf(element)
    const more = parts.find((part) => part.dataset.part === MORE)
    if (more && !open) more.style.display = 'none'
    const { height } = element.getBoundingClientRect()
    if (more) more.style.display = ''
    const frames = parts.map((part) => {
      const name = part.dataset.part!
      const end = spotOf(part, base)
      // What wasn't there yet comes out from under the closed box.
      return framesOf(part, base, from.parts.get(name) ?? { ...end, top: from.height - element.clientTop })
    })
    running.current = [
      move(element, [{ height: `${from.height}px` }, { height: `${height}px` }], MOTION.card),
      ...parts.map((part, at) => move(part, frames[at], MOTION.card)),
    ]
    running.current[0].finished.then(() => setMoving(false), () => undefined)
  }, [open])

  return { box, open, moving, shown: open || moving, toggle }
}
