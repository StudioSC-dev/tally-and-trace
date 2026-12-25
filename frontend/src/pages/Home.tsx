import { useNavigate } from '@tanstack/react-router'
import { useAddress } from '../hooks/useAddress'
import { useGetAllocationsQuery, useGetDashboardSnapshotQuery, useGetTransactionSummaryQuery } from '../store/api'
import { useEffect, useMemo, useRef } from 'react'
import { useAuth } from '../contexts/AuthContext'
import { useCurrency } from '../hooks/useCurrency'
import type { CurrencyCode } from '../utils/currency'
import { CurrencyControl } from '../components/CurrencyControl'
import { PageHeader } from '../components/PageHeader'
import { useSelectedCurrency } from '../hooks/useSelectedCurrency'
import { useManilaDay } from '../hooks/useManilaDay'
import { FxNotice } from '../components/FxNotice'
import { CashflowTimelineCard } from '../components/CashflowTimelineCard'
import { QuickBalances } from '../components/QuickBalances'
import { TagFilter } from '../components/TagFilter'
import { CardChargesPanel } from '../components/payables/CardChargesPanel'
import { periodWindow } from '@tally-trace/shared'
import { RefreshNotice } from '../components/Kept'
import { useKept } from '../hooks/useKept'
import { viewKey } from '../store/visitCache'
import { SegmentedControl } from '../components/SegmentedControl'
import { BudgetEnvelopes } from '../components/home/BudgetEnvelopes'
import { FinancialSnapshot } from '../components/home/FinancialSnapshot'
import { LeadPanel } from '../components/home/LeadPanel'
import { PeriodTotals } from '../components/home/PeriodTotals'
import { SnapshotFailed } from '../components/home/SnapshotFailed'
import { UpcomingPayables } from '../components/home/UpcomingPayables'
import { useHomeComparison } from '../hooks/useHomeComparison'
import { useNewestBalances } from '../hooks/useNewestBalances'
import { readHome } from '../addresses/home'

type HomePeriod = 'week' | 'month' | 'year'

