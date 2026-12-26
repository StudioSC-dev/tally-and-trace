// The forecast chart (STU-991): the balance day by day, money in and out under it, and the day being read. This file
// is the only one that may import Recharts, and it is loaded on demand (`chartFile.ts`).
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent, RefObject } from 'react'
import { Area, Bar, CartesianGrid, ComposedChart, Line, ReferenceArea, ReferenceDot, ReferenceLine, XAxis, YAxis, ZIndexLayer } from 'recharts'
import type { BarShapeProps, XAxisTickContentProps, YAxisTickContentProps } from 'recharts'
import type { CashflowDayBalance, CashflowGroup, CashflowTimeline } from '@tally-trace/shared'
import { formatSigned, formatWhole } from '../../utils/amount'
import { dayText } from '../../utils/calendarDay'
import type { CurrencyCode } from '../../utils/currency'
import type { UsualBalance } from '../../utils/estimate'
import { tokenColor } from '../../utils/palette'
import { dateMarks, dayAt, placeLabel, roundScale, shortAmount, threeStepScale } from './chartScale'
import type { DateMark, Point } from './chartScale'

/** How a day was chosen: a mouse only passes over, a touch and a key mean it. */
export type ChosenBy = 'mouse' | 'touch' | 'key'

export interface BalanceChartProps {
  currency: CurrencyCode
  /** The balance before the first day's items. */
  opening: number
  /** The balance at the end of each day, in order. */
  days: readonly CashflowDayBalance[]
  lowest: number
  /** Null: the opening balance is the lowest. */
  lowestOn: string | null
  /** Set while usual spending counts: its balance is a dashed line in its likely range, and the low point is its own. */
  usual?: UsualBalance
  /** The height of the balance, as classes. */
  height: string
  /** The low point has no label, and there are three amounts at the side. */
  small?: boolean
  /** Money in and out, drawn under the balance. */
  bars?: { groups: readonly CashflowGroup[]; by: NonNullable<CashflowTimeline['grouping']> }
  /** Lets days be read: by pointing, touching and the arrow keys. Without it the chart is a picture. */
  reading?: {
    /** The chart's name for a screen reader. */
    label: string
    /** The chosen day, `YYYY-MM-DD`. */
    day: string | null
    onDay: (day: string | null, by: ChosenBy) => void
  }
  /** Called once, with what was drawn, when the chart is first put on the page. */
  onDrawn?: (drawing: HTMLElement) => void
}

const TEXT = 13
const LABEL_WEIGHT = 600
/** The label's box as a browser measures it, so its halo stays off the dot too. */
const LABEL_HEIGHT = 24
const DOT = 5.5
/** The mark on the chosen day. Both it and the low dot reach 1 px further with their edges. */
const MARK = 5
/** Space beside the plot, and under it: for the dates, or for the low label when the dates are under the bars. */
const RIGHT = 8
const TOP = 16
const BARS_TOP = 8
const DATES = 30
const LABEL_ROOM = 36
const AXIS_GAP = 8
const AXIS_LEAST = 28
const BAR_MOST = 26
/** The least a bar is drawn at: one day of 90 on a phone has under 3 px, and its bar takes a part of the gaps beside it. */
const BAR_LEAST = 3
const BAR_GAP = 2
/** How far a finger goes before it is dragging. */
const DRAG = 8

const INK = tokenColor('ink')
const MUTED = tokenColor('muted')
const GRID = tokenColor('line')
const STRONG = tokenColor('line-strong')
const DANGER = tokenColor('danger')
const WARN = tokenColor('warn')
const SURFACE = tokenColor('surface')
const MONEY_IN = tokenColor('ok')

const BY = { day: 'by day', week: 'by week', month: 'by month' } as const

let pen: CanvasRenderingContext2D | null | undefined
/** How wide a text is drawn at the chart's size. */
function textWidth(text: string, weight = 400): number {
  pen ??= document.createElement('canvas').getContext('2d')
  if (!pen) return text.length * TEXT * 0.6
  pen.font = `${weight} ${TEXT}px ${getComputedStyle(document.body).fontFamily}`
  return Math.ceil(pen.measureText(text).width)
}

