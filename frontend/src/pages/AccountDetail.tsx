import { Link, getRouteApi } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSelector } from 'react-redux'
import { isOwnerFull, listBounds, manilaToday, pageWindow, parsePositiveId, pendingTargets } from '@tally-trace/shared'
import { AccountHead } from '../components/account/AccountHead'
import { AccountOutline } from '../components/account/AccountOutline'
import { AccountTransactionList } from '../components/AccountTransactionList'
import { SkeletonRows } from '../components/Loading'
import { Outline, RefreshNotice } from '../components/Kept'
import { useKept } from '../hooks/useKept'
import { accountRecord, accountViews, recall, viewKey } from '../store/visitCache'
import { Pager } from '../components/Pager'
import { TransactionActionsModal } from '../components/transactions/TransactionActionsModal'
import { TransactionFormModal } from '../components/transactions/TransactionFormModal'
import { transactionMeta } from '../components/transactions/transactionMeta'
import { useAccountLookups } from '../components/transactions/useAccountLookups'
import { useTransactionDialogs } from '../components/transactions/useTransactionDialogs'
import { useAuth } from '../contexts/AuthContext'
import { useToday } from '../hooks/useToday'
import { useManilaDay } from '../hooks/useManilaDay'
import { useRecentPicks } from '../hooks/useRecentPicks'
import type { RootState } from '../store'
import {
  useGetAccountQuery,
  useGetAccountsQuery,
  useGetBudgetEntriesQuery,
  useGetCategoriesQuery,
  useGetTransactionsQuery,
} from '../store/api'
import type { CurrencyCode, Transaction } from '../store/api'
import { lastChoices } from '../store/places'
import { apiErrorMessage, apiErrorStatus } from '../utils/apiError'
import { viewerDisplayName } from '../utils/createdBy'
import { dayText } from '../utils/calendarDay'
import { Button } from '../components/Button'

const route = getRouteApi('/accounts_/$accountId')

const PAGE_SIZE = 25

/**
 * One account, where everything about it is done (STU-995): its title with its actions, its
 * balance, a card's statements or a loan's payments, and its activity: the transactions that
 * touch it (a transfer shows on both of its accounts), newest first, a page at a time. A row
 * opens over the page what Activity opens for it (STU-894): its edit form when the caller may
 * edit it, else its action modal.
 */
