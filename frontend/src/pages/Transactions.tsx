import { useCanGoBack, useNavigate, useRouter, getRouteApi } from '@tanstack/react-router'
import { useGetAccountsQuery, useGetCategoriesQuery, useGetBudgetEntriesQuery, useGetTransactionQuery } from '../store/api'
import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import type {
  Transaction,
} from '../store/api'
import { changesTransaction, isOwnerFull, isLimited, pageWindow, scheduledRange, pendingTargets } from '@tally-trace/shared'
import { apiErrorMessage } from '../utils/apiError'
import { useToast } from '../hooks/useToast'
import { useLatestRef } from '../hooks/useRequestGeneration'
import { useManilaDay } from '../hooks/useManilaDay'
import { useToday } from '../hooks/useToday'
import { useAuth } from '../contexts/AuthContext'
import { viewerDisplayName } from '../utils/createdBy'
import type { AppDispatch, RootState } from '../store'
import { outboxActions } from '../store/outbox'
import { CurrencyCode } from '../utils/currency'
import { SpendingBreakdownDialog } from '../components/SpendingBreakdownDialog'
import { useRecentPicks } from '../hooks/useRecentPicks'
import { useEntryForm, useEntryFormAsked } from '../hooks/useEntryForm'
import { topDialog } from '../components/openDialogs'
import { ActivityFilters } from '../components/transactions/ActivityFilters'
import { ActivityList } from '../components/transactions/ActivityList'
import { ActivityHeader, ActivityToolbar } from '../components/transactions/ActivityToolbar'
import { BillsLine } from '../components/transactions/BillsLine'
import { ScheduledView } from '../components/transactions/ScheduledView'
import { LoadFailed, Outline, RefreshNotice } from '../components/Kept'
import { useHeldPlace } from '../hooks/useHeldPlace'
import { useKept } from '../hooks/useKept'
import { useAfterSaves } from '../hooks/useAfterSaves'
import { viewKey } from '../store/visitCache'
import { pendingEntries } from '../components/transactions/pendingEntries'
import { useTransactionDialogs } from '../components/transactions/useTransactionDialogs'
import { TransactionActionsModal } from '../components/transactions/TransactionActionsModal'
import { useAccountLookups } from '../components/transactions/useAccountLookups'
import { useActivityFilters } from '../components/transactions/useActivityFilters'
import { PAGE_SIZES, useActivityList } from '../components/transactions/useActivityList'
import type { PageSize } from '../components/transactions/useActivityList'
import { transactionMeta } from '../components/transactions/transactionMeta'
import { TransactionFormModal } from '../components/transactions/TransactionFormModal'

const route = getRouteApi('/transactions')

/**
 * The accounts a row shows the caller (STU-813): a Limited row's visible references (a redacted one has no id), every
 * other row's account and its transfer's ends.
 */
const rowAccountIds = (transaction: Transaction): (number | null | undefined)[] =>
  isLimited(transaction)
    ? [transaction.account?.id, transaction.counterpart?.id]
    : [transaction.account_id, transaction.transfer_from_account_id, transaction.transfer_to_account_id]

