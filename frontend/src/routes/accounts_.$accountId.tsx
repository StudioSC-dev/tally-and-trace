import { createFileRoute, Link } from '@tanstack/react-router'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useSelector } from 'react-redux'
import { isOwnerFull, joinNames, listBounds, manilaToday, pageWindow, parsePage, parsePositiveId, pendingTargets } from '@tally-trace/shared'
import type { Account } from '@tally-trace/shared'
import { AccountRoleBadge } from '../components/AccountRoleBadge'
import { AccountTransactionList } from '../components/AccountTransactionList'
import { CardCreditPanel } from '../components/CardCreditPanel'
import { SkeletonRows } from '../components/Loading'
import { Outline, RefreshNotice } from '../components/Kept'
import { useKept } from '../hooks/useKept'
import { recall, viewKey } from '../store/visitCache'
import { Pager } from '../components/Pager'
import { TagChips } from '../components/TagChips'
import { AccountNetworkMark } from '../components/cardNetwork/CardNetworkMark'
import { AccountMark } from '../components/bankLogo/BankMark'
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
  useGetCardCreditQuery,
  useGetCategoriesQuery,
  useGetTransactionsQuery,
} from '../store/api'
import type { CurrencyCode, Transaction } from '../store/api'
import { lastChoices } from '../store/places'
import { apiErrorMessage, apiErrorStatus } from '../utils/apiError'
import { formatCurrency } from '../utils/currency'
import { balanceClass, formatBalance } from '../utils/amount'
import { Button } from '../components/Button'

export const Route = createFileRoute('/accounts_/$accountId')({
  component: AccountDetailPage,
  validateSearch: (search: Record<string, unknown>): { page?: number } => ({ page: parsePage(search.page) }),
})

const PAGE_SIZE = 25

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * One account: its header and balance, and the transactions that touch it (a transfer
 * shows on both of its accounts), newest first, a page at a time. A row opens over the page
 * what Transactions opens for it (STU-894): its edit form when the caller may edit it, else
 * its action modal. A credit card's owner or admin also has its credit panel (statement
 * minimums and Pay).
 */
