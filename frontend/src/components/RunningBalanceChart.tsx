import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CashflowTimeline } from '../store/api'
import { timelineEventName } from '@tally-trace/shared'
import { tokenColor } from '../utils/palette'

/** The window, and one currency's timeline body (a `by_currency` row works). */
export type ChartTimeline = Pick<
  CashflowTimeline,
  'window_start' | 'window_end' | 'opening_balance' | 'lowest_balance' | 'trough_date' | 'events'
>

/**
 * What the tooltip needs from the page, so it reads the table's own text: the signed amount of an event as its row
 * shows it, and a date as the table's Date column shows it. A chart without it (the dashboard's) has no tooltip.
 */
export interface ChartTooltipText {
  amountText: (event: ChartTimeline['events'][number]) => string
  dateText: (iso: string) => string
}

interface Props {
  timeline: ChartTimeline
  format: (n: number) => string
  height?: number
  compact?: boolean
  tooltip?: ChartTooltipText
}

const W = 720

// SVG paint reads the same tokens as everything else, so the chart re-themes
// with the page instead of staying a saturated blue island on paper. The
// balance series is ink: on a ledger the primary series is the subject, and
// colour is reserved for the exceptions (shortfall, trough).
const SERIES = tokenColor('ink')
const DANGER = tokenColor('danger')
const WARN = tokenColor('warn')
const GUIDE = tokenColor('line-strong')

/** Space kept between the tooltip and the chart's edge, in px. */
const EDGE = 4

const shortDate = (iso: string) => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(d)
}

/**
 * Single-series running-balance line: the app's cash on hand walked in date
 * order, with a zero baseline (the solvency threshold), a shaded danger zone
 * below it, and a labelled trough. No legend — one series, named by the title.
 */