export function TransactionsPage() {
  const { user, isAuthenticated, isLoading: authLoading } = useAuth()
  const navigate = useNavigate()
  const fallbackCurrency = (user?.default_currency as CurrencyCode) || 'PHP'

  useEffect(() => {
    if (!authLoading && !isAuthenticated) {
      navigate({ to: '/login', search: { message: undefined } })
    }
  }, [isAuthenticated, authLoading, navigate])

  const showToast = useToast()
  const dispatch = useDispatch<AppDispatch>()
  // The day every list membership is decided on: Manila's, the server's day. The main list
  // ends on it, the Due card keeps it and earlier and its Upcoming tab starts after it, so an
  // item is in one section whatever the viewer's time zone. A new Manila day refetches.
  const partitionDay = useManilaDay()
  const [showFilters, setShowFilters] = useState(false)
  const [isBreakdownOpen, setIsBreakdownOpen] = useState(false)
  // The page's reads refresh on every return, with this visit's last figures on screen meanwhile (STU-970).
  const revalidate = { skip: !isAuthenticated, refetchOnMountOrArgChange: true }
  // Read to pick accounts, not to show balances: a save does not refetch it (see `getAccounts`).
  const accountsArgs = { is_active: true, limit: 100, forSelector: true }
  const accountsView = useKept(viewKey('accounts', accountsArgs), useGetAccountsQuery(accountsArgs, revalidate))
  const accountsData = accountsView.data
  const filters = useActivityFilters({ accountsData, partitionDay })
  const { choices, choose, isScheduled, searchTerm, scheduledFrom, scheduledThrough, startDate, endDate } = filters
  const list = useActivityList({ filters, partitionDay, isAuthenticated })
  const { transactions, page, pageSize, bounds, goToPage, listsCurrent, loadTransactions } = list
  const categoriesArgs = { is_active: true }
  const categoriesView = useKept(viewKey('categories', categoriesArgs), useGetCategoriesQuery(categoriesArgs, revalidate))
  const categoriesData = categoriesView.data
  const budgetEntriesArgs = { is_active: true, limit: 200 }
  const budgetEntriesView = useKept(viewKey('budget-entries', budgetEntriesArgs), useGetBudgetEntriesQuery(budgetEntriesArgs, revalidate))
  const budgetEntriesData = budgetEntriesView.data
  const lookupViews = [accountsView, categoriesView, budgetEntriesView]
  // The rows wait for the names they are read with.
  const lookupsPending = lookupViews.some((view) => view.phase === 'pending')
  const failedLookups = lookupViews.filter((view) => view.phase === 'error')

  const accounts = useMemo(() => accountsData?.items ?? [], [accountsData])
  // The form pickers' recent choices on this device, written only after a save succeeds.
  const recentAccounts = useRecentPicks('account')
  const recentCategories = useRecentPicks('category')
  // The page's one account lookup: transfer destinations (the dialogs' loan lock) and the logos.
  const {
    resolvedDestinations,
    freshAccounts,
    resetLookups,
    loanPaymentStatus,
    lookUpDestination,
    lookUpLogoAccount,
  } = useAccountLookups(accounts, accountsData !== undefined)
  const categories = useMemo(() => categoriesData ?? [], [categoriesData])
  // Only the caller's own entries can be linked to a transaction: a shared or limited
  // entry belongs to someone else, whose category and allocation the caller can't use.
  const budgetEntries = useMemo(() => (budgetEntriesData?.items ?? []).filter(isOwnerFull), [budgetEntriesData])
  // The viewer's local day, for display only: a row's status, "Today" / "Tomorrow" and the form's defaults.
  const today = useToday()
  const accountsById = useMemo(() => new Map(accounts.map((account) => [account.id, account])), [accounts])
  const accountOf = useCallback(
    (id: number | null | undefined) => (id == null ? undefined : accountsById.get(id) ?? freshAccounts[id] ?? undefined),
    [accountsById, freshAccounts]
  )
  const outbox = useSelector((state: RootState) => state.outbox)
  const [scheduledRefreshing, setScheduledRefreshing] = useState(false)
  const [scheduledAnswered, setScheduledAnswered] = useState(() => searchTerm.trim())
  // The accounts the listed rows name, for the card network logos beside their names (STU-813): read from `accounts`,
  // and those it lacks looked up (`lookUpLogoAccount`).
  const listedAccountIds = useMemo(
    () => [...new Set(transactions.flatMap(rowAccountIds).filter((id): id is number => id != null))],
    [transactions]
  )
  // The Scheduled view: its range, and the switch between it and the month list (`?view=`).
  const scheduled = useMemo(
    () => scheduledRange(partitionDay, scheduledFrom, scheduledThrough),
    [partitionDay, scheduledFrom, scheduledThrough]
  )
  const showView = useCallback(
    (next: 'to_date' | 'scheduled') => {
      void navigate({
        to: '/transactions',
        search: { ...choices, view: next === 'scheduled' ? 'scheduled' : undefined },
      })
    },
    [navigate, choices]
  )

  // After a change the main list is fetched again under the filters and page now on screen.
  const refreshLists = useCallback(async (save?: number) => {
    // Every account is asked for again, once, as the rows next need it (STU-813).
    resetLookups()
    await loadTransactions(save)
  }, [loadTransactions, resetLookups])
  const refreshListsRef = useLatestRef(refreshLists)
  useAfterSaves((save) => void refreshLists(save))

  // The success toast's View: once the list is current, its row is scrolled to and marked.
  const [highlightedId, setHighlightedId] = useState<number | null>(null)
  useEffect(() => {
    const highlight = outbox.highlight
    if (!highlight || !changesTransaction(highlight.form) || !listsCurrent || isScheduled) return
    dispatch(outboxActions.highlightHandled(highlight.seq))
    const row = document.querySelector(`[data-transaction-id="${highlight.id}"]`)
    if (!row) return
    row.scrollIntoView({ block: 'center' })
    setHighlightedId(highlight.id)
  }, [outbox.highlight, listsCurrent, isScheduled, transactions, dispatch])
  useEffect(() => {
    if (highlightedId === null) return
    const timer = setTimeout(() => setHighlightedId(null), 2500)
    return () => clearTimeout(timer)
  }, [highlightedId])

  useEffect(() => {
    if (authLoading || !isAuthenticated) {
      return
    }
    void loadTransactions()
  }, [authLoading, isAuthenticated, loadTransactions])

  const getTransactionMeta = useCallback(
    (transaction: Transaction) => transactionMeta(transaction, { accounts, categories, budgetEntries, fallbackCurrency }),
    [accounts, categories, fallbackCurrency, budgetEntries]
  )

  const dialogs = useTransactionDialogs({
    partitionDay,
    today,
    recentAccounts,
    recentCategories,
    loanPaymentStatus,
    lookUpDestination,
    resolvedDestinations,
    getTransactionMeta,
    onChanged: () => void refreshListsRef.current(),
    // The form for a new entry opened in place of the row a dashboard link opened: the page stays.
    onReplaced: () => {
      returnToDashboard.current = false
      linkedSeenOpen.current = false
      handledEditId.current = null
    },
  })
  const addTransaction = useEntryForm()
  const entryFormAsked = useEntryFormAsked()
  const {
    isCreateModalOpen,
    isActionModalOpen,
    writableAccounts,
    openActionModal,
  } = dialogs

  // Every account a listed row names is looked up for its logo when `accounts` lacks it (`useAccountLookups`).
  useEffect(() => {
    for (const accountId of listedAccountIds) {
      lookUpLogoAccount(accountId)
    }
  }, [listedAccountIds, lookUpLogoAccount])

  // A link from the dashboard (`?edit=<id>&from=dashboard`) opens that transaction: its
  // form when the caller may edit it and it is classified, else its action modal, which
  // locks a pending or unavailable loan destination and shows only the permitted
  // actions. The search is then cleared, so a reload doesn't reopen it, and once the
  // modal it opened closes, the page goes back to the dashboard.
  const { edit: linkedId, from: linkedFrom } = route.useSearch()
  const router = useRouter()
  const canGoBack = useCanGoBack()
  const { currentData: linkedTransaction, error: linkedError } = useGetTransactionQuery(linkedId ?? 0, {
    skip: linkedId === undefined || !isAuthenticated,
  })
  const openTransactionRef = useLatestRef(dialogs.openTransaction)
  // The id already opened, so a re-run (StrictMode, a new `loanPaymentStatus`) doesn't reopen it.
  const handledEditId = useRef<number | null>(null)
  const returnToDashboard = useRef(false)
  // The linked modal has been seen open, so its closing is what sends the page back.
  const linkedSeenOpen = useRef(false)
  const goBackToDashboard = useCallback(() => {
    if (canGoBack) {
      router.history.back()
    } else {
      navigate({ to: '/' })
    }
  }, [canGoBack, navigate, router])

  useEffect(() => {
    if (linkedId === undefined) {
      handledEditId.current = null
      return
    }
    if (handledEditId.current === linkedId) {
      return
    }
    // The reader has opened something, or asked for the entry form, before the row arrived: they keep that, and the page.
    const busy = entryFormAsked || topDialog() !== undefined
    if (linkedError) {
      handledEditId.current = linkedId
      // No dialog is open to hold it, and the page moves on, so the toast carries it.
      showToast(
        'status' in linkedError && linkedError.status === 404
          ? 'This transaction is no longer available.'
          : apiErrorMessage(linkedError) || 'This transaction is no longer available.'
      )
      if (linkedFrom === 'dashboard' && !busy) {
        goBackToDashboard()
      } else {
        choose({ edit: undefined, from: undefined })
      }
      return
    }
    if (!accountsData || !linkedTransaction || linkedTransaction.id !== linkedId) {
      return
    }
    handledEditId.current = linkedId
    if (busy) {
      choose({ edit: undefined, from: undefined })
      return
    }
    returnToDashboard.current = linkedFrom === 'dashboard'
    linkedSeenOpen.current = false
    openTransactionRef.current(linkedTransaction)
    choose({ edit: undefined, from: undefined })
  }, [
    accountsData,
    choose,
    entryFormAsked,
    goBackToDashboard,
    linkedError,
    linkedFrom,
    linkedId,
    linkedTransaction,
    loanPaymentStatus,
    navigate,
    openTransactionRef,
    showToast,
  ])

  useEffect(() => {
    if (!returnToDashboard.current) {
      return
    }
    // `openEditFromModal` swaps the action modal for the form in one batch, so this
    // never reads false in between.
    if (isCreateModalOpen || isActionModalOpen) {
      linkedSeenOpen.current = true
      return
    }
    if (!linkedSeenOpen.current) {
      return
    }
    returnToDashboard.current = false
    linkedSeenOpen.current = false
    handledEditId.current = null
    goBackToDashboard()
  }, [goBackToDashboard, isActionModalOpen, isCreateModalOpen])

  // The list is the page's last part, and once the reader has scrolled no reply moves them.
  const listRef = useRef<HTMLDivElement>(null)
  // What the reader has chosen to list, but for the page: the parts with a pager say when it is turned.
  const asked = useMemo(() => JSON.stringify([{ ...filters.choices, edit: undefined, from: undefined }, pageSize]), [filters.choices, pageSize])
  const releasePlace = useHeldPlace(listRef, asked)

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-ink"></div>
      </div>
    )
  }

  if (!isAuthenticated) {
    return null // Will redirect
  }

  // Background saves (STU-605): rows with a save of their own pending, and display-only
  // "Saving…" rows for creates, kept until the list has refetched with the server row.
  // A row's pending edit may come from an account page too (STU-894).
  const rowTargets = pendingTargets(outbox, 'transaction')
  const pendingRows = pendingEntries(outbox, transactions, bounds, list.listDrainSeq)
  const listPending = lookupsPending || (!list.loaded && !list.failed)

  // The month list's outline is its own sign, so the line leaves it to that.
  const isUpdating = isScheduled
    ? scheduledRefreshing || searchTerm.trim() !== scheduledAnswered
    : !listPending && (list.isRefreshing || searchTerm.trim() !== list.listAnswered)

  return (
    <div className="page [overflow-anchor:none]">
      <ActivityHeader isScheduled={isScheduled} onView={showView} onBreakdown={() => setIsBreakdownOpen(true)} />

      <RefreshNotice of={lookupViews} />
      {failedLookups.length > 0 && (
        <LoadFailed message="Could not load accounts and categories." onRetry={() => failedLookups.forEach((view) => view.retry())} />
      )}

      <BillsLine today={partitionDay} skip={!isAuthenticated} />

      <ActivityToolbar
        filters={filters}
        isUpdating={isUpdating}
        isRefreshing={list.isRefreshing}
        filtersOpen={showFilters}
        onOpenFilters={() => setShowFilters(true)}
      />

      <div ref={listRef}>
        {isScheduled && lookupsPending ? (
          <Outline label="Loading scheduled transactions" />
        ) : isScheduled ? (
          <ScheduledView
            filters={list.filterParams}
            range={scheduled}
            pageSize={pageSize}
            pageSizes={PAGE_SIZES}
            onPageSize={(size) => list.setPageSize(size as PageSize)}
            onPage={releasePlace}
            today={partitionDay}
            localDay={today}
            onOpenTransaction={openActionModal}
            onChanged={() => void refreshListsRef.current()}
            onSearchAnswered={setScheduledAnswered}
            onRefreshing={setScheduledRefreshing}
            accountsById={accountsById}
            filtered={filters.hasActiveFilters}
          />
        ) : (
          <ActivityList
            list={list}
            onPage={(next) => {
              releasePlace()
              goToPage(next)
            }}
            pendingRows={pendingRows}
            pending={listPending}
            lastPage={page >= pageWindow(list.total, page, pageSize).pages}
            sources={{ accounts, categories, accountOf, getMeta: getTransactionMeta, viewerName: viewerDisplayName(user), today }}
            mainCurrency={fallbackCurrency}
            rowTargets={rowTargets}
            highlightedId={highlightedId}
            onOpen={openActionModal}
            onEditPending={(clientId) => dispatch(outboxActions.editRequested(clientId))}
            filters={filters}
            // Nothing to add a transaction to when every account is read-only for the caller.
            addTransaction={writableAccounts.length > 0 ? addTransaction : undefined}
            onRetry={() => void refreshLists()}
          />
        )}
      </div>

      {showFilters && (
        <ActivityFilters
          filters={filters}
          accounts={accounts}
          categories={categories}
          scheduled={scheduled}
          recentAccountIds={recentAccounts.recentIds}
          recentCategoryIds={recentCategories.recentIds}
          mainAccountId={user?.main_account_id ?? undefined}
          onClose={() => setShowFilters(false)}
        />
      )}

      {isBreakdownOpen && (
        <SpendingBreakdownDialog
          startDate={startDate}
          endDate={endDate}
          tag={filters.selectedTag}
          rangeLabel={filters.breakdownRangeLabel}
          defaultCurrency={fallbackCurrency}
          onSelectCategory={(target) => {
            // Replaces any category selection and the uncategorized flag. Page 1 is set
            // explicitly so picking again from page 2 still resets, when the key would not change.
            filters.setSelectedCategoryNames(target.names)
            filters.setFilterUncategorized(target.uncategorized)
            goToPage(1)
            setIsBreakdownOpen(false)
          }}
          onClose={() => setIsBreakdownOpen(false)}
        />
      )}

      {!lookupsPending && (
        <>
          <TransactionActionsModal dialogs={dialogs} />

          <TransactionFormModal dialogs={dialogs} />
        </>
      )}
    </div>
  )
}
