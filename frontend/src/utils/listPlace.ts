// Which side of its field a short list opens on, and how high it may be (STU-1031).

/** Between a list and its field, between a list and the edge of what is seen, and the most a list is high. */
const GAP = 4
const EDGE = 8
const TALLEST = 320

export interface ListPlace {
  placement: 'bottom start' | 'top start'
  maxHeight: number
}

interface Span {
  top: number
  bottom: number
}

/**
 * Below the field if all of the list fits there. Otherwise over it if there is more room over it, and below on a tie.
 * `seen` is the visible part of the window, `floor` the top of what stays over its foot (a form's Save bar), and
 * `height` what the whole list would take.
 */
export function listPlace(field: Span, seen: Span, floor: number | undefined, height: number): ListPlace {
  const below = Math.min(seen.bottom - EDGE, floor ?? Infinity) - field.bottom - GAP
  const above = field.top - GAP - (seen.top + EDGE)
  const under = Math.min(height, TALLEST) <= below || below >= above
  return { placement: under ? 'bottom start' : 'top start', maxHeight: Math.max(0, Math.min(TALLEST, under ? below : above)) }
}