export function RunningBalanceChart({ timeline, format, height = 280, compact = false, tooltip }: Props) {
  const gradId = useId()
  const tipId = useId()
  const wrapRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const tipRef = useRef<HTMLDivElement>(null)
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const [tipPos, setTipPos] = useState<{ left: number; top: number } | null>(null)
  const interactive = !compact && tooltip !== undefined
  const H = height
  const padL = compact ? 14 : 60
  const padR = compact ? 14 : 26
  const padT = 16
  const padB = compact ? 22 : 34

  const geom = useMemo(() => {
    const startT = new Date(timeline.window_start).getTime()
    const endT = new Date(timeline.window_end).getTime()
    const span = Math.max(endT - startT, 1)

    const pts = [
      { t: startT, v: timeline.opening_balance, name: 'Opening', date: timeline.window_start },
      ...timeline.events.map((e) => ({ t: new Date(e.date).getTime(), v: e.running_balance, name: timelineEventName(e), date: e.date })),
    ]

    const values = pts.map((p) => p.v)
    let yMin = Math.min(0, ...values)
    let yMax = Math.max(0, ...values)
    if (yMin === yMax) { yMax += 1; yMin -= 1 }
    const headroom = (yMax - yMin) * 0.08
    yMin -= headroom
    yMax += headroom

    const fx = (t: number) => padL + ((t - startT) / span) * (W - padL - padR)
    const fy = (v: number) => padT + (1 - (v - yMin) / (yMax - yMin)) * (H - padT - padB)

    const coords = pts.map((p) => ({ x: fx(p.t), y: fy(p.v), v: p.v, name: p.name, date: p.date }))
    const line = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ')
    const last = coords[coords.length - 1]
    const first = coords[0]
    const baseY = fy(yMin)
    const area = `${line} L${last.x.toFixed(1)},${baseY.toFixed(1)} L${first.x.toFixed(1)},${baseY.toFixed(1)} Z`
    const zeroY = fy(0)
    const troughIdx = coords.reduce((lo, c, i) => (c.v < coords[lo].v ? i : lo), 0)

    return { coords, line, area, zeroY, trough: coords[troughIdx] }
  }, [timeline, H, padL, padR, padT, padB])

  // One hover target per date that has events, in date order; the opening point is not one. A strip of the plot
  // belongs to the date nearest to it, so the pointer needs no aim.
  const days = useMemo(() => {
    const out: { key: string; x: number; y: number; first: number; indexes: number[]; from: number; to: number }[] = []
    timeline.events.forEach((e, i) => {
      const key = e.date.slice(0, 10)
      const last = out[out.length - 1]
      if (last && last.key === key) {
        last.indexes.push(i)
        last.y = geom.coords[i + 1].y
      } else {
        out.push({ key, x: geom.coords[i + 1].x, y: geom.coords[i + 1].y, first: i, indexes: [i], from: 0, to: 0 })
      }
    })
    out.forEach((d, i) => {
      // The first strip starts halfway from the opening point, so the opening point itself is no target.
      d.from = i === 0 ? Math.max(padL, (geom.coords[0].x + d.x) / 2) : (out[i - 1].x + d.x) / 2
      d.to = i === out.length - 1 ? W - padR : (d.x + out[i + 1].x) / 2
    })
    return out
  }, [timeline.events, geom.coords, padL, padR])
  const active = interactive ? days.find((d) => d.key === activeKey) ?? null : null

  const clear = useCallback(() => setActiveKey(null), [])

  // Place the card beside the guide line, flipped and clamped so it stays inside the chart box.
  useLayoutEffect(() => {
    const wrap = wrapRef.current
    const svg = svgRef.current
    const tip = tipRef.current
    const ctm = svg?.getScreenCTM()
    if (!active || !wrap || !svg || !tip || !ctm) { setTipPos(null); return }
    const place = () => {
      const m = svg.getScreenCTM()
      if (!m) return
      const box = wrap.getBoundingClientRect()
      const anchorX = m.a * active.x + m.e - box.left
      const anchorY = m.d * active.y + m.f - box.top
      const w = tip.offsetWidth
      const h = tip.offsetHeight
      const right = anchorX + 12
      const left = right + w > box.width - EDGE ? anchorX - 12 - w : right
      setTipPos({
        left: Math.max(EDGE, Math.min(left, box.width - w - EDGE)),
        top: Math.max(EDGE, Math.min(anchorY - h / 2, box.height - h - EDGE)),
      })
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [active])

  // A tap or click outside the chart hides the card. In the capture phase, because a React Aria button stops its
  // press from travelling up to the document.
  useEffect(() => {
    if (activeKey === null) return
    const onDown = (ev: PointerEvent) => {
      if (ev.target instanceof Node && wrapRef.current?.contains(ev.target)) return
      clear()
    }
    document.addEventListener('pointerdown', onDown, { capture: true })
    return () => document.removeEventListener('pointerdown', onDown, { capture: true })
  }, [activeKey, clear])

  const negative = timeline.lowest_balance < 0
  const troughColor = negative ? DANGER : WARN
  const dangerH = Math.max(0, H - padB - geom.zeroY)

  const chart = (
    <svg
      ref={svgRef}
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
        <rect x={padL} y={geom.zeroY} width={W - padL - padR} height={dangerH} fill={DANGER} opacity={0.06} />
      )}

      {/* Zero baseline */}
      <line
        x1={padL} x2={W - padR} y1={geom.zeroY} y2={geom.zeroY}
        className="text-muted" stroke="currentColor" strokeWidth={1} strokeDasharray="4 4"
      />
      {!compact && (
        <text x={padL - 8} y={geom.zeroY + 3} textAnchor="end" fontSize={11}
          className="text-muted" fill="currentColor">0</text>
      )}

      {/* Area + line */}
      <path d={geom.area} fill={`url(#${gradId})`} />
      <path d={geom.line} fill="none" stroke={SERIES} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />

      {/* Event points (rose when the balance is negative there) */}
      {geom.coords.map((c, i) => (
        <circle key={i} data-testid="chart-point" cx={c.x} cy={c.y} r={i === 0 ? 3 : 3.2}
          fill={c.v < 0 ? DANGER : SERIES}
          className="stroke-paper" strokeWidth={1.5} />
      ))}

      {/* Trough marker + direct label */}
      <circle cx={geom.trough.x} cy={geom.trough.y} r={5.5} fill="none" stroke={troughColor} strokeWidth={2} />
      {!compact && (
        <text
          x={Math.min(Math.max(geom.trough.x, padL + 40), W - padR - 40)}
          y={geom.trough.y > geom.zeroY ? geom.trough.y + 18 : geom.trough.y - 10}
          textAnchor="middle" fontSize={11} fontWeight={600}
          style={{ fill: troughColor }}
        >
          Low {format(timeline.lowest_balance)}{timeline.trough_date ? ` · ${shortDate(timeline.trough_date)}` : ''}
        </text>
      )}

      {/* Guide line and ring at the date being read */}
      {active && (
        <g pointerEvents="none" data-testid="chart-guide">
          <line x1={active.x} x2={active.x} y1={padT} y2={H - padB} stroke={GUIDE} strokeWidth={1} />
          {active.indexes.map((i) => (
            <circle key={i} cx={geom.coords[i + 1].x} cy={geom.coords[i + 1].y} r={6} fill="none" stroke={SERIES} strokeWidth={1.5} />
          ))}
        </g>
      )}

      {/* Hover targets: one focusable strip per date with events */}
      {tooltip && interactive && days.map((d) => (
        <rect
          key={d.key}
          data-testid="chart-target"
          data-date={d.key}
          x={d.from} width={Math.max(d.to - d.from, 1)} y={padT} height={Math.max(H - padT - padB, 1)}
          fill="transparent" tabIndex={0} strokeWidth={2} style={{ outline: 'none', cursor: 'default' }}
          className="focus-visible:stroke-ink"
          aria-label={`${tooltip.dateText(d.key)}: ${d.indexes.map((i) => timelineEventName(timeline.events[i])).join(', ')}`}
          aria-describedby={activeKey === d.key ? tipId : undefined}
          onMouseEnter={() => setActiveKey(d.key)}
          onFocus={() => setActiveKey(d.key)}
          onBlur={clear}
          onClick={() => setActiveKey(d.key)}
          onKeyDown={(ev) => {
            if (ev.key === 'Escape') { clear(); return }
            // A day with more rows than the card holds scrolls by key, so every row can be read. At the end of the
            // card the key goes on to the page.
            const tip = tipRef.current
            const step = ev.key === 'ArrowDown' ? 40 : ev.key === 'ArrowUp' ? -40 : ev.key === 'PageDown' ? 200 : ev.key === 'PageUp' ? -200 : 0
            if (!tip || step === 0) return
            const room = step > 0 ? tip.scrollHeight - tip.clientHeight - tip.scrollTop : tip.scrollTop
            if (room > 1) { ev.preventDefault(); tip.scrollBy({ top: step }) }
          }}
        />
      ))}

      {/* X-axis endpoints */}
      {!compact && (
        <>
          <text x={padL} y={H - 8} fontSize={11} textAnchor="start"
            className="text-muted" fill="currentColor">{shortDate(timeline.window_start)}</text>
          <text x={W - padR} y={H - 8} fontSize={11} textAnchor="end"
            className="text-muted" fill="currentColor">{shortDate(timeline.window_end)}</text>
        </>
      )}
    </svg>
  )

  if (!interactive) return chart
  return (
    <div ref={wrapRef} className="relative" data-testid="chart-box" onMouseLeave={clear}>
      {chart}
      {active && tooltip && (
        <div
          ref={tipRef}
          id={tipId}
          role="tooltip"
          data-testid="chart-tooltip"
          // Pressing the card must not pull focus off the date, which would close it.
          onMouseDown={(ev) => ev.preventDefault()}
          onClick={(ev) => {
            // The card can cover other dates: a tap on it that lands on one of their strips selects that date.
            const hit = document.elementsFromPoint(ev.clientX, ev.clientY).find((el) => el instanceof SVGElement && el.dataset.testid === 'chart-target')
            if (!(hit instanceof SVGElement) || hit.dataset.date === undefined || hit.dataset.date === activeKey) return
            setActiveKey(hit.dataset.date)
            hit.focus()
          }}
          className="absolute z-10 overflow-y-auto border border-line bg-surface text-ink rounded p-3 shadow-overlay text-xs overscroll-contain"
          style={{
            left: tipPos?.left ?? 0,
            top: tipPos?.top ?? 0,
            visibility: tipPos ? 'visible' : 'hidden',
            maxWidth: `min(18rem, calc(100% - ${EDGE * 2}px))`,
            maxHeight: `calc(100% - ${EDGE * 2}px)`,
          }}
        >
          <p className="font-semibold text-muted" data-testid="chart-tooltip-date">{tooltip.dateText(active.key)}</p>
          <ul className="mt-1 space-y-2">
            {active.indexes.map((i) => {
              const e = timeline.events[i]
              return (
                <li key={i} data-testid="chart-tooltip-item">
                  <p className="font-medium" data-testid="chart-tooltip-name">{timelineEventName(e)}</p>
                  <p className="flex justify-between gap-4">
                    <span data-testid="chart-tooltip-amount">{tooltip.amountText(e)}</span>
                    <span className={`font-semibold ${e.running_balance < 0 ? 'text-danger' : ''}`} data-testid="chart-tooltip-balance">{format(e.running_balance)}</span>
                  </p>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}