/** Draws again when a font arrives, since every width changes with it. */
function useFonts(): number {
  const [arrivals, setArrivals] = useState(0)
  useEffect(() => {
    const arrived = (): void => setArrivals((n) => n + 1)
    document.fonts.addEventListener('loadingdone', arrived)
    return () => document.fonts.removeEventListener('loadingdone', arrived)
  }, [])
  return arrivals
}

interface Size {
  width: number
  height: number
}

/** An element's size, zero until it is known. */
function useSize(ref: RefObject<HTMLElement | null>): Size {
  const [size, setSize] = useState<Size>({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const read = (): void => {
      const { clientWidth: width, clientHeight: height } = element
      setSize((was) => (was.width === width && was.height === height ? was : { width, height }))
    }
    read()
    const watcher = new ResizeObserver(read)
    watcher.observe(element)
    return () => watcher.disconnect()
  }, [ref])
  return size
}

const amountTick = (currency: CurrencyCode) =>
  function AmountTick({ x, y, payload }: YAxisTickContentProps) {
    return (
      <text x={x} y={y} dy="0.36em" textAnchor="end" fontSize={TEXT} fill={MUTED} data-testid="chart-amount">
        {shortAmount(Number(payload.value), currency)}
      </text>
    )
  }

const dateTick = (marks: readonly DateMark[]) =>
  function DateTick({ x, y, payload }: XAxisTickContentProps) {
    return (
      <text x={x} y={y} dy="0.8em" textAnchor="middle" fontSize={TEXT} fill={MUTED} data-testid="chart-date">
        {marks.find(({ day }) => day + 0.5 === Number(payload.value))?.text}
      </text>
    )
  }

