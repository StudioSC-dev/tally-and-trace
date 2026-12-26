// Where the forecast chart's marks go: the steps of its amounts, the dates under it, and the place of the low label.
// Lengths are in px, and a day is its number from the first one: day `i` takes the space from `i` to `i + 1`.
import { isLong, shortDate } from '../../utils/calendarDay'
import { CURRENCY_CONFIGS } from '../../utils/currency'
import type { CurrencyCode } from '../../utils/currency'

export interface Scale {
  low: number
  high: number
  /** Round amounts from the lowest up, with zero among them. */
  steps: number[]
}

const ROUND = [1, 2, 2.5, 5, 10] as const

/** The smallest of 1, 2, 2.5 or 5 times a power of ten that is at least `least`. Never below 1. */
export function roundStep(least: number): number {
  if (least <= 1) return 1
  const power = 10 ** Math.floor(Math.log10(least))
  return (ROUND.find((n) => n * power >= least * (1 - 1e-9)) ?? 10) * power
}

/** Every step of `step` from `low` to `high`. */
function stepsBetween(low: number, high: number, step: number): number[] {
  const steps: number[] = []
  for (let n = Math.ceil(low / step); n * step <= high; n += 1) steps.push(n * step + 0)
  return steps
}

/**
 * A scale that holds zero and every value with a little room to spare, in `most` round steps or fewer, two at the least (which can take one or two more). With nothing but
 * zeros it still has a height.
 */
export function roundScale(values: readonly number[], most: number): Scale {
  const least = Math.min(0, ...values)
  const top = Math.max(0, ...values)
  const greatest = least === 0 && top === 0 ? 100 : Math.max(top, least + 4)
  const room = (greatest - least) * 0.08
  const low = least < 0 ? least - room : 0
  const high = greatest + room
  let step = roundStep((high - low) / (most + 1))
  let steps = stepsBetween(low, high, step)
  while (steps.length > most) {
    step = roundStep(step * 1.01)
    const fewer = stepsBetween(low, high, step)
    // Zero alone says nothing of the size.
    if (fewer.length < 2) break
    steps = fewer
  }
  return { low, high, steps }
}

/** Between two of these there is always room for three amounts from zero up. */
const FINE = [1, 1.5, 2, 2.5, 3, 4, 5, 7.5] as const

/** `roundScale` with three amounts, whatever the values, for a chart with room for no more. */
export function threeStepScale(values: readonly number[]): Scale {
  const { low, high } = roundScale(values, 3)
  const power = 10 ** Math.floor(Math.log10((high - low) / 3))
  const step = [power, power * 10].flatMap((unit) => FINE.map((n) => n * unit)).find((each) => stepsBetween(low, high, each).length <= 3) ?? power * 10
  const steps = stepsBetween(low, high, step)
  if (steps.length === 3) return { low, high, steps }
  // Two: the side that is nearer to its next step makes room for it.
  const [first, last] = [steps[0] - step, steps[steps.length - 1] + step]
  return low < 0 && low - first < last - high ? { low: first, high, steps: [first, ...steps] } : { low, high: last, steps: [...steps, last] }
}

const UNITS = [
  { from: 1e12, sign: 'T' },
  { from: 1e9, sign: 'B' },
  { from: 1e6, sign: 'M' },
  { from: 1e3, sign: 'k' },
] as const

/** A step's amount, short: `₱2.5k`, `−₱4M`, `250 €`. */
export function shortAmount(amount: number, currency: CurrencyCode): string {
  const { symbol, position, decimalSeparator } = CURRENCY_CONFIGS[currency]
  const size = Math.abs(amount)
  const unit = UNITS.find(({ from }) => size >= from)
  const digits = String(Number((size / (unit?.from ?? 1)).toFixed(2))).replace('.', decimalSeparator) + (unit?.sign ?? '')
  return `${amount < 0 ? '−' : ''}${position === 'before' ? `${symbol}${digits}` : `${digits} ${symbol}`}`
}

const monthOf = (iso: string): string => new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' }).format(new Date(iso))

