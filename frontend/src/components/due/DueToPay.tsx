import { shortDay } from '@tally-trace/shared'
import type { ToPay } from '@tally-trace/shared'
import { formatCurrency } from '../../utils/currency'
import { Skeleton } from '../Loading'

interface Props {
  /** The last day it counts. */
  by: string
  today: string
  /** Null until everything it adds up has loaded: a smaller total would read as the whole of it. */
  toPay: ToPay | null
  /** Something it adds up could not be loaded. */
  failed: boolean
}

/**
 * "To pay by Mar 15" (STU-993): the money that will leave a cash account by then, overdue included, once each. Every
 * currency has its own line, and what has no amount this person may see is counted in words. The filter doesn't change it.
 */
export function DueToPay({ by, today, toPay, failed }: Props) {
  const [first, ...others] = toPay?.totals ?? []
  return (
    <div className="md:text-right" data-testid="to-pay">
      <p className="flex flex-wrap items-baseline gap-x-2 md:justify-end">
        <span className="text-sm text-muted">{`To pay by ${shortDay(by, today)}`}</span>
        {first ? (
          <span className="text-2xl font-semibold text-ink" data-testid="to-pay-total">{formatCurrency(first.amount, first.currency)}</span>
        ) : failed ? (
          <span className="text-2xl font-semibold text-muted" data-testid="to-pay-unknown">—</span>
        ) : (
          <span data-testid="to-pay-pending"><Skeleton className="h-8 w-32 rounded" /></span>
        )}
      </p>
      {others.map(({ currency, amount }) => (
        <p key={currency} className="text-sm font-semibold text-ink" data-testid="to-pay-other">{formatCurrency(amount, currency)}</p>
      ))}
      {toPay !== null && toPay.withoutAmount > 0 && (
        <p className="text-xs text-muted" data-testid="to-pay-without">{`and ${toPay.withoutAmount} without an amount`}</p>
      )}
    </div>
  )
}