export function BalanceChart({ currency, opening, days, lowest: scheduledLowest, lowestOn: scheduledLowestOn, usual, height, small = false, bars, reading, onDrawn }: BalanceChartProps) {
  const frameRef = useRef<HTMLDivElement>(null)
  const drawingRef = useRef<HTMLDivElement>(null)
  const balanceRef = useRef<HTMLDivElement>(null)
  const barsRef = useRef<HTMLDivElement>(null)
  const size = useSize(balanceRef)
  const barsSize = useSize(barsRef)
  const fonts = useFonts()

  const drawn = useRef(false)
  useLayoutEffect(() => {
    if (drawn.current || size.width === 0 || !drawingRef.current) return
    drawn.current = true
    onDrawn?.(drawingRef.current)
  }, [size.width, onDrawn])

  const { lowest, lowestOn } = usual ?? { lowest: scheduledLowest, lowestOn: scheduledLowestOn }
  const count = days.length
  const under = bars ? LABEL_ROOM : DATES
  const lowAt = lowestOn === null ? -1 : days.findIndex(({ date }) => date.slice(0, 10) === lowestOn.slice(0, 10))

  const balance = useMemo(
    () => {
      const values = [opening, lowest, ...days.map((d) => d.balance), ...(usual?.days.flatMap((d) => [d.estimated, d.low, d.high]) ?? [])]
      return small ? threeStepScale(values) : roundScale(values, Math.max(2, Math.floor((size.height - TOP - under) / 52)))
    },
    [opening, lowest, days, usual, size.height, under, small],
  )
  const moved = useMemo(
    () => (bars ? roundScale(bars.groups.flatMap((g) => [g.money_in, -g.money_out]), 3) : null),
    [bars],
  )
  const axis = useMemo(() => {
    void fonts
    const widths = [...balance.steps, ...(moved?.steps ?? [])].map((step) => textWidth(shortAmount(step, currency)))
    return Math.max(AXIS_LEAST, ...widths.map((width) => width + AXIS_GAP))
  }, [balance, moved, currency, fonts])
  const plot = Math.max(0, size.width - axis - RIGHT)
  const marks = useMemo(() => {
    void fonts
    return dateMarks(days.map((d) => d.date), plot, textWidth)
  }, [days, plot, fonts])

  // The line starts at the left edge with the opening balance. Each day then holds the balance it ends with.
  const line = useMemo(
    () => {
      const estimates = days.map((_, i) => {
        const d = usual?.days[i]
        return d && { estimated: d.estimated, range: [d.low, d.high] }
      })
      return [{ at: 0, balance: opening }, ...days.map((d, i) => ({ at: i, balance: d.balance, ...estimates[i] })), { at: count, balance: days[count - 1]?.balance ?? opening, ...estimates[count - 1] }]
    },
    [opening, days, usual, count],
  )
  const toX = (at: number): number => axis + (at / count) * plot
  const toY = (amount: number): number => TOP + ((balance.high - amount) / (balance.high - balance.low)) * (size.height - TOP - under)

  // The low point: the middle of its day, or the start of the line when nothing goes below the opening balance.
  const low = lowAt < 0 ? { at: 0, from: opening } : { at: lowAt + 0.5, from: usual?.days[lowAt].estimated === lowest ? lowest : days[lowAt].balance }
  const dips = lowest < low.from
  const lowText = `Low ${usual ? `about ${formatWhole(lowest, currency)}` : formatSigned(lowest, currency)}, ${lowAt < 0 ? 'now' : dayText(days[lowAt].date, days[0].date)}`
  const dot: Point = { x: toX(low.at), y: toY(lowest) }
  /** The corners of a line in steps. */
  const cornersOf = (points: readonly { at: number; amount: number }[]): Point[] =>
    points.flatMap(({ at, amount }, i) => [...(i === 0 ? [] : [{ x: toX(at), y: toY(points[i - 1].amount) }]), { x: toX(at), y: toY(amount) }])
  const label =
    plot > 0 && !small
      ? placeLabel({
          dot,
          radius: DOT + 1,
          size: { width: textWidth(lowText, LABEL_WEIGHT) + 2, height: LABEL_HEIGHT },
          within: { x: axis, y: 0, width: plot + RIGHT, height: bars ? size.height : size.height - DATES },
          paths: [
            cornersOf(line.map((point) => ({ at: point.at, amount: point.balance }))),
            cornersOf(line.flatMap(({ at, estimated }) => (estimated === undefined ? [] : [{ at, amount: estimated }]))),
            dips ? [{ x: dot.x, y: toY(low.from) }, dot] : [],
          ],
        })
      : null

  const chosen = reading?.day == null ? -1 : days.findIndex(({ date }) => date.slice(0, 10) === reading.day)
  // Where the chosen day's mark would touch the low dot it is an open ring, larger than the dot and under it.
  const onLow = chosen >= 0 && Math.hypot(toX(chosen + 0.5) - dot.x, toY(days[chosen].balance) - dot.y) < DOT + MARK + 2

  const xAxis = { dataKey: 'at', type: 'number' as const, domain: [0, count], ticks: marks.map(({ day }) => day + 0.5), interval: 0 as const, tickSize: 0, tickLine: false, axisLine: false, tickMargin: 14, height: DATES, allowDataOverflow: true, tick: dateTick(marks) }
  const yAxis = { width: axis, tickSize: 0, tickLine: false, axisLine: false, tickMargin: AXIS_GAP, interval: 0 as const, allowDataOverflow: true, tick: amountTick(currency) }
  const still = { accessibilityLayer: false, className: 'pointer-events-none' }
  const guide = chosen < 0 ? null : <ReferenceLine x={chosen + 0.5} stroke={INK} strokeOpacity={0.5} zIndex={350} className="chart-guide" />

  const barData = bars?.groups.map((group) => {
    const first = days.findIndex(({ date }) => date.slice(0, 10) === group.start.slice(0, 10))
    const last = days.findIndex(({ date }) => date.slice(0, 10) === group.end.slice(0, 10))
    return { at: (first + last + 1) / 2, days: last - first + 1, in: group.money_in, out: -group.money_out }
  })
  // A group cut short by the period gets a narrower bar, so none reaches the next.
  const bar = (name: string) =>
    function GroupBar({ x, y, width, height: tall, payload }: BarShapeProps) {
      const wide = Math.max(BAR_LEAST, Math.min(BAR_MOST, ((payload as { days: number }).days / count) * plot - BAR_GAP))
      if (!tall) return <g />
      return <rect x={Number(x) + Number(width) / 2 - wide / 2} y={Math.min(Number(y), Number(y) + tall)} width={wide} height={Math.abs(tall)} fill={name === 'chart-in' ? MONEY_IN : STRONG} data-testid={name} />
    }

  const drawing = (
    <div ref={drawingRef} data-testid="forecast-chart-drawing" aria-hidden="true" className="pointer-events-none">
      <div ref={balanceRef} className={height} data-testid="chart-balance">
        {plot > 0 && count > 0 && (
          <ComposedChart data={line} width={size.width} height={size.height} margin={{ top: TOP, right: RIGHT, bottom: bars ? LABEL_ROOM : 0, left: 0 }} {...still}>
            <CartesianGrid vertical={false} syncWithTicks stroke={GRID} />
            {balance.low < 0 && <ReferenceArea y1={balance.low} y2={0} fill={DANGER} fillOpacity={0.08} stroke="none" className="chart-below-zero" />}
            <XAxis {...xAxis} hide={bars !== undefined} />
            <YAxis {...yAxis} domain={[balance.low, balance.high]} ticks={balance.steps} />
            <ReferenceLine y={0} stroke={STRONG} strokeWidth={1.5} className="chart-zero" />
            {guide}
            {usual && <Area dataKey="range" type="stepAfter" stroke="none" fill={MUTED} fillOpacity={0.2} dot={false} activeDot={false} isAnimationActive={false} className="chart-range" />}
            <Line dataKey="balance" type="stepAfter" stroke={INK} strokeWidth={2.25} dot={false} activeDot={false} isAnimationActive={false} className="chart-line" />
            {usual && <Line dataKey="estimated" type="stepAfter" stroke={MUTED} strokeWidth={2} strokeDasharray="5 4" dot={false} activeDot={false} isAnimationActive={false} className="chart-usual" />}
            {dips && <ReferenceLine segment={[{ x: low.at, y: low.from }, { x: low.at, y: lowest }]} stroke={INK} strokeWidth={1} className="chart-dip" />}
            <ReferenceDot x={low.at} y={lowest} r={DOT} fill={usual?.couldRunShort ? WARN : lowest < 0 ? DANGER : INK} stroke={SURFACE} strokeWidth={2} zIndex={650} className="chart-low" />
            {chosen >= 0 && <ReferenceDot x={chosen + 0.5} y={days[chosen].balance} r={onLow ? DOT + 3 : MARK} fill={onLow ? 'none' : SURFACE} stroke={INK} strokeWidth={2} className="chart-chosen" />}
            {label && (
              <ZIndexLayer zIndex={2000}>
                <text x={label.x} y={label.y + label.height / 2} dy="0.36em" fontSize={TEXT} fontWeight={LABEL_WEIGHT} fill={INK} stroke={SURFACE} strokeWidth={6} strokeLinejoin="round" paintOrder="stroke" data-testid="chart-low-label">
                  {lowText}
                </text>
              </ZIndexLayer>
            )}
          </ComposedChart>
        )}
      </div>
      {bars && moved && (
        <>
          <p className="text-sm text-muted" style={{ paddingLeft: axis }} data-testid="chart-bars-title">Money in and out, {BY[bars.by]}</p>
          <div ref={barsRef} className="h-36" data-testid="chart-bars">
            {plot > 0 && count > 0 && barsSize.height > 0 && (
              <ComposedChart data={barData} width={size.width} height={barsSize.height} margin={{ top: BARS_TOP, right: RIGHT, bottom: 0, left: 0 }} stackOffset="sign" {...still}>
                <XAxis {...xAxis} />
                <YAxis {...yAxis} domain={[moved.low, moved.high]} ticks={moved.steps} />
                <ReferenceLine y={0} stroke={STRONG} strokeWidth={1} />
                {guide}
                <Bar dataKey="in" stackId="moved" barSize={BAR_MOST} isAnimationActive={false} shape={bar('chart-in')} />
                <Bar dataKey="out" stackId="moved" barSize={BAR_MOST} isAnimationActive={false} shape={bar('chart-out')} />
              </ComposedChart>
            )}
          </div>
        </>
      )}
    </div>
  )

  // The day under the pointer. A finger that goes up or down scrolls the page, which the browser says by cancelling.
  const byMouse = useRef(false)
  const mouseAt = useRef<Point | null>(null)
  const finger = useRef<(Point & { id: number; reads: boolean }) | null>(null)
  const choose = (index: number, by: ChosenBy): void => {
    byMouse.current = by === 'mouse'
    if (days[index]) reading?.onDay(days[index].date.slice(0, 10), by)
  }
  const chooseAt = (clientX: number, by: ChosenBy): void => {
    const box = frameRef.current?.getBoundingClientRect()
    if (!box || plot <= 0) return
    const index = dayAt(clientX - box.left - axis, plot, count)
    if (index !== chosen || by !== 'mouse') choose(index, by)
  }
  const onPointerDown = (e: PointerEvent): void => {
    if (e.pointerType !== 'mouse' && e.isPrimary) finger.current = { id: e.pointerId, x: e.clientX, y: e.clientY, reads: false }
  }
  const onPointerMove = (e: PointerEvent): void => {
    if (e.pointerType === 'mouse') {
      // A page that scrolls under a still mouse is not pointing.
      if (mouseAt.current?.x === e.clientX && mouseAt.current.y === e.clientY) return
      mouseAt.current = { x: e.clientX, y: e.clientY }
      chooseAt(e.clientX, 'mouse')
      return
    }
    const touch = finger.current
    if (touch?.id !== e.pointerId) return
    const across = Math.abs(e.clientX - touch.x)
    // More across than down: a slanted swipe scrolls the page.
    if (across > DRAG && across > Math.abs(e.clientY - touch.y)) touch.reads = true
    if (touch.reads) chooseAt(e.clientX, 'touch')
  }
  const onPointerUp = (e: PointerEvent): void => {
    const touch = finger.current
    if (touch?.id !== e.pointerId) return
    finger.current = null
    if (!touch.reads && Math.abs(e.clientY - touch.y) <= DRAG) chooseAt(e.clientX, 'touch')
  }
  const onPointerLeave = (e: PointerEvent): void => {
    if (e.pointerType !== 'mouse') return
    mouseAt.current = null
    if (byMouse.current) reading?.onDay(null, 'mouse')
  }
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
    if (e.key === 'Escape') {
      if (chosen >= 0) reading?.onDay(null, 'key')
      return
    }
    const next =
      e.key === 'Home' ? 0
      : e.key === 'End' ? count - 1
      : e.key === 'ArrowLeft' || e.key === 'ArrowRight' ? (chosen < 0 ? 0 : Math.min(count - 1, Math.max(0, chosen + (e.key === 'ArrowLeft' ? -1 : 1))))
      : null
    if (next === null) return
    e.preventDefault()
    choose(next, 'key')
  }

  if (!reading) return drawing
  return (
    <div
      ref={frameRef}
      role="application"
      aria-label={reading.label}
      tabIndex={0}
      className="focus-ring touch-pan-y touch-pinch-zoom select-none rounded"
      data-testid="forecast-chart"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => (finger.current = null)}
      onPointerLeave={onPointerLeave}
      onKeyDown={onKeyDown}
    >
      {drawing}
    </div>
  )
}
