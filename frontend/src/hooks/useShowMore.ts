import { useLayoutEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'

/** How many show at first, and how many more at each press. */
interface Steps {
  first?: number
  more?: number
}

interface ShowMore<T extends HTMLElement> {
  /** How many are shown. */
  shown: number
  /** How many a press adds. Zero: there are no others. */
  next: number
  showMore: () => void
  /** Shows as many presses' worth as it takes to show item `index`. It may be called while rendering. */
  showTo: (index: number) => void
  /** The element whose children are the items. Each holds a button, or can take the focus itself. */
  list: RefObject<T | null>
}

/** The first eight of `total` items, then twelve more at each press, unless it is told otherwise. */
export function useShowMore<T extends HTMLElement>(total: number, { first = 8, more = 12 }: Steps = {}): ShowMore<T> {
  const [shown, setShown] = useState(first)
  // The button goes with the last items, and its focus passes to the first of them.
  const list = useRef<T>(null)
  const focusOn = useRef<number | null>(null)
  useLayoutEffect(() => {
    if (focusOn.current === null) return
    const item = list.current?.children[focusOn.current]
    const target = item?.querySelector('button') ?? item
    if (target instanceof HTMLElement) target.focus({ preventScroll: true })
    focusOn.current = null
  }, [shown])
  const left = Math.max(0, total - shown)
  return {
    shown,
    next: Math.min(more, left),
    showMore: () => {
      if (left <= more) focusOn.current = shown
      setShown(shown + more)
    },
    showTo: (index) => {
      if (index >= shown) setShown(shown + Math.ceil((index + 1 - shown) / more) * more)
    },
    list,
  }
}
