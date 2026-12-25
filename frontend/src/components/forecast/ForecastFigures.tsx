// The four figures of a forecast (STU-991). The lowest point leads. Without figures they are outlines of the same size.
import { memo, useRef } from 'react'
import { useFittedText } from '../../hooks/useFittedText'
import { formatSigned } from '../../utils/amount'
import type { CurrencyCode } from '../../utils/currency'
import { Skeleton } from '../Loading'
import { shortDate } from '../../utils/calendarDay'

interface Props {
  currency: CurrencyCode
  opening: number
  closing: number
  lowest: number
  /** Null: the opening balance is the lowest. */
  lowestOn: string | null
  /** The period's last day. */
  lastDay: string | undefined
}

const FRAME = 'grid gap-y-3 sm:grid-cols-[minmax(0,1.6fr)_repeat(3,minmax(0,1fr))] sm:gap-x-6'
/** On a phone a figure is a line of its own: its name, then its amount. */
const SMALL = 'flex items-baseline justify-between gap-4 max-sm:h-6 sm:block'
const AMOUNT = 'min-w-0 whitespace-nowrap tnum text-lg/6 font-semibold sm:text-lg/9'

const colour = (amount: number): string => (amount < 0 ? 'text-danger' : 'text-ink')

export const ForecastFigures = memo(function ForecastFigures({ currency, opening, closing, lowest, lowestOn, lastDay }: Props) {
  const ref = useRef<HTMLDListElement>(null)
  useFittedText(ref)
  const change = closing - opening
  return (
    <dl ref={ref} className={FRAME} data-testid="forecast-figures">
      <div className="min-w-0">
        <dt className="text-sm text-muted">Lowest point</dt>
        <dd className={`tnum text-3xl/9 font-semibold whitespace-nowrap ${colour(lowest)}`} data-fit="lead" data-testid="forecast-lowest">{formatSigned(lowest, currency)}</dd>
        <dd className="text-sm text-muted">{lowestOn === null ? 'now' : shortDate(lowestOn)}</dd>
      </div>
      {[
        { label: 'Now', amount: opening, tone: colour(opening) },
        { label: lastDay === undefined ? 'At the end' : `On ${shortDate(lastDay)}`, amount: closing, tone: colour(closing) },
        { label: 'Change', amount: change, tone: change < 0 ? 'text-danger' : 'text-ok' },
      ].map(({ label, amount, tone }) => (
        <div key={label} className={`min-w-0 ${SMALL}`}>
          <dt className="shrink-0 text-sm text-muted">{label}</dt>
          <dd className={`${AMOUNT} ${tone}`} data-fit="under-lead" data-testid="forecast-figure">{formatSigned(amount, currency)}</dd>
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
