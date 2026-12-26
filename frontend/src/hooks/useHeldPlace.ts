import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import type { RefObject } from 'react'
import { USER_INPUT } from '../store/places'

/**
 * Keeps the reader's place while replies change `part`, the last part of the page (STU-996). Once they have scrolled it
 * never gets shorter than what they are looking at, as a page that ends above its place is moved up by the browser. The
 * room goes as they scroll back, and when they ask for another list: another `asked`, or the function returned here.
 * The page also needs `overflow-anchor: none`, or Chrome moves it to follow a row.
 */
export function useHeldPlace(part: RefObject<HTMLElement | null>, asked: string): () => void {
  // A place that was only returned to is not held: a list that got shorter leaves no gap under it.
  const acted = useRef(false)
  const release = useCallback(() => {
    acted.current = false
    if (part.current) part.current.style.minHeight = ''
  }, [part])
  useLayoutEffect(release, [release, asked])

  useEffect(() => {
    const act = () => {
      acted.current = true
    }
    const hold = () => {
      const held = part.current
      if (!held || !acted.current) return
      const root = document.documentElement
      const box = held.getBoundingClientRect()
      // From the part's top to the bottom of the window, less what stands under the part.
      const under = root.scrollHeight - (box.bottom + window.scrollY)
      const needed = window.scrollY > 0 ? window.innerHeight - under - box.top : 0
      // Never more than it has, so that holding it can't make the page longer.
      held.style.minHeight = needed > 0 ? `${Math.min(needed, box.height)}px` : ''
    }
    for (const type of USER_INPUT) window.addEventListener(type, act, { capture: true, passive: true })
    window.addEventListener('scroll', hold, { passive: true })
    return () => {
      for (const type of USER_INPUT) window.removeEventListener(type, act, true)
      window.removeEventListener('scroll', hold)
    }
  }, [part])
  return release
}
