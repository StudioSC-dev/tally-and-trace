import { Link } from '@tanstack/react-router'
import { useKept } from '../hooks/useKept'
import { viewKey } from '../store/visitCache'
import { LoadFailed, RefreshNotice } from './Kept'
import { useGetForecastTimelineQuery } from '../store/api'
import { formatSigned } from '../utils/amount'
import type { CurrencyCode } from '../utils/currency'
import { ShortfallBanner } from './ShortfallBanner'
import { RunningBalanceChart } from './RunningBalanceChart'
import { Skeleton } from './Loading'
import { Icon } from './Icon'

/** `currency` is null until the caller knows which currency to read the timeline in. */
export function CashflowTimelineCard({ tag, currency }: { tag?: number; currency: CurrencyCode | null }) {
  // Only called where `currency` is known; the pending branch renders no figure.
  const format = (amount: number) => formatSigned(amount, currency ?? 'PHP')
  const args = { days: 60, ...(tag !== undefined ? { tag } : {}) }
  const view = useKept(viewKey('forecast/timeline', args), useGetForecastTimelineQuery(args, { refetchOnMountOrArgChange: true }))
  const data = view.data

  const row = currency === null ? undefined : data?.by_currency.find((r) => r.currency === currency)
  // Funding shortfalls in every currency, like the solvency banner.
  const shortfalls = data?.by_currency.flatMap((r) => r.account_shortfalls.map((s) => ({ ...s, currency: r.currency }))) ?? []

  return (
    <div className="bg-surface rounded border border-line" data-onboarding="cashflow-timeline">
      <div className="p-4 sm:p-6 border-b border-line">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-ink">Cash-flow timeline</h2>
            <p className="text-sm text-muted">Your running balance over the next 60 days. It shows the low point before payday, not just month-end.</p>
          </div>
          <Link to="/forecast" className="tap-target flex shrink-0 items-center text-sm font-medium text-ink hover:underline">
            Details
          </Link>
        </div>
      </div>

      <div className="p-4 sm:p-6 space-y-4">
        <RefreshNotice of={[view]} />
        {currency === null || view.phase === 'pending' ? (
          <div className="space-y-4" aria-busy="true" data-testid="timeline-pending">
            <span role="status" className="sr-only">Loading the cash-flow timeline</span>
            <Skeleton className="h-36 w-full" />
            <div className="grid grid-cols-3 gap-2">
              {[0, 1, 2].map((index) => (
                <div key={index} className="py-2 flex justify-center">
                  <Skeleton tone="strong" className="h-8 w-16" />
                </div>
              ))}
            </div>
          </div>
        ) : !data ? (
          <LoadFailed message="Could not load the cash-flow timeline." onRetry={view.retry} retrying={view.retrying} testId="timeline-failed" />
        ) : !row ? (
          <>
            <ShortfallBanner rows={data.by_currency} selected={currency} compact />
            <p className="text-sm text-muted">No {currency} cash is projected in this window.</p>
          </>
        ) : (
          <>
            <ShortfallBanner rows={data.by_currency} selected={currency} compact />

            <RunningBalanceChart timeline={{ window_start: data.window_start, window_end: data.window_end, ...row }} format={format} height={150} compact />

            {shortfalls.length > 0 && (
              <div className="flex items-start gap-2 text-xs text-warn">
                <Icon name="warning" />
                <p>
                  {shortfalls.length} funding shortfall{shortfalls.length === 1 ? '' : 's'}: a bill can't be covered from its funding account.{' '}
                  <Link to="/forecast" className="underline">See details</Link>
                </p>
              </div>
            )}

            <dl className="grid grid-cols-3 gap-2 text-center">
              {[
                { label: 'Opening', value: row.opening_balance, color: 'text-ink' },
                { label: 'Trough', value: row.lowest_balance, color: row.lowest_balance < 0 ? 'text-danger' : 'text-ink' },
                { label: 'Close (60d)', value: row.closing_balance, color: row.closing_balance < 0 ? 'text-danger' : 'text-ok' },
              ].map(({ label, value, color }) => (
                <div key={label} className="py-2">
                  <dt className="text-xs text-muted">{label}</dt>
                  <dd className={`text-sm font-semibold ${color}`}>{format(value)}</dd>
                </div>
              ))}
            </dl>
          </>
        )}
      </div>
    </div>
  )
}
