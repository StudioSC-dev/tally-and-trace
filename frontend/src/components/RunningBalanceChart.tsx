import { useId, useMemo } from 'react'
import type { CashflowTimeline } from '../store/api'
import { tokenColor } from '../utils/palette'

/** The window, and one currency's timeline body (a `by_currency` row works). */
export type ChartTimeline = Pick<
  CashflowTimeline,
  'window_start' | 'window_end' | 'opening_balance' | 'lowest_balance' | 'trough_date' | 'events'
>

interface Props {
  timeline: ChartTimeline
  format: (n: number) => string
  height: number
}

const W = 720
const PAD_X = 14
const PAD_TOP = 16
const PAD_BOTTOM = 22

// SVG paint reads the same tokens as everything else, so the chart re-themes
// with the page instead of staying a saturated blue island on paper. The
// balance series is ink: on a ledger the primary series is the subject, and
// colour is reserved for the exceptions (shortfall, trough).
const SERIES = tokenColor('ink')
const DANGER = tokenColor('danger')
const WARN = tokenColor('warn')

/**
 * Home's running-balance line: the app's cash on hand walked in date
 * order, with a zero baseline (the solvency threshold), a shaded danger zone
 * below it, and a marked trough. No legend — one series, named by the title.
 */
export function RunningBalanceChart({ timeline, format, height: H }: Props) {
  const gradId = useId()

  const geom = useMemo(() => {
    const startT = new Date(timeline.window_start).getTime()
    const endT = new Date(timeline.window_end).getTime()
    const span = Math.max(endT - startT, 1)

    const pts = [
      { t: startT, v: timeline.opening_balance },
      ...timeline.events.map((e) => ({ t: new Date(e.date).getTime(), v: e.running_balance })),
    ]

    const values = pts.map((p) => p.v)
    let yMin = Math.min(0, ...values)
    let yMax = Math.max(0, ...values)
    if (yMin === yMax) { yMax += 1; yMin -= 1 }
    const headroom = (yMax - yMin) * 0.08
    yMin -= headroom
    yMax += headroom

    const fx = (t: number) => PAD_X + ((t - startT) / span) * (W - PAD_X * 2)
    const fy = (v: number) => PAD_TOP + (1 - (v - yMin) / (yMax - yMin)) * (H - PAD_TOP - PAD_BOTTOM)

    const coords = pts.map((p) => ({ x: fx(p.t), y: fy(p.v), v: p.v }))
    const line = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ')
    const last = coords[coords.length - 1]
    const first = coords[0]
    const baseY = fy(yMin)
    const area = `${line} L${last.x.toFixed(1)},${baseY.toFixed(1)} L${first.x.toFixed(1)},${baseY.toFixed(1)} Z`
    const zeroY = fy(0)
    const troughIdx = coords.reduce((lo, c, i) => (c.v < coords[lo].v ? i : lo), 0)

    return { coords, line, area, zeroY, trough: coords[troughIdx] }
  }, [timeline, H])

  const troughColor = timeline.lowest_balance < 0 ? DANGER : WARN
  const dangerH = Math.max(0, H - PAD_BOTTOM - geom.zeroY)

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      width="100%"
      height={H}
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label={`Projected running balance from ${timeline.window_start} to ${timeline.window_end}. Lowest ${format(timeline.lowest_balance)}${timeline.trough_date ? ` on ${timeline.trough_date}` : ''}.`}
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={SERIES} stopOpacity={0.22} />
          <stop offset="100%" stopColor={SERIES} stopOpacity={0.02} />
        </linearGradient>
      </defs>

      {/* Danger zone: anything below the zero line is a shortfall */}
      {dangerH > 0 && (
        <rect x={PAD_X} y={geom.zeroY} width={W - PAD_X * 2} height={dangerH} fill={DANGER} opacity={0.06} />
      )}

      {/* Zero baseline */}
      <line
        x1={PAD_X} x2={W - PAD_X} y1={geom.zeroY} y2={geom.zeroY}
        className="text-muted" stroke="currentColor" strokeWidth={1} strokeDasharray="4 4"
      />

      {/* Area + line */}
      <path d={geom.area} fill={`url(#${gradId})`} />
      <path d={geom.line} fill="none" stroke={SERIES} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />

      {/* Event points (rose when the balance is negative there) */}
      {geom.coords.map((c, i) => (
        <circle key={i} data-testid="chart-point" cx={c.x} cy={c.y} r={i === 0 ? 3 : 3.2}
          fill={c.v < 0 ? DANGER : SERIES}
          className="stroke-paper" strokeWidth={1.5} />
      ))}

      {/* Trough marker */}
      <circle cx={geom.trough.x} cy={geom.trough.y} r={5.5} fill="none" stroke={troughColor} strokeWidth={2} />
    </svg>
  )
}
