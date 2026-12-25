import { Button } from '../Button'
import { Icon } from '../Icon'
import { Outline } from '../Kept'
import { useTopBar } from '../../hooks/useTopBar'
import type { EntryFormButton } from '../../hooks/useEntryForm'
import type { Transaction } from '../../store/api'
import { cutDays } from '../../utils/dayTotals'
import type { CurrencyCode } from '../../utils/currency'
import { ActivityPager } from './ActivityPager'
import { EntryDays } from './EntryDays'
import { EntryTable } from './EntryTable'
import type { RowSources } from './entryFacts'
import { withPendingRows } from './pendingEntries'
import type { ListItem, PendingListRow } from './pendingEntries'
import type { useActivityList } from './useActivityList'

interface Props {
  list: ReturnType<typeof useActivityList>
  pendingRows: PendingListRow[]
  /** Nothing to show yet: the rows, or the names they are read with, are still loading. */
  pending: boolean
  lastPage: boolean
  sources: RowSources
  /** The currency that comes first in a day's total. */
  mainCurrency: CurrencyCode
  /** The rows with a save of their own under way, and which. */
  rowTargets: ReadonlyMap<number, string>
  highlightedId: number | null
  onOpen: (transaction: Transaction) => void
  onEditPending: (clientId: string) => void
  hasActiveFilters: boolean
  /** What opens the entry form, or undefined for someone with no account to add to. */
  addTransaction: EntryFormButton | undefined
  onRetry: () => void
}

const TOTALS_NOTE = 'Day totals add up the posted income and expenses listed. Transfers aren\'t counted.'

/** Activity's To date list, in each of its states. */
export function ActivityList({ list, pendingRows, pending, lastPage, sources, mainCurrency, rowTargets, highlightedId, onOpen, onEditPending, hasActiveFilters, addTransaction, onRetry }: Props) {
  const { transactions, page, isRefreshing } = list
  const listItems = withPendingRows(transactions, pendingRows, page, lastPage)
  const wide = useTopBar()
  const rows = (items: ListItem[]) => {
    const props = { items, sources, rowTargets, highlightedId, onOpen, onEditPending }
    return wide ? (
      <EntryTable {...props} />
    ) : (
      <EntryDays {...props} mainCurrency={mainCurrency} cut={cutDays(transactions, { offset: (page - 1) * list.pageSize, total: list.total })} />
    )
  }

  const emptyState = (
    <div className="card p-6 text-center space-y-4">
      <div className="w-16 h-16 mx-auto rounded bg-sunken flex items-center justify-center text-muted">
        <Icon name="receipt" />
      </div>
      <div>
        <p className="text-lg font-semibold text-ink">No transactions found</p>
        <p className="text-sm text-muted mt-1">
          {hasActiveFilters
            ? 'No transactions match the current filters. Try adjusting them or reset to see more.'
            : 'No activity recorded for this month yet. Add your first transaction to get started.'}
        </p>
      </div>
      {addTransaction && (
        <Button
          variant="primary"
          {...addTransaction}
          className="w-full sm:w-auto mx-auto"
        >
          Add transaction
        </Button>
      )}
    </div>
  )

  const pager = list.total > 0 && (
    <ActivityPager total={list.total} page={page} pageSize={list.pageSize} onPage={list.goToPage} onPageSize={list.setPageSize} />
  )

  const loadErrorAlert = (
    <div className="card p-4 space-y-3" role="alert" data-testid="transactions-load-error">
      <p className="text-sm text-danger">Could not load transactions.</p>
      <Button
        variant="secondary"
        onClick={() => onRetry()}
        data-testid="transactions-retry"
      >
        Retry
      </Button>
    </div>
  )

  if (pending) {
    return (
      <div className="space-y-4">
        <Outline label="Loading transactions" rows={10} testId="transactions-outline" />
        {/* A save in progress still shows while the rows load. */}
        {pendingRows.length > 0 && rows(withPendingRows([], pendingRows, page, lastPage))}
        {pager}
      </div>
    )
  }
  if (listItems.length === 0) return list.failed ? loadErrorAlert : emptyState
  return (
    <div className="space-y-4" aria-busy={isRefreshing}>
      {list.failed && !list.listsCurrent && loadErrorAlert}
      {rows(listItems)}
      {!wide && <p className="px-3 text-sm text-muted">{TOTALS_NOTE}</p>}
      {pager}
    </div>
  )
}
