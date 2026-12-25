import { Button } from '../Button'
import { Icon } from '../Icon'
import { Outline } from '../Kept'
import { ListSheet } from '../ListSheet'
import type { EntryFormButton } from '../../hooks/useEntryForm'
import type { Transaction } from '../../store/api'
import { ActivityPager } from './ActivityPager'
import { ActivityRow, PendingEntryRow } from './ActivityRow'
import type { RowSources } from './ActivityRow'
import { withPendingRows } from './pendingEntries'
import type { PendingListRow } from './pendingEntries'
import type { useActivityList } from './useActivityList'

interface Props {
  list: ReturnType<typeof useActivityList>
  pendingRows: PendingListRow[]
  /** Nothing to show yet: the rows, or the names they are read with, are still loading. */
  pending: boolean
  lastPage: boolean
  sources: RowSources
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

/** Activity's To date list, in each of its states. */
export function ActivityList({ list, pendingRows, pending, lastPage, sources, rowTargets, highlightedId, onOpen, onEditPending, hasActiveFilters, addTransaction, onRetry }: Props) {
  const { transactions, page, isRefreshing } = list
  const listItems = withPendingRows(transactions, pendingRows, page, lastPage)
  const renderPendingRow = (row: PendingListRow) => <PendingEntryRow key={row.key} row={row} onEdit={onEditPending} />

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
      <div className="space-y-6">
        <Outline label="Loading transactions" rows={6} testId="transactions-outline" />
        {/* A save in progress still shows while the rows load. */}
        {pendingRows.length > 0 && (
          <ListSheet>
            {withPendingRows([], pendingRows, page, lastPage).flatMap((item) => (item.kind === 'row' ? [] : [renderPendingRow(item.row)]))}
          </ListSheet>
        )}
        {pager}
      </div>
    )
  }
  if (listItems.length === 0) return list.failed ? loadErrorAlert : emptyState
  return (
    <div className={`space-y-6 transition-opacity ${isRefreshing ? 'opacity-60' : ''}`} aria-busy={isRefreshing}>
      {list.failed && !list.listsCurrent && loadErrorAlert}
      <ListSheet>
        {listItems.map((item) => (item.kind === 'row' ? (
          <ActivityRow
            key={item.row.id}
            transaction={item.row}
            sources={sources}
            pendingKind={rowTargets.get(item.row.id)}
            highlighted={highlightedId === item.row.id}
            onOpen={onOpen}
          />
        ) : renderPendingRow(item.row)))}
      </ListSheet>
      {pager}
    </div>
  )
}