export function AccountDetailPage() {
  const { isAuthenticated, isLoading: authLoading, user } = useAuth()
  const navigate = route.useNavigate()
  const { accountId: rawId } = route.useParams()
  const { page: rawPage } = route.useSearch()
  // The viewer's local day is for display only; the list ends on Manila's, the server's day.
  const today = useToday()
  const manilaDay = useManilaDay()
  const headingRef = useRef<HTMLHeadingElement>(null)

  const id = parsePositiveId(rawId)
  const skip = !isAuthenticated || id === null
  const page = rawPage ?? 1
  const offset = (page - 1) * PAGE_SIZE
  const end = listBounds('', '', manilaDay).main?.end

  useEffect(() => {
    if (!authLoading && !isAuthenticated) navigate({ to: '/login', search: { message: undefined } })
  }, [authLoading, isAuthenticated, navigate])

  // `useKept` reads `currentData`, not `data`: `data` keeps the previous arguments' result while the next one loads,
  // which would show another account's header or rows (and clamp a page on that account's total). Every return reads
  // again, with the last figures of this account on screen meanwhile (STU-970).
  const revalidate = { skip, refetchOnMountOrArgChange: true }
  const prefix = accountViews(id)
  const accountQuery = useGetAccountQuery(id ?? 0, revalidate)
  const { error: accountError, refetch: refetchAccount } = accountQuery
  const accountView = useKept(accountRecord(id), accountQuery, { dropPrefix: prefix })
  const account = accountView.data
  const accountListArgs = { limit: 1000 }
  // The list the Accounts page reads carries the Manila day, so this one does too and shares that answer.
  const [openedOn] = useState(manilaToday)
  // The Accounts list may have just read this: ask again only on a return to it, not on the first showing.
  const accountListKey = viewKey('accounts', accountListArgs)
  const accountListView = useKept(accountListKey, useGetAccountsQuery({ ...accountListArgs, manilaDay: openedOn }, { ...revalidate, refetchOnMountOrArgChange: recall(accountListKey) !== undefined }))
  const accountList = accountListView.data
  const categoriesView = useKept(viewKey('categories', {}), useGetCategoriesQuery({}, revalidate))
  const categories = categoriesView.data
  const budgetEntriesArgs = { is_active: true, limit: 200 }
  const budgetEntriesView = useKept(viewKey('budget-entries', budgetEntriesArgs), useGetBudgetEntriesQuery(budgetEntriesArgs, { skip }))
  const budgetEntriesData = budgetEntriesView.data
  // Rows wait for what they are read with, so a transfer never reads "Other account", a category never reads
  // "Uncategorized" before the real name lands, and no line comes into a row later.
  const namesPending = [accountListView, categoriesView, budgetEntriesView].some((view) => view.phase === 'pending')
  const namesError = accountListView.phase === 'error' || categoriesView.phase === 'error'
  const transactionsArgs = { account_ids: id === null ? [] : [id], end_date: end, limit: PAGE_SIZE, offset }
  const transactionsQuery = useGetTransactionsQuery(transactionsArgs, revalidate)
  const { error: transactionsError, isFetching: transactionsFetching, refetch: refetchTransactions } = transactionsQuery
  const transactionsView = useKept(`${prefix}${viewKey('transactions', transactionsArgs)}`, transactionsQuery, { dropPrefix: prefix })
  const transactions = accountView.refused ? undefined : transactionsView.data

  // The transaction dialogs (STU-894) read what the Transactions page reads for them, from the same cache entries
  // the dialogs themselves ask for, so opening a row sends no extra request: the account picker's list, the active
  // categories and the caller's own recurring entries.
  const pickerAccountsQuery = useGetAccountsQuery({ is_active: true, limit: 100, forSelector: true }, { skip })
  const pickerAccounts = useMemo(() => pickerAccountsQuery.data?.items ?? [], [pickerAccountsQuery.data])
  useGetCategoriesQuery({ is_active: true }, { skip })
  const budgetEntries = useMemo(() => (budgetEntriesData?.items ?? []).filter(isOwnerFull), [budgetEntriesData])
  const fallbackCurrency = (user?.default_currency as CurrencyCode) || 'PHP'
  const recentAccounts = useRecentPicks('account')
  const recentCategories = useRecentPicks('category')
  const { resolvedDestinations, loanPaymentStatus, lookUpDestination } = useAccountLookups(
    pickerAccounts,
    pickerAccountsQuery.data !== undefined,
  )
  const getTransactionMeta = useCallback(
    (transaction: Transaction) =>
      transactionMeta(transaction, { accounts: pickerAccounts, categories: categories ?? [], budgetEntries, fallbackCurrency }),
    [pickerAccounts, categories, budgetEntries, fallbackCurrency],
  )
  const listedAccounts = accountList?.items
  const rowSources = useMemo(() => {
    const byId = new Map(listedAccounts?.map((item) => [item.id, item] as const))
    return {
      accounts: listedAccounts ?? [],
      categories: categories ?? [],
      accountOf: (one: number | null | undefined) => (one == null ? undefined : byId.get(one)),
      getMeta: getTransactionMeta,
      viewerName: viewerDisplayName(user),
      today,
    }
  }, [listedAccounts, categories, getTransactionMeta, user, today])

  // Focus after a dialog closes: back on the row it was opened from, or on the list heading once that row has left
  // this page (deleted, moved, or the list moved back a page). `watchedRow` is the row focus went back to, watched
  // while a save of its own may still remove it.
  const openedRow = useRef<number | null>(null)
  const [watchedRow, setWatchedRow] = useState<number | null>(null)
  const rowButton = (rowId: number) =>
    document.querySelector<HTMLButtonElement>(
      `[data-testid="account-transaction"][data-transaction-id="${rowId}"] [data-testid="row-open"]`,
    )
  const onDialogsClosed = () => {
    const rowId = openedRow.current
    openedRow.current = null
    if (rowId === null) return
    const button = rowButton(rowId)
    if (button) button.focus()
    else headingRef.current?.focus()
    setWatchedRow(button ? rowId : null)
  }

  const dialogs = useTransactionDialogs({
    partitionDay: manilaDay,
    today,
    recentAccounts,
    recentCategories,
    loanPaymentStatus,
    lookUpDestination,
    resolvedDestinations,
    getTransactionMeta,
    // Mark as not posted is saved outside the outbox: the list and the balance are read again.
    onChanged: () => {
      void refetchTransactions()
      void refetchAccount()
    },
    onClose: onDialogsClosed,
    onReplaced: () => {
      openedRow.current = null
    },
    // Saved under the Transactions page's own form, so a later save of the row from either page supersedes a failed
    // one; the draft names this account, so a refusal's Edit comes back here.
    openerAccountId: id ?? undefined,
    // The form shows only over a loaded account (the branches below show none while it loads or is refused).
    formShown: account !== undefined,
  })
  const openRow = (row: Transaction) => {
    openedRow.current = row.id
    setWatchedRow(null)
    dialogs.openTransaction(row)
  }

  // Saves go through the outbox; once it drains, the `Transaction` and `Balance` tags it invalidates refetch the list
  // and the balance above. Until then a row with a save of its own pending reads "Saving…" and cannot be opened.
  const outbox = useSelector((state: RootState) => state.outbox)
  const rowTargets = pendingTargets(outbox, 'transaction')
  const deletedRows = useMemo(
    () => new Set(outbox.completions.filter((c) => c.kind === 'delete' && c.targetId !== undefined).map((c) => c.targetId)),
    [outbox.completions],
  )
  const listedRows = transactions?.items
  useEffect(() => {
    if (watchedRow === null) return
    const button = rowButton(watchedRow)
    const active = document.activeElement
    // Focus moved on to something else: nothing to keep.
    if (active !== null && active !== document.body && active !== button) {
      setWatchedRow(null)
      return
    }
    const gone = deletedRows.has(watchedRow) || !(listedRows ?? []).some((row) => row.id === watchedRow)
    if (gone) {
      headingRef.current?.focus()
      setWatchedRow(null)
      return
    }
    // The row is listed, settled and still focused: done.
    if (!rowTargets.has(watchedRow) && !transactionsFetching && active === button) setWatchedRow(null)
  }, [watchedRow, listedRows, deletedRows, rowTargets, transactionsFetching])
  const total = transactions?.total
  useEffect(() => {
    if (total === undefined || total <= 0 || offset < total) return
    const last = pageWindow(total, page, PAGE_SIZE).pages
    navigate({ search: { page: last <= 1 ? undefined : last }, state: true, replace: true })
  }, [total, offset, page, navigate])

  const onPage = (next: number) => {
    navigate({ search: { page: next <= 1 ? undefined : next }, state: true })
    // At once: the list is taken away while the next page loads, and a glide it cuts short ends back at the old position.
    headingRef.current?.scrollIntoView?.({ block: 'start', behavior: 'instant' })
  }

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-ink"></div>
      </div>
    )
  }
  if (!isAuthenticated) return null

  const accountStatus = apiErrorStatus(accountError)
  if (id === null || accountStatus === 404 || accountStatus === 403) {
    return (
      <div className="page">
        <BackLink />
        <div className="card p-6" data-testid="account-not-found">
          <h1 tabIndex={-1} className="text-base font-semibold text-ink focus:outline-hidden">This account doesn&apos;t exist or isn&apos;t shared with you.</h1>
        </div>
      </div>
    )
  }

  if (!account && accountView.phase === 'error') {
    return (
      <div className="page">
        <BackLink />
        <div className="card p-6 space-y-3" role="alert" data-testid="account-error">
          <h1 tabIndex={-1} className="text-sm text-danger focus:outline-hidden">{apiErrorMessage(accountError) || 'Could not load this account.'}</h1>
          <Button variant="secondary" onClick={() => refetchAccount()}>
            Retry
          </Button>
        </div>
      </div>
    )
  }

  if (!account) {
    return (
      <div className="page">
        <BackLink />
        <AccountOutline />
      </div>
    )
  }

  const currency = account.currency as CurrencyCode

  return (
    <div className="page" data-testid="account-detail">
      {/* By account, so that a save or a dialog of one never shows on another. */}
      <AccountHead
        key={account.id}
        account={account}
        accounts={accountList?.items ?? []}
        back={<BackLink />}
        notice={<RefreshNotice of={[accountView, transactionsView, accountListView, categoriesView]} />}
      />

      <section className="space-y-3" data-testid="account-transactions">
        <div>
          <h2 ref={headingRef} tabIndex={-1} className="scroll-below-nav text-xl font-semibold text-ink focus:outline-hidden">Activity</h2>
          {/* At the end of a line that is there anyway, so that it moves nothing. */}
          <p className="text-sm text-muted">Up to {dayText(manilaDay, manilaDay)}, newest first<span role="status" data-testid="account-transactions-updating">{transactions !== undefined && transactionsFetching && ' · Updating...'}</span></p>
        </div>

        {!transactions && transactionsView.phase === 'error' ? (
          <div className="card p-4 space-y-3" role="alert" data-testid="account-transactions-error">
            <p className="text-sm text-danger">
              {apiErrorMessage(transactionsError) || 'Could not load the transactions.'}
            </p>
            <Button variant="secondary" onClick={() => refetchTransactions()}>
              Retry
            </Button>
          </div>
        ) : !transactions ? (
          <div className="card p-4" data-testid="account-transactions-loading">
            <Outline label="Loading transactions" />
          </div>
        ) : namesPending && transactions.total > 0 && offset < transactions.total ? (
          <div data-testid="account-transactions-names-pending" aria-busy="true">
            <SkeletonRows rows={3} />
            <span role="status" className="sr-only">Loading transactions</span>
          </div>
        ) : transactions.total === 0 ? (
          <div className="card p-4" data-testid="account-transactions-empty">
            <p className="text-sm text-body">No transactions on this account yet.</p>
          </div>
        ) : offset >= transactions.total ? (
          // Past the last page: the effect above moves to the last one.
          <div className="card p-4" data-testid="account-transactions-loading">
            <p className="text-sm text-body">Loading transactions…</p>
          </div>
        ) : (
          <>
            {namesError && (
              <p className="text-xs text-muted" data-testid="account-names-error">
                Account or category names could not be loaded, so some rows show a generic name.
              </p>
            )}
            <AccountTransactionList
              items={transactions.items}
              accountId={account.id}
              accountCurrency={currency}
              sources={rowSources}
              onOpen={openRow}
              pendingTargets={rowTargets}
              openDisabled={transactionsFetching}
            />
            <Pager
              total={transactions.total}
              page={page}
              pageSize={PAGE_SIZE}
              onPage={onPage}
              label="Account transactions pages"
              testId="account-transactions-pager"
              disabled={transactionsFetching}
            />
          </>
        )}
      </section>

      <TransactionActionsModal dialogs={dialogs} />
      <TransactionFormModal dialogs={dialogs} />
    </div>
  )
}

/** Returns to the Accounts page as it was last left, so an account opened from its row closes back into it. */
function BackLink() {
  return (
    <div className="top-line">
      <Link to="/accounts" search={() => lastChoices('/accounts')} state={{ fromTab: true, viaRow: true }} activeOptions={{ exact: true }} className="tap-target text-sm text-muted hover:text-ink focus-ring pointer-coarse:inline-flex pointer-coarse:items-center" data-testid="account-detail-back">
        &larr; Accounts
      </Link>
    </div>
  )
}
