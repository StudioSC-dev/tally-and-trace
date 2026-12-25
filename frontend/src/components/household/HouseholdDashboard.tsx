import { LoadFailed, Outline, RefreshNotice } from '../Kept'
import { useHouseholdKept } from './useHouseholdKept'
import { useGetHouseholdDashboardQuery } from '../../store/api'
import { apiErrorMessage } from '../../utils/apiError'
import { AccountSummary } from '../account/AccountRow'
import { TagChips } from '../TagChips'
import { MonthKindBadge, MonthLines } from './MonthLines'
import { UpcomingList } from './HouseholdUpcoming'
import { formatMonth } from './format'
import { NoHousehold } from './NoHousehold'

/**
 * The Household's accounts with their balances, this month's lines per currency, and what is due next. `alone`: it is
 * the reader's own, and no one shares another with them.
 */
export function HouseholdDashboardTab({ sharerId, alone }: { sharerId: number; alone: boolean }) {
  const query = useGetHouseholdDashboardQuery(sharerId, { refetchOnMountOrArgChange: true })
  const view = useHouseholdKept(sharerId, 'household/dashboard', sharerId, query)
  const { data } = view

  if (!data) {
    return view.phase === 'pending' ? (
      <Outline label="Loading this Household" rows={5} />
    ) : (
      <LoadFailed
        message={apiErrorMessage(query.error) || 'Could not load this Household.'}
        onRetry={view.retry}
        retrying={view.retrying}
      />
    )
  }

  return (
    <div className="space-y-6" data-testid="household-dashboard">
      <RefreshNotice of={[view]} />
      <section className="card">
        <h2 className="px-4 pt-4 pb-3 text-lg font-semibold text-ink sm:px-5 sm:pt-5">Accounts</h2>
        {data.accounts.length === 0 ? (
          <div className="px-4 pb-4 sm:px-5 sm:pb-5">
            {alone ? <NoHousehold /> : <p className="text-sm text-muted" data-testid="household-no-accounts">No account is tagged Household yet.</p>}
          </div>
        ) : (
          <ul className="divide-y divide-line border-t border-line" data-testid="household-accounts">
            {data.accounts.map((account) => (
              <li key={account.id} data-testid="household-account">
                <AccountSummary
                  account={account}
                  labels={
                    account.tags.length > 0 && (
                      <div className="min-w-0 max-md:col-span-2 max-md:col-start-2 max-md:mt-1">
                        <TagChips tags={account.tags} />
                      </div>
                    )
                  }
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card p-4 sm:p-5 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-ink">{formatMonth(data.month.month)}</h2>
          <MonthKindBadge kind={data.month.kind} />
        </div>
        <MonthLines row={data.month} />
      </section>

      <section className="card p-4 sm:p-5 space-y-3">
        <h2 className="text-lg font-semibold text-ink">Next 30 days</h2>
        <UpcomingList items={data.upcoming} />
      </section>
    </div>
  )
}