export function Dashboard() {
  const { isAuthenticated, isLoading: authLoading } = useAuth()
  const navigate = useNavigate()
  const { currencyCode: defaultCurrency } = useCurrency()

  useEffect(() => {
    if (!authLoading && !isAuthenticated) {
      navigate({ to: '/login', search: { message: undefined } })
    }
  }, [isAuthenticated, authLoading, navigate])

  const [choices, choose] = useAddress('/', readHome)
  const selectedPeriod: HomePeriod = choices.period ?? 'month'
  const selectedTag = choices.tag
  const setSelectedPeriod = (period: HomePeriod) => choose({ period: period === 'month' ? undefined : period })
  const setSelectedTag = (tag: number | undefined) => choose({ tag })
  const tagParam = useMemo(() => (selectedTag !== undefined ? { tag: selectedTag } : {}), [selectedTag])

  const manilaDay = useManilaDay()
  const dateRange = useMemo(() => periodWindow(selectedPeriod, manilaDay), [selectedPeriod, manilaDay])

  // Refreshed on every return; the last figures of the same tag and period show meanwhile (STU-970).
  const revalidate = { skip: !isAuthenticated, refetchOnMountOrArgChange: true }
  const snapshotQuery = useGetDashboardSnapshotQuery(tagParam, revalidate)
  const snapshotView = useKept(viewKey('dashboard/snapshot', tagParam), snapshotQuery)
  const summaryArgs = { ...dateRange, ...tagParam }
  const summaryView = useKept(viewKey('transactions/summary', summaryArgs), useGetTransactionSummaryQuery(summaryArgs, revalidate))
  const allocationsArgs = { limit: 1000, offset: 0 }
  const allocationsView = useKept(viewKey('allocations', allocationsArgs), useGetAllocationsQuery(allocationsArgs, revalidate))
  const snapshot = snapshotView.data
  const periodSummary = summaryView.data
  const allocationsData = allocationsView.data

  // A failed first read stays failed through its retry, until that answers.
  const snapshotPhase = snapshotView.data === undefined && (snapshotView.failed || snapshotView.refused) ? 'error' : snapshotView.phase
  const summaryPhase = summaryView.phase
  const allocationsPhase = allocationsView.phase
  // Every total is read in the snapshot's currency; until it lands the profile default may be the wrong one.
  const currencyReady = snapshotPhase === 'ready'
  // A snapshot that failed has no currency to give; the totals then read in the default one.
  const totalsPending = summaryPhase === 'pending' || snapshotPhase === 'pending'
  const payablesPending = snapshotPhase === 'pending'
  // The snapshot adds FxNotice above the envelopes and CardChargesPanel below them; hold both until it lands so nothing moves.
  const envelopesPending = allocationsPhase === 'pending' || snapshotPhase === 'pending'
  const snapshotFailed = snapshotPhase === 'error'
  // The balances are whole under every tag, so the newest ones stay while another tag's snapshot loads, and when the
  // read of a tag with a kept copy fails. A tag with nothing kept whose read failed shows the message instead.
  const newestBalances = useNewestBalances(snapshotQuery, snapshotView)
  const balances = snapshotFailed ? undefined : newestBalances
  const comparison = useHomeComparison(
    balances?.by_currency,
    { isFetching: snapshotView.retrying, args: tagParam, refetch: snapshotView.retry },
    !isAuthenticated,
  )
  // The currency control stays while another tag's snapshot loads.
  const currenciesRef = useRef<CurrencyCode[] | undefined>(undefined)
  if (snapshot) currenciesRef.current = snapshot.currencies
  const currencies = snapshot?.currencies ?? currenciesRef.current

  // The currency every total below is read in: the default one, or the first the user holds.
  const [currency, setCurrency] = useSelectedCurrency(currencies, defaultCurrency)
  const summaryRow = periodSummary?.by_currency.find((r) => r.currency === currency)
  const cardCharges = useMemo(() => snapshot?.card_charges ?? [], [snapshot])

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-paper">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-ink"></div>
      </div>
    )
  }

  if (!isAuthenticated) return null

  return (
    <div className="page">
      {/* The title, then its filters grouped on the right; on a phone the filters take the next row. */}
      <PageHeader title="Home" stackOnPhone>
        <TagFilter value={selectedTag} onChange={setSelectedTag} className="min-w-0 flex-1 sm:flex-none" compact />
        <CurrencyControl currencies={currencies} value={currency} onChange={setCurrency} segmentClassName="px-1.5 py-1.5 text-sm sm:px-4" compactOnPhone />
        <SegmentedControl
          strip
          className="flex shrink-0 p-1 sm:space-x-1"
          aria-label="Period for actual totals"
          options={(['week', 'month', 'year'] as const).map((period) => ({ value: period, label: period }))}
          value={selectedPeriod}
          onChange={setSelectedPeriod}
          segmentClassName="px-1.5 py-1.5 text-sm capitalize sm:px-4"
        />
      </PageHeader>

      <RefreshNotice of={[snapshotView, summaryView, allocationsView]} />

      {/* The leading figures: current liquidity and net worth, then the period's money in, out and net. */}
      <LeadPanel
        currency={currency}
        row={balances?.by_currency.find((r) => r.currency === currency)}
        pending={balances === undefined && snapshotPhase === 'pending'}
        failure={snapshotFailed ? <SnapshotFailed view={snapshotView} testId="leading-figure-failed" /> : null}
        noAccounts={balances?.by_account.length === 0}
        comparison={comparison}
        tagged={selectedTag !== undefined}
      >
        <PeriodTotals summaryRow={summaryRow} period={selectedPeriod} currency={currency} pending={totalsPending} failed={summaryPhase === 'error'} view={summaryView} />
      </LeadPanel>

      <QuickBalances />

      {/* Under the accounts, so a notice that arrives with the snapshot never moves the figure or the accounts. */}
      <FxNotice fx={snapshot?.fx} />

      {/* Cash-Flow Timeline (pre-due-date solvency) */}
      <CashflowTimelineCard tag={selectedTag} currency={currencyReady || snapshotFailed ? currency : null} />

      {/* Financial Snapshot */}
      <FinancialSnapshot snapshot={snapshot} currency={currency} pending={snapshotPhase === 'pending'} failed={snapshotFailed} view={snapshotView} tagged={selectedTag !== undefined} />

      {/* Two column grid */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <BudgetEnvelopes allocationsData={allocationsData} pending={envelopesPending} failed={allocationsPhase === 'error'} view={allocationsView} defaultCurrency={defaultCurrency} />
        <UpcomingPayables snapshot={snapshot} cardCharges={cardCharges} pending={payablesPending} failed={snapshotFailed} view={snapshotView} defaultCurrency={defaultCurrency} manilaDay={manilaDay} />
      </div>

      <CardChargesPanel cards={cardCharges} />
    </div>
  )
}
