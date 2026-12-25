import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PointerEvent, RefObject } from 'react'
import { MOTION, mayMove, move, pullBehind, pullPast } from '../utils/motion'

/** The row held by its handle: which one, by which pointer, and the place in the order it would take now. */
interface Held {
  id: number
  pointer: number
  /** From the row's top, without its own move, up to the pointer as it took hold. */
  grab: number
  /** Where the pointer was last. */
  y: number
  place: number
}

/** Where the rows were on screen when the order changed, by id, and the one that springs into place. */
interface Seen {
  tops: ReadonlyMap<number, number>
  sprung: number | null
}

interface Options {
  /** What holds the rows. Each is an element with `data-row-id`, one straight under the other. */
  list: RefObject<HTMLElement | null>
  /** The rows in their order. */
  ids: readonly number[]
  /** Whether a row may be taken hold of now. */
  enabled: boolean
  /** A row was let go in another place: the complete new order, and the row's own place in it. Answers whether it was taken. */
  onMove: (ids: number[], id: number, place: number) => boolean
}

const slide = (y: number): string => `translateY(${y}px)`

/** How far a row is drawn from its own place. */
const shiftOf = (row: HTMLElement): number => {
  const { transform } = getComputedStyle(row)
  return transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m42
}

/** `items` with the one at `from` taken out and put at `to`. */
export function moved<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items]
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item)
  return next
}

/**
 * Rows put in order by a handle (docs/design-system.md, "Motion"). The held row follows the pointer, and past the first
 * or last place less and less. The others move aside. Let go, the new order is passed on at once, and the rows settle from
 * where they are on screen. Escape, a lost pointer or a window that loses its focus puts everything back. It goes by ids,
 * so a list that is read again under a drag keeps it. For a change made another way, call `look` before it.
 */
