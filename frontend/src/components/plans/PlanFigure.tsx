import { formatSigned } from '../../utils/amount'
import type { PlanTotal } from '../../utils/planTotals'
import { Skeleton } from '../Loading'

interface Props {
  /** One for each currency, the main one first. Null while it is loading. */
  totals: PlanTotal[] | null
  /** What the first amount is: "left" or "saved". */
  word: string
  /** What it adds up couldn't be loaded. */
  failed?: boolean
}

/** The number a tab of Plans leads with (STU-993), the largest figure on it. Each currency has its own line. */
export function PlanFigure({ totals, word, failed = false }: Props) {
  if (totals === null) {
    return (
      <div className="text-2xl font-semibold text-muted" data-testid="plan-figure-pending">
        {failed ? '—' : <Skeleton className="h-8 w-48 rounded" />}
      </div>
    )
  }
  if (totals.length === 0) return null
  return (
    <div data-testid="plan-figure">
      {totals.map(({ currency, part, whole, note }, index) => (
        <div key={currency}>
          <p className="flex flex-wrap items-baseline gap-x-2 text-sm text-muted" data-testid={index === 0 ? 'plan-figure-main' : 'plan-figure-other'}>
            <span className={`font-semibold break-words ${part < 0 ? 'text-danger' : 'text-ink'} ${index === 0 ? 'text-2xl' : 'text-sm'}`}>{`${formatSigned(part, currency)} ${word}`}</span>
            {' '}
            <span>{`of ${formatSigned(whole, currency)}`}</span>
          </p>
          {note && <p className="text-xs text-warn" data-testid="plan-figure-note">{note}</p>}
        </div>
      ))}
    </div>
  )
}
