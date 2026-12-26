import { amountClass, formatSigned } from '../../utils/amount'
import type { CurrencyCode } from '../../utils/currency'
import { LoadFailed } from '../Kept'
import { Skeleton } from '../Loading'

interface Props {
  summaryRow: { total_income: number; total_expenses: number; net_flow: number } | undefined
  period: 'week' | 'month' | 'year'
  currency: CurrencyCode
  pending: boolean
  failed: boolean
  view: { retry: () => void; retrying: boolean }
}

/** The period's money in, out and net, at the foot of the lead. */
export function PeriodTotals({ summaryRow, period, currency, pending, failed, view }: Props) {
  const format = (amount: number) => formatSigned(amount, currency)
  const periodIncome = summaryRow?.total_income ?? 0
  const periodExpenses = summaryRow?.total_expenses ?? 0
  const periodNet = summaryRow?.net_flow ?? 0
  const periodHeadingLabel = period === 'year' ? 'Year to date' : period === 'month' ? 'Month to date' : 'Week to date'

  return (
    <div className="md:flex md:items-center md:gap-9">
      <h2 className="label leading-5 md:mr-auto">{periodHeadingLabel}</h2>
      <div className="mt-2 md:mt-0 md:w-2/3" aria-busy={pending}>
        {pending && <span role="status" className="sr-only">Loading actual totals</span>}
        {failed ? (
          <LoadFailed message="Period totals could not be loaded." onRetry={view.retry} retrying={view.retrying} testId="totals-failed" />
        ) : (
          <dl className="md:grid md:grid-cols-3 md:gap-6" data-testid="actual-totals">
            {[
              { id: 'income', label: 'In', value: format(periodIncome), color: 'text-on-spine-ok' },
              { id: 'expenses', label: 'Out', value: format(periodExpenses), color: amountClass('out') },
              { id: 'net-flow', label: 'Net', value: format(periodNet), color: periodNet >= 0 ? 'text-on-spine-ok' : 'text-on-spine-danger' },
            ].map(({ id, label, value, color }) => (
              <div key={id} className="flex min-h-16 items-center justify-between gap-4 border-spine-mark/15 max-md:not-first:border-t sm:min-h-14 md:min-h-0 md:min-w-0 md:flex-col md:items-stretch md:gap-0.5" data-testid="period-row">
                <dt className="text-sm text-muted">{label}</dt>
                {pending ? (
                  <dd data-testid={`period-${id}-pending`}><Skeleton className="h-6 w-24 bg-spine-mark/20! md:h-6.5" /></dd>
                ) : (
                  <dd className="min-w-0 flex-1 text-right md:flex-none md:text-left">
                    <span className={`tnum block text-base font-semibold whitespace-nowrap md:text-lg ${color}`} data-testid={`period-${id}`} data-fit="amount">{value}</span>
                  </dd>
                )}
              </div>
            ))}
          </dl>
        )}
      </div>
    </div>
  )
}
