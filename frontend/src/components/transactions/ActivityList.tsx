import { Button } from '../Button'
import { Outline } from '../Kept'
import { PanelMessage } from '../PanelMessage'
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
import type { ActivityFilterState } from './useActivityFilters'
import type { useActivityList } from './useActivityList'

interface Props {
  list: ReturnType<typeof useActivityList>
  onPage: (page: number) => void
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
  filters: ActivityFilterState
  /** What opens the entry form, or undefined for someone with no account to add to. */
  addTransaction: EntryFormButton | undefined
  onRetry: () => void
}

const TOTALS_NOTE = 'Day totals add up the posted income and expenses listed. Transfers aren\'t counted.'

interface NoEntriesProps {
  /** The search the empty reply was for. */
  search: string
  filters: ActivityFilterState
  addTransaction: EntryFormButton | undefined
}

/** Why there are no rows, and the way on. Another month or year is no filter: it is only empty. */
function NoEntries({ search, filters: { hasPanelFilters, resetFilters, setSearchTerm, currentPeriodLabel }, addTransaction }: NoEntriesProps) {
  const reset = { label: 'Reset filters', onClick: resetFilters, variant: 'secondary', testId: 'empty-reset' } as const
  const clear = () => {
    setSearchTerm('')
    // The button goes with the message, so the box it emptied takes the focus.
    document.getElementById('transactions-search')?.focus()
  }
  return (
    <div className="card">
      {search !== '' ? (
        <PanelMessage
          icon="search"
          title={`No match for “${search}”`}
          note="Search looks at descriptions."
          action={{ label: 'Clear', onClick: clear, variant: 'secondary', testId: 'empty-clear' }}
          also={hasPanelFilters ? reset : undefined}
          testId="transactions-empty"
        />
      ) : hasPanelFilters ? (
        <PanelMessage icon="filter" title="No match" note="No entries fit these filters." action={reset} testId="transactions-empty" />
      ) : (
        <PanelMessage
          icon="receipt"
          title={`No entries in ${currentPeriodLabel}`}
          {...(addTransaction === undefined ? {} : { note: 'Add what you spent today.', action: { label: 'Add an entry', ...addTransaction, testId: 'empty-add' } })}
          testId="transactions-empty"
        />
      )}
    </div>
  )
}

/** Activity's To date list, in each of its states. */
export function ActivityList({ list, onPage, pendingRows, pending, lastPage, sources, mainCurrency, rowTargets, highlightedId, onOpen, onEditPending, filters, addTransaction, onRetry }: Props) {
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

  // The same one while the rows are read, so what was pressed in it keeps the focus.
  const pager = list.total > 0 && (
    <ActivityPager key="pager" total={list.total} page={page} pageSize={list.pageSize} onPage={onPage} onPageSize={list.setPageSize} />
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
  if (listItems.length === 0) return list.failed ? loadErrorAlert : <NoEntries search={list.search} filters={filters} addTransaction={addTransaction} />
  return (
    <div className="space-y-4" aria-busy={isRefreshing}>
      {list.failed && !list.listsCurrent && loadErrorAlert}
      {rows(listItems)}
      {!wide && <p className="px-3 text-sm text-muted">{TOTALS_NOTE}</p>}
      {pager}
    </div>
  )
}
