import { Link } from '@tanstack/react-router'
import type { DashboardSnapshot } from '@tally-trace/shared'
import { formatSigned } from '../../utils/amount'
import type { CurrencyCode } from '../../utils/currency'
import { Skeleton } from '../Loading'
import { formatDateWithOrdinal, parseCalendarDay } from './calendarDay'
import { SnapshotFailed } from './SnapshotFailed'
import type { SnapshotRead } from './SnapshotFailed'

interface Props {
  snapshot: DashboardSnapshot | undefined
  currency: CurrencyCode
  pending: boolean
  failed: boolean
  view: SnapshotRead
  tagged: boolean
}

/** What the rest of the month does to the cash there is now. */
export function FinancialSnapshot({ snapshot, currency, pending, failed, view, tagged }: Props) {
  const format = (amount: number) => formatSigned(amount, currency)
  // The backend's projection: month 0 runs from today to the 1st of next month, opening at available cash.
  // The scalars are the default currency only, so every figure is read from the selected currency's row.
  const nextPeriod = snapshot?.forecast_next_3_months[0]
  const nextPeriodRow = nextPeriod?.by_currency.find((r) => r.currency === currency)
  const closings = snapshot?.account_closings[0]?.by_currency.find((r) => r.currency === currency)
  const balanceRow = snapshot?.balances.by_currency.find((r) => r.currency === currency)
  // period_end is exclusive (the 1st of next month); step back a calendar day, immune to DST.
  const projectionEnd = (() => {
    if (!nextPeriod) return null
    const end = parseCalendarDay(nextPeriod.period_end)
    return new Date(end.getFullYear(), end.getMonth(), end.getDate() - 1)
  })()

  return (
    <div className="card" data-onboarding="financial-snapshot">
      <div className="p-4 sm:p-6 border-b border-line">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h2 className="text-lg font-semibold text-ink">Financial snapshot</h2>
            <p className="text-sm text-muted">The projection runs from today to month end.</p>
          </div>
        </div>
      </div>
      {failed ? <SnapshotFailed view={view} testId="financial-snapshot-failed" className="p-4 sm:p-6" /> : (
      <div className="p-4 sm:p-6">
        <div className="space-y-4">
          <h3 className="text-xs font-semibold text-muted">
            Projected{projectionEnd ? ` to ${formatDateWithOrdinal(projectionEnd)}` : ''}
          </h3>
          <div aria-busy={pending}>
            {pending && <span role="status" className="sr-only">Loading projection</span>}
            <dl className="space-y-3" data-testid="projection">
              {[
                { id: 'available-cash', label: 'Available cash', value: format(balanceRow?.available_cash ?? 0), color: 'text-ink' },
                ...(pending ? [
                  { id: 'projected-income', label: 'Projected recurring income (rest of month)', value: '', color: 'text-ok' },
                  { id: 'projected-net-flow', label: 'Projected net flow (today to month end)', value: '', color: 'text-ok' },
                  { id: 'projected-balance', label: 'Projected month-end cash', value: '', color: 'text-ink' },
                ] : nextPeriodRow ? [
                  { id: 'projected-income', label: 'Projected recurring income (rest of month)', value: format(nextPeriodRow.income), color: 'text-ok' },
                  { id: 'projected-net-flow', label: 'Projected net flow (today to month end)', value: format(nextPeriodRow.net), color: nextPeriodRow.net >= 0 ? 'text-ok' : 'text-danger' },
                  { id: 'projected-balance', label: 'Projected month-end cash', value: format(nextPeriodRow.closing_balance), color: nextPeriodRow.closing_balance >= 0 ? 'text-ink' : 'text-danger' },
                ] : []),
              ].map(({ id, label, value, color }) => (
                <div key={id} className="flex items-center justify-between">
                  <dt className="text-sm text-muted">{label}</dt>
                  {pending ? (
                    <dd data-testid={`${id}-pending`}><Skeleton className="h-5 w-24" /></dd>
                  ) : (
                    <dd className={`text-base font-semibold ${color}`} data-testid={id}>{value}</dd>
                  )}
                </div>
              ))}
            </dl>
          </div>
          <p className="text-xs text-muted">
            Available cash includes shared and Household accounts you can see; cards, loans and spending wallets are left out. Projected month-end cash is available cash plus the rest of this month's planned flows.
            {tagged ? ' With a tag filter, only tagged events move the projection; balances stay whole.' : ''}
          </p>
          {closings && (closings.by_account.length > 0 || closings.unassigned_closing !== 0) && (
            <div data-testid="account-closings">
              <h4 className="text-xs font-semibold text-muted mb-2">Closing balance by account</h4>
              <dl className="space-y-2">
                {closings.by_account.map((closing) => (
                  <div key={closing.account_id} className="flex items-center justify-between">
                    <dt className="text-sm text-muted">
                      <Link
                        to="/accounts/$accountId"
                        params={{ accountId: String(closing.account_id) }}
                        className="hover:text-ink underline-offset-2 hover:underline focus-ring"
                        data-testid={`closing-link-${closing.account_id}`}
                      >
                        {closing.account_name ?? `Account ${closing.account_id}`}
                      </Link>
                    </dt>
                    <dd className="text-sm font-medium text-ink" data-testid={`closing-${closing.account_id}`}>{format(closing.closing_balance)}</dd>
                  </div>
                ))}
                {closings.unassigned_closing !== 0 && (
                  <div className="flex items-center justify-between">
                    <dt className="text-sm text-muted">Unassigned</dt>
                    <dd className="text-sm font-medium text-ink" data-testid="closing-unassigned">{format(closings.unassigned_closing)}</dd>
                  </div>
                )}
              </dl>
            </div>
          )}
        </div>
      </div>
      )}
    </div>
  )
}
