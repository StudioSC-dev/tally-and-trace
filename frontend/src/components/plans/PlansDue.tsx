import { useCallback, useMemo } from 'react'
import { isOwnerFull } from '@tally-trace/shared'
import { useGetAccountsQuery, useGetBudgetEntriesQuery, useGetCategoriesQuery } from '../../store/api'
import type { Transaction } from '../../store/api'
import type { DueTab } from '../../addresses/allocations'
import { useAuth } from '../../contexts/AuthContext'
import { useAfterSaves } from '../../hooks/useAfterSaves'
import { useKept } from '../../hooks/useKept'
import { useManilaDay } from '../../hooks/useManilaDay'
import { useRecentPicks } from '../../hooks/useRecentPicks'
import { useToday } from '../../hooks/useToday'
import { viewKey } from '../../store/visitCache'
import type { CurrencyCode } from '../../utils/currency'
import { LoadFailed, Outline } from '../Kept'
import type { DueEntryActions } from '../due/useDueActions'
import { DueAndOverdueSection } from '../transactions/DueAndOverdueSection'
import type { TransactionOffer } from '../transactions/DueAndOverdueSection'
import { TransactionActionsModal } from '../transactions/TransactionActionsModal'
import { TransactionFormModal } from '../transactions/TransactionFormModal'
import { transactionMeta } from '../transactions/transactionMeta'
import { useAccountLookups } from '../transactions/useAccountLookups'
import { lockedBy, useTransactionDialogs } from '../transactions/useTransactionDialogs'

// The same reads as Activity's, so moving between the two pages shares them.
const REVALIDATE = { refetchOnMountOrArgChange: true } as const
const ACCOUNTS = { is_active: true, limit: 100, forSelector: true } as const
const CATEGORIES = { is_active: true } as const
const ENTRIES = { is_active: true, limit: 200 } as const

interface Props {
  /** The filter in the address; undefined for none. */
  filter: DueTab | undefined
  onFilter: (filter: DueTab) => void
  /** An entry was recorded or changed from the list: the entries below are out of date. */
  onChanged: () => void
  /** What the tab does to an entry, for its rows' menus and details. */
  entryActions?: DueEntryActions
}

/**
 * The due list at the top of Plans' Recurring tab (STU-993): `DueAndOverdueSection` with the accounts, categories and
 * entries its rows are read with, and the transaction dialogs its rows open. Mounted once for each visit to the tab,
 * which is when due installments are posted.
 */
export function PlansDue({ filter, onFilter, onChanged, entryActions }: Props) {
  const { isAuthenticated, user } = useAuth()
  const fallbackCurrency = (user?.default_currency as CurrencyCode) || 'PHP'
  const partitionDay = useManilaDay()
  const today = useToday()
  const read = { skip: !isAuthenticated, ...REVALIDATE }
  const accountsView = useKept(viewKey('accounts', ACCOUNTS), useGetAccountsQuery(ACCOUNTS, read))
  const categoriesView = useKept(viewKey('categories', CATEGORIES), useGetCategoriesQuery(CATEGORIES, read))
  const entriesView = useKept(viewKey('budget-entries', ENTRIES), useGetBudgetEntriesQuery(ENTRIES, read))
  const lookupViews = [accountsView, categoriesView, entriesView]
  // The rows wait for the names they are read with.
  const pending = lookupViews.some((view) => view.phase === 'pending')
  const failed = lookupViews.filter((view) => view.phase === 'error')

  const accounts = useMemo(() => accountsView.data?.items ?? [], [accountsView.data])
  const categories = useMemo(() => categoriesView.data ?? [], [categoriesView.data])
  // Only the caller's own entries can be linked to a transaction.
  const budgetEntries = useMemo(() => (entriesView.data?.items ?? []).filter(isOwnerFull), [entriesView.data])
  const accountsById = useMemo(() => new Map(accounts.map((account) => [account.id, account])), [accounts])
  const categoryNames = useMemo(() => new Map(categories.map((category) => [category.id, category.name])), [categories])
  const categoryOf = useCallback((id: number) => categoryNames.get(id), [categoryNames])
  const {
    resolvedDestinations,
    freshAccounts,
    resetLookups,
    loanPaymentStatus,
    lookUpDestination,
    lookUpDueDestination,
    lookUpLogoAccount,
  } = useAccountLookups(accounts, accountsView.data !== undefined)
  const accountOf = useCallback((id: number) => accountsById.get(id) ?? freshAccounts[id] ?? undefined, [accountsById, freshAccounts])

  const changed = () => {
    resetLookups()
    onChanged()
  }
  // The entries reload themselves after a save, and the list's own reads by their tags.
  useAfterSaves(resetLookups)

  // What the action modal would offer an unposted row, as its buttons decide (STU-811): Delete transaction follows
  // its permission alone; Mark as posted and Edit transaction also wait for the row to be classified, so a transfer
  // whose destination is still being looked up is `checking`, and one whose destination can't be found has neither.
  const transactionOffer = useCallback(
    (transaction: Transaction): TransactionOffer => {
      const { can_post, can_edit, can_delete } = transaction.permissions
      if (can_delete) return 'actions'
      if (!can_edit && (transaction.is_posted || !can_post)) return 'read_only'
      const status = loanPaymentStatus(transaction)
      return status === 'pending' ? 'checking' : lockedBy(status) ? 'read_only' : 'actions'
    },
    [loanPaymentStatus],
  )
  const getTransactionMeta = useCallback(
    (transaction: Transaction) => transactionMeta(transaction, { accounts, categories, budgetEntries, fallbackCurrency }),
    [accounts, categories, budgetEntries, fallbackCurrency],
  )
  const recentAccounts = useRecentPicks('account')
  const recentCategories = useRecentPicks('category')
  const dialogs = useTransactionDialogs({
    partitionDay,
    today,
    recentAccounts,
    recentCategories,
    loanPaymentStatus,
    lookUpDestination,
    resolvedDestinations,
    getTransactionMeta,
    onChanged: changed,
    // A transaction edited here is a transaction like any other: Edit on its failed save opens Activity.
    formShown: false,
    // A held payment posted here is a payment from the due list: it carries its row's marker, and Edit reopens it here.
    heldPayments: true,
  })
  const { openActionModal, handleInitPostingForm } = dialogs

  return (
    <>
      {failed.length > 0 && (
        <LoadFailed message="Could not load accounts and categories." onRetry={() => failed.forEach((view) => view.retry())} />
      )}
      {pending ? (
        <div className="card p-4">
          <Outline label="Loading what is due" testId="due-outline" />
        </div>
      ) : (
        <>
          <DueAndOverdueSection
            today={partitionDay}
            filter={filter}
            onFilter={onFilter}
            lookups={lookupViews}
            onPost={(transaction) => {
              openActionModal(transaction)
              handleInitPostingForm(transaction)
            }}
            onChanged={changed}
            onOpenTransaction={openActionModal}
            transactionOffer={transactionOffer}
            onCheckTransaction={lookUpDueDestination}
            {...(entryActions ? { entryActions } : {})}
            entries={entriesView.data?.items}
            entriesFailed={entriesView.phase === 'error'}
            categoryOf={categoryOf}
            mainCurrency={fallbackCurrency}
            accountOf={accountOf}
            onLookUpAccount={lookUpLogoAccount}
          />
          <TransactionActionsModal dialogs={dialogs} />
          <TransactionFormModal dialogs={dialogs} />
        </>
      )}
    </>
  )
}
