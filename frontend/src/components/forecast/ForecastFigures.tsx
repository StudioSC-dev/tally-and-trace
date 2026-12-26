// The four figures of a forecast (STU-991). The lowest point leads. Without figures they are outlines of the same size.
import { memo, useRef } from 'react'
import { useFittedText } from '../../hooks/useFittedText'
import { formatSigned, formatWhole } from '../../utils/amount'
import type { CurrencyCode } from '../../utils/currency'
import { Skeleton } from '../Loading'
import { dayText } from '../../utils/calendarDay'
import type { UsualBalance } from '../../utils/estimate'

interface Props {
  currency: CurrencyCode
  opening: number
  closing: number
  lowest: number
  /** Null: the opening balance is the lowest. */
  lowestOn: string | null
  /** The period's first day, which is today, and its last. */
  firstDay: string | undefined
  lastDay: string | undefined
  /** Set while usual spending counts: every figure but "Now" is then an estimate. */
  usual?: UsualBalance
  /**
   * The first three alone, a size smaller, and under one another where they stand beside a chart. `lowestId` is the
   * lowest point's.
   */
  small?: { lowestId: string }
}

const FRAME = 'grid gap-y-3 sm:grid-cols-[minmax(0,1.6fr)_repeat(3,minmax(0,1fr))] sm:gap-x-6'
/** On a phone a figure is a line of its own: its name, then its amount. */
const SMALL = 'flex items-baseline justify-between gap-4 max-sm:h-6 sm:block'
const AMOUNT = 'min-w-0 whitespace-nowrap tnum text-lg/6 font-semibold'
const LARGE_AMOUNT = 'sm:text-lg/9'

/** The same for the first three, which are lines of their own again from 1024px. */
const SIDE_FRAME = 'grid gap-y-3 sm:max-lg:grid-cols-[minmax(0,1.6fr)_repeat(2,minmax(0,1fr))] sm:max-lg:gap-x-6'
const SIDE_SMALL = 'flex items-baseline justify-between gap-4 max-sm:h-6 sm:max-lg:block lg:h-6'
const SIDE_AMOUNT = 'sm:max-lg:text-lg/9'

/** Red for what is scheduled below zero, amber for what only the estimate puts there. */
const colour = (scheduled: number, estimated = scheduled): string => (scheduled < 0 ? 'text-danger' : estimated < 0 ? 'text-warn' : 'text-ink')

export const ForecastFigures = memo(function ForecastFigures({ currency, opening, closing, lowest, lowestOn, firstDay, lastDay, usual, small }: Props) {
  const ref = useRef<HTMLDListElement>(null)
  useFittedText(ref)
  const last = usual ? usual.days[usual.days.length - 1].estimated : closing
  const name = (words: string): string => (usual ? `${words}, about` : words)
  const write = usual ? formatWhole : formatSigned
  const low = usual ?? { lowest, lowestOn, couldRunShort: false }
  const rest = [
    { label: 'Now', text: formatSigned(opening, currency), tone: colour(opening) },
    { label: name(lastDay === undefined ? 'At the end' : `On ${dayText(lastDay, firstDay)}`), text: write(last, currency), tone: colour(closing, last) },
    ...(small ? [] : [{ label: name('Change'), text: write(last - opening, currency), tone: closing < opening ? 'text-danger' : last < opening ? 'text-warn' : 'text-ok' }]),
  ]
  return (
    <dl ref={ref} className={small ? SIDE_FRAME : FRAME} data-testid="forecast-figures">
      <div id={small?.lowestId} className="min-w-0">
        <dt className="text-sm text-muted">{usual ? 'Lowest, about' : 'Lowest point'}</dt>
        <dd className={`tnum ${small ? 'text-2xl/9' : 'text-3xl/9'} font-semibold whitespace-nowrap ${low.couldRunShort ? 'text-warn' : colour(lowest)}`} data-fit="lead" data-testid="forecast-lowest">{write(low.lowest, currency)}</dd>
        <dd className="text-sm text-muted">{low.lowestOn === null ? 'now' : dayText(low.lowestOn, firstDay)}</dd>
      </div>
      {rest.map(({ label, text, tone }) => (
        <div key={label} className={`min-w-0 ${small ? SIDE_SMALL : SMALL}`}>
          <dt className="shrink-0 text-sm text-muted">{label}</dt>
          <dd className={`${AMOUNT} ${small ? SIDE_AMOUNT : LARGE_AMOUNT} ${tone}`} data-fit="under-lead" data-testid="forecast-figure">{text}</dd>
        </div>
      ))}
    </dl>
  )
})

export function FiguresOutline() {
  return (
    <div className={FRAME} data-testid="forecast-figures">
      <div className="flex h-19 flex-col justify-between py-1" data-testid="forecast-lowest-pending">
        <Skeleton className="h-3 w-24 rounded" />
        <Skeleton className="h-7 w-44 rounded" />
        <Skeleton className="h-3 w-12 rounded" />
      </div>
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex h-6 items-center justify-between sm:h-14 sm:flex-col sm:items-start sm:py-1">
          <Skeleton className="h-3 w-16 rounded" />
          <Skeleton className="h-5 w-28 max-w-full rounded" />
        </div>
      ))}
    </div>
  )
}