export function useDragOrder({ list, ids, enabled, onMove }: Options) {
  const held = useRef<Held | null>(null)
  const seen = useRef<Seen | null>(null)
  const running = useRef(new Map<number, Animation>())
  const [heldId, setHeldId] = useState<number | null>(null)
  const order = ids.join()

  const rowsOf = useCallback((): Map<number, HTMLElement> =>
    new Map([...(list.current?.querySelectorAll<HTMLElement>('[data-row-id]') ?? [])].map((row) => [Number(row.dataset.rowId), row])), [list])

  const run = useCallback((id: number, row: HTMLElement, from: number, to: number, how: { ms: number; easing: string }) => {
    running.current.get(id)?.cancel()
    running.current.delete(id)
    if (!mayMove() || Math.abs(from - to) < 0.5) return
    // What was held goes back over the others.
    const over = how === MOTION.pull ? { zIndex: 1 } : {}
    running.current.set(id, move(row, [{ transform: slide(from), ...over }, { transform: to === 0 ? 'none' : slide(to), ...over }], how))
  }, [])

  /** Notes where every row is on screen, before the order changes. */
  const look = useCallback((sprung: number | null) => {
    const top = list.current?.getBoundingClientRect().top ?? 0
    seen.current = { tops: new Map([...rowsOf()].map(([id, row]) => [id, row.getBoundingClientRect().top - top])), sprung }
  }, [list, rowsOf])

  /** Puts every row in its own place, from where it was seen. */
  const land = useCallback(() => {
    const from = seen.current
    seen.current = null
    const rows = rowsOf()
    for (const [id, row] of rows) {
      running.current.get(id)?.cancel()
      running.current.delete(id)
      row.style.transform = ''
    }
    if (!from || !list.current) return
    const { top } = list.current.getBoundingClientRect()
    for (const [id, row] of rows) {
      const was = from.tops.get(id)
      if (was !== undefined) run(id, row, was - (row.getBoundingClientRect().top - top), 0, id === from.sprung ? MOTION.pull : MOTION.aside)
    }
  }, [list, rowsOf, run])

  /** Draws the held row under the pointer and the others out of its way. */
  const place = useCallback(() => {
    const own = held.current
    const row = own && rowsOf().get(own.id)
    if (!own || !row || !list.current) return
    const rows = [...rowsOf()]
    const from = rows.findIndex(([id]) => id === own.id)
    // The rows stand one under the other, so their heights say where each has its place.
    const heights = rows.map(([, element]) => element.getBoundingClientRect().height)
    const tops = heights.map((_, at) => heights.slice(0, at).reduce((sum, height) => sum + height, 0))
    const height = heights[from]
    const first = -tops[from]
    const last = tops[rows.length - 1] + heights[rows.length - 1] - height - tops[from]
    const pulled = own.y - own.grab - list.current.getBoundingClientRect().top - tops[from]
    const shift = pulled < first ? first + pullPast(pulled - first) : pulled > last ? last + pullPast(pulled - last) : pulled
    row.style.transform = slide(shift)
    // It takes the place of the rows whose middle its leading edge has passed.
    const top = tops[from] + shift
    own.place = rows.filter((_, at) => at !== from && (at < from ? top >= tops[at] + heights[at] / 2 : top + height > tops[at] + heights[at] / 2)).length
    rows.forEach(([id, other], at) => {
      if (at === from) return
      const aside = at > from && at <= own.place ? -height : at < from && at >= own.place ? height : 0
      const rest = aside === 0 ? '' : slide(aside)
      if (other.style.transform === rest) return
      const now = shiftOf(other)
      other.style.transform = rest
      run(id, other, now, aside, MOTION.aside)
    })
  }, [list, rowsOf, run])

  const release = useCallback(() => {
    held.current = null
    setHeldId(null)
  }, [])

  const cancel = useCallback(() => {
    const own = held.current
    if (!own) return
    look(own.id)
    release()
    land()
  }, [look, release, land])

  // The order on screen changed: the rows settle into it. Under a drag, it goes on with the list as it is now.
  useLayoutEffect(() => {
    const own = held.current
    if (own && rowsOf().has(own.id)) {
      place()
      return
    }
    if (own) release()
    land()
  }, [order, rowsOf, release, land, place])

  useEffect(() => {
    if (heldId === null) return undefined
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') cancel()
    }
    const onHidden = () => {
      if (document.hidden) cancel()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('blur', cancel)
    document.addEventListener('visibilitychange', onHidden)
    // The page can still be scrolled by its wheel: the row stays under the pointer.
    window.addEventListener('scroll', place, { passive: true })
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', cancel)
      document.removeEventListener('visibilitychange', onHidden)
      window.removeEventListener('scroll', place)
    }
  }, [heldId, cancel, place])

  /** The change is over. Should the order on screen not have changed for it, the rows go back. */
  const settle = useCallback(() => {
    if (seen.current && !held.current) land()
  }, [land])

  const drop = (event: PointerEvent<HTMLElement>) => {
    const own = held.current
    if (!own || own.pointer !== event.pointerId) return
    own.y = event.clientY
    place()
    const now = [...rowsOf().keys()]
    const from = now.indexOf(own.id)
    look(own.id)
    release()
    // The order on screen changes with it, which lands the rows. Otherwise they go back.
    if (own.place === from || !onMove(moved(now, from, own.place), own.id, own.place)) land()
  }

  const handleProps = (id: number) => ({
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      const row = rowsOf().get(id)
      if (!enabled || held.current || !event.isPrimary || event.button !== 0 || !row || !list.current) return
      event.currentTarget.setPointerCapture(event.pointerId)
      // Caught on its way into place, it goes on from where it is.
      const shift = shiftOf(row)
      const box = row.getBoundingClientRect()
      const area = list.current.getBoundingClientRect()
      const above = Math.min(0, box.top - area.top)
      const below = Math.max(0, box.bottom - area.bottom)
      const out = above || below
      running.current.get(id)?.cancel()
      running.current.delete(id)
      row.style.transform = slide(shift)
      held.current = { id, pointer: event.pointerId, grab: event.clientY - (box.top - out + pullBehind(out)), y: event.clientY, place: ids.indexOf(id) }
      setHeldId(id)
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      if (held.current?.pointer !== event.pointerId) return
      held.current.y = event.clientY
      place()
    },
    onPointerUp: drop,
    onPointerCancel: (event: PointerEvent<HTMLElement>) => held.current?.pointer === event.pointerId && cancel(),
    onLostPointerCapture: (event: PointerEvent<HTMLElement>) => held.current?.pointer === event.pointerId && cancel(),
  })

  return { heldId, handleProps, look, settle }
}