function AccountDetailPage() {
  const { isAuthenticated, isLoading: authLoading, user } = useAuth()
  const navigate = Route.useNavigate()
  const { accountId: rawId } = Route.useParams()
  const { page: rawPage } = Route.useSearch()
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
  const prefix = `account:${id}:`
  const accountQuery = useGetAccountQuery(id ?? 0, revalidate)
  const { error: accountError, refetch: refetchAccount } = accountQuery
  const accountView = useKept(`${prefix}record`, accountQuery, { dropPrefix: prefix })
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
  const accountListPhase = accountListView.phase
  const categoriesPhase = categoriesView.phase
  // Rows wait for both name lookups, so a transfer never reads "Other account" and a
  // category never reads "Uncategorized" before the real name lands.
  const namesPending = accountListPhase === 'pending' || categoriesPhase === 'pending'
  const namesError = accountListPhase === 'error' || categoriesPhase === 'error'
  const transactionsArgs = { account_ids: id === null ? [] : [id], end_date: end, limit: PAGE_SIZE, offset }
  const transactionsQuery = useGetTransactionsQuery(transactionsArgs, revalidate)
  const { error: transactionsError, isFetching: transactionsFetching, refetch: refetchTransactions } = transactionsQuery
  const transactionsView = useKept(`${prefix}${viewKey('transactions', transactionsArgs)}`, transactionsQuery, { dropPrefix: prefix })
  const transactions = accountView.refused ? undefined : transactionsView.data

  const accountNames = useMemo(
    () => new Map((accountList?.items ?? []).map((item) => [item.id, item.name] as const)),
    [accountList],
  )

  // The transaction dialogs (STU-894) read what the Transactions page reads for them, from the same cache entries
  // the dialogs themselves ask for, so opening a row sends no extra request: the account picker's list, the active
  // categories and the caller's own recurring entries.
  const pickerAccountsQuery = useGetAccountsQuery({ is_active: true, limit: 100, forSelector: true }, { skip })
  const pickerAccounts = useMemo(() => pickerAccountsQuery.data?.items ?? [], [pickerAccountsQuery.data])
  const { data: activeCategoriesData } = useGetCategoriesQuery({ is_active: true }, { skip })
  const activeCategories = useMemo(() => activeCategoriesData ?? [], [activeCategoriesData])
  const { data: budgetEntriesData } = useGetBudgetEntriesQuery({ is_active: true, limit: 200 }, { skip })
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
      transactionMeta(transaction, { accounts: pickerAccounts, categories: activeCategories, budgetEntries, fallbackCurrency }),
    [pickerAccounts, activeCategories, budgetEntries, fallbackCurrency],
  )

  // Focus after a dialog closes: back on the row it was opened from, or on the list heading once that row has left
  // this page (deleted, moved, or the list moved back a page). `watchedRow` is the row focus went back to, watched
  // while a save of its own may still remove it.
  const openedRow = useRef<number | null>(null)
  const [watchedRow, setWatchedRow] = useState<number | null>(null)
  const rowButton = (rowId: number) =>
    document.querySelector<HTMLButtonElement>(
      `[data-testid="account-transaction"][data-transaction-id="${rowId}"] [data-testid="account-transaction-open"]`,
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
    // Saved under the Transactions page's own form, so a later save of the row from either page supersedes a failed
    // one; the draft names this account, so a refusal's Edit comes back here.
    openerAccountId: id ?? undefined,
    // The form shows only over a loaded account (the branches below show none while it loads or is refused).
    formShown: account !== undefined,
  })
  // Keyboard focus while a dialog is open: it moves into the dialog (again when the action modal gives way to the form),
  // Tab and Shift+Tab go round inside it, and the page behind is inert, so no other row can be reached or opened. The
  // inert comes off in a layout effect, before `onClose` (a passive effect) puts focus back on the row. The host is
  // state, set by a callback ref, so this runs again when it remounts: an account that is refused while a dialog is
  // open swaps the page for its message (the inert comes off).
  const [dialogHost, setDialogHost] = useState<HTMLDivElement | null>(null)
  const openDialog = dialogs.isCreateModalOpen ? 'form' : dialogs.isActionModalOpen ? 'actions' : null
  useLayoutEffect(() => {
    const host = dialogHost
    if (openDialog === null || !host?.parentElement) return
    const behind = Array.from(host.parentElement.children).filter((el) => el !== host && !el.hasAttribute('inert'))
    for (const el of behind) el.setAttribute('inert', '')
    if (!host.contains(document.activeElement)) host.querySelector<HTMLElement>(FOCUSABLE)?.focus()
    return () => {
      for (const el of behind) el.removeAttribute('inert')
    }
  }, [openDialog, dialogHost])
  const { trapSuspended } = dialogs.formOverlayHost
  const trapTab = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    // A control that handles Tab itself, or a phone sheet open over the form, owns it.
    if (event.key !== 'Tab' || event.defaultPrevented || trapSuspended()) return
    const host = dialogHost
    const items = Array.from(host?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []).filter((el) => el.getClientRects().length > 0)
    const first = items[0]
    const last = items[items.length - 1]
    if (!host || !first || !last) return
    const active = document.activeElement
    if (!host.contains(active)) {
      event.preventDefault()
      first.focus()
    } else if (event.shiftKey && active === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && active === last) {
      event.preventDefault()
      first.focus()
    }
  }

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
  const categoryNames = useMemo(
    () => new Map((categories ?? []).map((category) => [category.id, category.name] as const)),
    [categories],
  )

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
      <div className="max-w-5xl mx-auto px-3 py-6 sm:px-4 lg:px-6 space-y-4">
        <BackLink />
        <div className="card p-6" data-testid="account-not-found">
          <h1 tabIndex={-1} className="text-base font-semibold text-ink focus:outline-hidden">This account doesn&apos;t exist or isn&apos;t shared with you.</h1>
        </div>
      </div>
    )
  }

  if (!account && accountView.phase === 'error') {
    return (
      <div className="max-w-5xl mx-auto px-3 py-6 sm:px-4 lg:px-6 space-y-4">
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
      <div className="max-w-5xl mx-auto px-3 py-6 sm:px-4 lg:px-6 space-y-4">
        <BackLink />
        <div className="card p-6" data-testid="account-loading">
          <Outline label="Loading this account" />
        </div>
      </div>
    )
  }

  const currency = account.currency as CurrencyCode

  return (
    <div className="max-w-5xl mx-auto px-3 py-6 sm:px-4 lg:px-6 space-y-6" data-testid="account-detail">
      <div className="space-y-2">
        <BackLink />
        {/* The bank logo (or the cash mark) left of the name, a card's network logo at the line's right edge (STU-815). */}
        <div className="flex min-w-0 items-center gap-3" data-account-name-line>
          <AccountMark account={account} />
          <h1 tabIndex={-1} className="min-w-0 break-words text-2xl font-bold text-ink focus:outline-hidden" data-testid="account-detail-title">{account.name}</h1>
          <AccountNetworkMark account={account} className="ml-auto shrink-0" />
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-body">
          <span className="capitalize text-sm text-muted">{account.account_type.replace('_', ' ')}</span>
          <AccountRoleBadge account={account} />
          {account.is_active === false && (
            <span className="inline-flex items-center gap-1 rounded-full bg-sunken px-2 py-1 font-medium text-body">Inactive</span>
          )}
          {account.is_spending_wallet && (
            <span
              className="inline-flex items-center gap-1 rounded-full border border-line px-2 py-1 text-muted"
              title="Spending wallet: shown, but not counted in available cash or projections"
            >
              Not counted
            </span>
          )}
          <TagChips tags={account.tags} />
        </div>
      </div>

      <RefreshNotice of={[accountView, transactionsView, accountListView, categoriesView]} />

      <div className="card p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <p className="text-sm text-muted">Balance ({account.currency})</p>
          <p
            className={`text-2xl font-bold ${balanceClass(account.balance)}`}
            data-testid="account-detail-balance"
          >
            {formatBalance(account.balance, currency)}
          </p>
        </div>
        {account.account_type === 'credit' && account.credit_limit != null && (
          <p className="text-sm text-body">Limit {formatCurrency(account.credit_limit, currency)}</p>
        )}
        {account.account_type === 'credit' && account.permissions.can_edit_settings && <SharedLimitLine account={account} manilaDay={manilaDay} />}
        {account.my_role === 'tag_viewer' && (
          <p className="border border-line bg-sunken p-3 text-sm text-body" data-testid="tag-viewer-note">
            {account.owner_name ?? 'Its owner'} shares this account through their Household. You can see its balance and
            the Household-tagged records on it, read-only.
          </p>
        )}
      </div>

      {account.account_type === 'credit' && account.permissions.can_edit_settings && <CardCreditPanel account={account} />}

      <section className="space-y-3" data-testid="account-transactions">
        <div>
          <h2 ref={headingRef} tabIndex={-1} className="scroll-below-nav text-lg font-semibold text-ink focus:outline-hidden">Transactions</h2>
          <p className="text-sm text-muted">On or before today, newest first.</p>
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
            <div className={transactionsFetching ? 'opacity-60' : ''}>
              <AccountTransactionList
                items={transactions.items}
                accountId={account.id}
                accountCurrency={currency}
                accountNames={accountNames}
                categoryNames={categoryNames}
                today={today}
                onOpen={openRow}
                pendingTargets={rowTargets}
                openDisabled={transactionsFetching}
              />
            </div>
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

      {/* No box of its own (`contents`): the dialogs, and the page's keyboard trap for them. */}
      <div ref={setDialogHost} className="contents" onKeyDown={trapTab} data-testid="account-dialogs">
        <TransactionActionsModal dialogs={dialogs} />
        <TransactionFormModal dialogs={dialogs} />
      </div>
    </div>
  )
}

/** Returns to the Accounts page as it was last left, so an account opened from its row closes back into it. */
function BackLink() {
  return (
    <Link to="/accounts" search={() => lastChoices('/accounts')} state={{ fromTab: true, viaRow: true }} className="text-sm text-muted hover:text-ink focus-ring" data-testid="account-detail-back">
      &larr; Accounts
    </Link>
  )
}

/**
 * The shared-limit line under the balance: a linked card says whose limit it uses, and a card
 * whose limit others use names them. Reads the card's credit, which the panel below loads too.
 */
function SharedLimitLine({ account, manilaDay }: { account: Account; manilaDay: string }) {
  const query = useGetCardCreditQuery({ accountId: account.id, manilaDay }, { refetchOnMountOrArgChange: true })
  const { data: detail } = useKept(`account:${account.id}:credit:${manilaDay}`, query, {
    dropPrefix: `account:${account.id}:`,
    repeats: false,
  })
  const names = (detail?.credit?.shared_with ?? []).map((c) => c.name)
  if (names.length === 0) return null
  return (
    <p className="text-sm text-body" data-testid="account-detail-shared-limit">
      {account.shares_limit_with_account_id != null ? 'Shares limit with' : 'Limit shared with'} {joinNames(names)}
    </p>
  )
}