/** Clear space between two dates. */
const DATE_GAP = 12

export interface DateMark {
  day: number
  text: string
}

/**
 * The dates written under the chart: every so many days, or the starts of months for a long period, as many as fit side by side
 * without touching. `width` is that of all the days together. None passes the end.
 */
export function dateMarks(dates: readonly string[], width: number, widthOf: (text: string) => number): DateMark[] {
  if (dates.length === 0 || width <= 0) return []
  const long = isLong(dates.length)
  const at = (day: number): number => ((day + 0.5) / dates.length) * width
  const all = dates.flatMap((iso, day) => (long && !iso.slice(0, 10).endsWith('-01') ? [] : [{ day, text: long ? monthOf(iso) : shortDate(iso) }]))
  const fits = (marks: DateMark[]): boolean =>
    marks.every((mark, i) => i === 0 || at(mark.day) - widthOf(mark.text) / 2 - DATE_GAP >= at(marks[i - 1].day) + widthOf(marks[i - 1].text) / 2)
  for (const every of long ? [1, 2, 3, 6] : [1, 2, 7, 14, 21, 28]) {
    const marks = all.filter((_, i) => i % every === 0).filter((mark) => at(mark.day) + widthOf(mark.text) / 2 <= width)
    if (fits(marks)) return marks
  }
  return all.slice(0, 1)
}

/** The day nearest to `x`, where `width` holds all `count` days. */
export const dayAt = (x: number, width: number, count: number): number =>
  Math.min(count - 1, Math.max(0, Math.floor((x / width) * count)))

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

export interface Point {
  x: number
  y: number
}

/** What a label must keep clear of: lines through these points, one after another. */
export type Path = readonly Point[]

/** Whether the straight, upright or level, piece from `a` to `b` enters the box. */
const enters = (box: Box, a: Point, b: Point): boolean =>
  Math.max(a.x, b.x) > box.x && Math.min(a.x, b.x) < box.x + box.width && Math.max(a.y, b.y) > box.y && Math.min(a.y, b.y) < box.y + box.height

const grown = ({ x, y, width, height }: Box, by: number): Box => ({ x: x - by, y: y - by, width: width + 2 * by, height: height + 2 * by })

/** Clear space the label keeps from a line, the dot and the edge. */
export const LABEL_GAP = 4

export interface LabelSpace {
  dot: Point
  radius: number
  size: { width: number; height: number }
  /** The label stays in here. */
  within: Box
  paths: readonly Path[]
}

/**
 * The box of the low point's label: above the dot, below it, left of it or right of it, the first that is clear of the
 * lines, the dot and the edge. On each side it may slide along the dot, and in from the edge. Null when no place is free.
 */
export function placeLabel({ dot, radius, size: { width, height }, within, paths }: LabelSpace): Box | null {
  const off = radius + LABEL_GAP + 1
  const inside = (at: number, from: number, room: number, length: number): number => Math.min(from + room - LABEL_GAP - length, Math.max(from + LABEL_GAP, at))
  const alongX = [dot.x - width / 2, dot.x - radius, dot.x + radius - width].map((x) => inside(x, within.x, within.width, width))
  const alongY = [dot.y - height / 2, dot.y - height + radius, dot.y - radius].map((y) => inside(y, within.y, within.height, height))
  const places: Point[] = [
    ...alongX.map((x) => ({ x, y: dot.y - off - height })),
    ...alongX.map((x) => ({ x, y: dot.y + off })),
    ...alongY.map((y) => ({ x: dot.x - off - width, y })),
    ...alongY.map((y) => ({ x: dot.x + off, y })),
  ]
  const free = places.find((place) => {
    const box = grown({ ...place, width, height }, LABEL_GAP)
    if (box.x < within.x || box.y < within.y || box.x + box.width > within.x + within.width || box.y + box.height > within.y + within.height) return false
    return paths.every((path) => path.every((point, i) => i === 0 || !enters(box, path[i - 1], point)))
  })
  return free ? { ...free, width, height } : null
}
