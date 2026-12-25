import { useMemo } from 'react'
import type { Allocation } from '../../store/api'
import { formatSigned } from '../../utils/amount'
import type { CurrencyCode } from '../../utils/currency'
import { BudgetUsageBar } from '../BudgetUsageBar'
import { LoadFailed } from '../Kept'
import { Skeleton, SkeletonRows } from '../Loading'

interface Props {
  allocationsData: { items: Allocation[] } | undefined
  pending: boolean
  failed: boolean
  view: { retry: () => void; retrying: boolean }
  defaultCurrency: CurrencyCode
}

/** Each active budget's spending against its limit. */
export function BudgetEnvelopes({ allocationsData, pending, failed, view, defaultCurrency }: Props) {
  // Budget envelopes are always in the default currency.
  const formatDefault = (amount: number) => formatSigned(amount, defaultCurrency)

  const allocations = useMemo(() => allocationsData?.items ?? [], [allocationsData])
  const budgetAllocations = useMemo(
    () => allocations.filter((a) => a.allocation_type === 'budget' && a.is_active),
    [allocations]
  )

  const budgetEnvelopeSummaries = useMemo(() => {
    return budgetAllocations
      .map((allocation) => {
        const limit = allocation.target_amount ?? allocation.monthly_target ?? 0
        if (!limit || limit <= 0) return null
        const spent = allocation.current_amount ?? 0
        const remaining = Math.max(limit - spent, 0)
        const usagePercentage = Math.min(Math.max((spent / limit) * 100, 0), 100)
        return { allocation, limit, spent, remaining, usagePercentage }
      })
      .filter((value): value is { allocation: Allocation; limit: number; spent: number; remaining: number; usagePercentage: number } => value !== null)
  }, [budgetAllocations])

  return (
    <div className="card" data-onboarding="budget-envelopes">
      <div className="p-4 sm:p-6 border-b border-line">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold text-ink">Budget envelope status</h2>
            <p className="text-sm text-muted">Current month spending against your envelope limits.</p>
          </div>
          {pending ? (
            <Skeleton className="h-6 w-8" />
          ) : failed ? null : (
            <span className="badge badge-info">{budgetEnvelopeSummaries.length}</span>
          )}
        </div>
      </div>
      <div className="p-4 sm:p-6 space-y-5" aria-busy={pending}>
        {pending ? (
          <div data-testid="envelopes-pending">
            <span role="status" className="sr-only">Loading budget envelopes</span>
            <SkeletonRows rows={3} />
          </div>
        ) : failed ? (
          <LoadFailed message="Budgets could not be loaded." onRetry={view.retry} retrying={view.retrying} testId="envelopes-failed" />
        ) : budgetEnvelopeSummaries.length === 0 ? (
          <p className="text-sm text-muted">No active budget envelopes yet.</p>
        ) : (
          budgetEnvelopeSummaries.map(({ allocation, limit, spent, remaining }) => (
            <div key={allocation.id} className="space-y-3" data-testid="envelope-row">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="font-medium text-ink">{allocation.name}</p>
                  {allocation.description && (
                    <p className="text-xs text-muted">{allocation.description}</p>
                  )}
                </div>
                <div className="text-right shrink-0">
                  <p className="text-sm font-semibold text-ink">Remaining {formatDefault(remaining)}</p>
                  <p className="text-xs text-muted">Limit {formatDefault(limit)} · Spent {formatDefault(spent)}</p>
                </div>
              </div>
              <BudgetUsageBar spent={spent} limit={limit} />
            </div>
          ))
        )}
      </div>
    </div>
  )
}
