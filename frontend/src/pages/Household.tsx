import { Skeleton } from '../components/Loading'
import { LoadFailed, Outline, RefreshNotice } from '../components/Kept'
import { useKept } from '../hooks/useKept'
import { viewKey } from '../store/visitCache'
import { NoHousehold } from '../components/household/NoHousehold'
import { PageHeader } from '../components/PageHeader'
import { WhoseAccounts } from '../components/WhoseAccounts'
import { useNavigate } from '@tanstack/react-router'
import { useEffect } from 'react'
import { useAddress } from '../hooks/useAddress'
import { noteDefaultSharer } from '../store/places'
import { useAuth } from '../contexts/AuthContext'
import { useGetHouseholdViewsQuery } from '../store/api'
import type { HouseholdView } from '../store/api'
import { HouseholdDashboardTab } from '../components/household/HouseholdDashboard'
import { HouseholdMonthlyTab } from '../components/household/HouseholdMonthly'
import { HouseholdTransactionsTab } from '../components/household/HouseholdTransactions'
import { HouseholdUpcomingTab } from '../components/household/HouseholdUpcoming'
import { Select } from '../components/Select'
import { Tab, Tabs } from '../components/Tabs'
import { readHousehold } from '../addresses/household'
import type { Tab as HouseholdTab } from '../addresses/household'

type Tab = HouseholdTab

const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'transactions', label: 'Transactions' },
  { id: 'upcoming', label: 'Upcoming' },
  { id: 'monthly', label: 'Monthly' },
]

const householdName = (view: HouseholdView): string => (view.is_self ? 'Your household' : `${view.sharer_name}'s household`)

/**
 * A Household view: one person's Household-tagged accounts and records, read-only. Your own
 * is always there; each Household someone shared with you is another. No allocations or
 * budget categories, and nothing here can be edited.
 */
export function HouseholdPage() {
  const { isAuthenticated, isLoading: authLoading } = useAuth()
  const navigate = useNavigate()
  const [choices, choose] = useAddress('/accounts/household', readHousehold)
  const { sharer } = choices
  const tab: Tab = choices.tab ?? 'dashboard'

  useEffect(() => {
    if (!authLoading && !isAuthenticated) navigate({ to: '/login', search: { message: undefined } })
  }, [authLoading, isAuthenticated, navigate])

  const viewsQuery = useGetHouseholdViewsQuery(undefined, { skip: !isAuthenticated, refetchOnMountOrArgChange: true })
  const viewsView = useKept(viewKey('household/views'), viewsQuery)
  const { data: views } = viewsView
  const viewsPhase = viewsView.phase

  // Which Household a bare address shows, so naming it later is not another section (STU-971).
  const defaultSharer = (views?.find((view) => !view.is_self) ?? views?.[0])?.sharer_id
  useEffect(() => {
    if (defaultSharer !== undefined) noteDefaultSharer(defaultSharer)
  }, [defaultSharer])

  if (!isAuthenticated) return null

  // The view asked for in the link, else someone else's Household (what the page is mostly
  // for), else your own.
  const current =
    views?.find((view) => view.sharer_id === sharer) ?? views?.find((view) => !view.is_self) ?? views?.[0]

  return (
    <div className="page">
      <PageHeader title="Accounts" stackOnPhone>
        <WhoseAccounts value="household" />
      </PageHeader>
      {viewsPhase === 'pending' && (
        <div data-testid="household-title-pending">
          <Skeleton className="h-8 w-56" />
        </div>
      )}
      {current && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <div className="space-y-1">
            <h2 className="text-xl font-semibold text-ink" data-testid="household-title">
              {householdName(current)}
            </h2>
            <p className="text-sm text-muted">The accounts and records tagged Household, read-only.</p>
          </div>
          {views && views.length > 1 && (
            <div className="flex min-w-0 max-w-full items-center gap-2">
              <Select
                label="Household"
                labelClassName="label"
                id="household-sharer"
                className="select-field focus-ring"
                value={String(current.sharer_id)}
                onChange={(picked) => navigate({ to: '/accounts/household', search: { ...choices, sharer: Number(picked) } })}
                choices={views.map((view) => ({ value: String(view.sharer_id), label: householdName(view) }))}
                data-testid="household-switcher"
              />
            </div>
          )}
        </div>
      )}
      {views?.length === 0 && <NoHousehold />}

      {viewsPhase === 'pending' && <Outline label="Loading your Households" />}
      {viewsPhase === 'error' && (
        <LoadFailed
          message="Could not load your Households."
          onRetry={viewsView.retry}
          retrying={viewsView.retrying}
        />
      )}
      <RefreshNotice of={[viewsView]} />

      {current && (
        <>
          {/* Each tab is at least as wide as its word; where they do not all fit, the strip scrolls (STU-1031). The floor
              is marked important to stand over the 44px one a finger's target has. */}
          <Tabs value={tab} onChange={(id) => choose({ tab: id === 'dashboard' ? undefined : id })} className="flex space-x-1 overflow-x-auto p-1">
            {TABS.map(({ id, label }) => (
              <Tab
                key={id}
                value={id}
                className="min-w-max! flex-1 whitespace-nowrap px-0.5 py-1.5 text-sm sm:px-3"
                data-testid={`household-tab-${id}`}
              >
                {label}
              </Tab>
            ))}
          </Tabs>
          {/* Keyed by the sharer, so switching Households never shows the previous one's data. */}
          <div key={current.sharer_id}>
            {tab === 'dashboard' && <HouseholdDashboardTab sharerId={current.sharer_id} alone={views?.length === 1 && current.is_self} />}
            {tab === 'transactions' && <HouseholdTransactionsTab sharerId={current.sharer_id} />}
            {tab === 'upcoming' && <HouseholdUpcomingTab sharerId={current.sharer_id} />}
            {tab === 'monthly' && (
              <HouseholdMonthlyTab sharerId={current.sharer_id} from={choices.from} to={choices.to} onRange={choose} />
            )}
          </div>
        </>
      )}
    </div>
  )
}
