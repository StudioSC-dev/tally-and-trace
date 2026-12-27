import { useEffect, useMemo, useRef, useState } from 'react'
import {
  dayEndWire,
  dayStartWire,
  scheduledPageText,
  scheduledThroughNote,
} from '@tally-trace/shared'
import type { ScheduledQuery, ScheduledRange, Transaction, UpcomingOccurrence } from '@tally-trace/shared'
import { useGetScheduledQuery } from '../../store/api'
import { Outline, RefreshNotice } from '../Kept'
import { useKept } from '../../hooks/useKept'
import { viewKey } from '../../store/visitCache'
import type { Account } from '../../store/api'
import type { DueAction } from '../due/dueItem'
import { ScheduledRows } from './ScheduledRows'
import { useOccurrenceDialogs } from './useOccurrenceDialogs'
import { Button } from '../Button'
import { PanelMessage } from '../PanelMessage'
import { Select } from '../Select'

const TOUCH = 'min-h-11'

interface Props {
  /** The page's search and filters, as the transaction list's own parameter names. */
  filters: ScheduledQuery
  range: ScheduledRange
  pageSize: number
  pageSizes: readonly number[]
  onPageSize: (size: number) => void
  /** The reader turned the page. */
  onPage: () => void
  /** The Manila day: a new day is page 1. */
  today: string
  /** The viewer's local day, for a transaction's Planned / Pending label only. */
  localDay: string
  onOpenTransaction: (transaction: Transaction) => void
  /** After an occurrence is recorded or changed: refresh the page's lists. */
  onChanged: () => void
  /** The search whose rows (or failure, or outline) are now on screen. */
  onSearchAnswered: (search: string) => void
  /** The rows on screen are being read again. */
  onRefreshing: (refreshing: boolean) => void
  /** The accounts by id, for a foreign row's own currency and the account's name. */
  accountsById: ReadonlyMap<number, Account>
  /** Whether a search or filter is on, for the empty line. */
  filtered: boolean
}

/**
 * The Transactions page's Scheduled view: everything after Manila's today, from
 * `GET /transactions/scheduled`. The server merges future transactions and unrecorded
 * recurring occurrences by day and pages by cursor, so rows render in the order given.
 * Next keeps a stack of the cursors it has used and Previous pops it; any change of
 * filter, range, page size or day goes back to page 1. Row actions are the Due card's
 * Upcoming rows': a transaction opens the page's action modal, an occurrence has its record
 * buttons, Review and Change date.
 */
export function ScheduledView({
  filters,
  range,
  pageSize,
  pageSizes,
  onPageSize,
  onPage,
  today,
  localDay,
  onOpenTransaction,
  onChanged,
  onSearchAnswered,
  onRefreshing,
  accountsById,
  filtered,
}: Props) {
  const { openRecord, openChangeDate, openReview, dialogs } = useOccurrenceDialogs(onChanged)
  // The cursors of the pages before this one, kept with the key they were taken under.
  const countedKey = useMemo(() => JSON.stringify([filters, range.start, range.end, today]), [filters, range.start, range.end, today])
  const resetKey = `${countedKey}|${pageSize}`
  const [stack, setStack] = useState<{ key: string; cursors: string[] }>({ key: resetKey, cursors: [] })
  // A new key is page 1 for good: the stack is cleared in this render, so returning to an old key
  // (a search typed and cleared) cannot bring its cursors back.
  if (stack.key !== resetKey) setStack({ key: resetKey, cursors: [] })
  const cursors = useMemo(() => (stack.key === resetKey ? stack.cursors : []), [stack, resetKey])
  const cursor = cursors[cursors.length - 1]
  const args = useMemo<ScheduledQuery>(
    () => ({
      ...filters,
      start_date: dayStartWire(range.start),
      end_date: dayEndWire(range.end),
      limit: pageSize,
      ...(cursor !== undefined ? { cursor } : {}),
    }),
    [filters, range.start, range.end, pageSize, cursor],
  )
  const result = useGetScheduledQuery(args, { refetchOnMountOrArgChange: true })
  // This view's rows, kept across refreshes and returns (STU-970). Another page or range shows the outline.
  const view = useKept(viewKey('scheduled', args), result)
  const data = view.data
  const busy = result.isFetching

  const search = filters.search ?? ''
  const unanswered = busy && view.phase !== 'pending'
  // A moment late, so a kept answer that is about to be read again does not count as the reply.
  useEffect(() => {
    if (unanswered) return
    const timer = setTimeout(() => onSearchAnswered(search))
    return () => clearTimeout(timer)
  }, [unanswered, search, onSearchAnswered])

  useEffect(() => {
    onRefreshing(unanswered)
    return () => onRefreshing(false)
  }, [unanswered, onRefreshing])

  // A page emptied by a post or a move (it was the last row of a later page): go back one page.
  const emptied = result.currentData !== undefined && result.currentData.items.length === 0 && cursors.length > 0
  useEffect(() => {
    if (emptied) setStack({ key: resetKey, cursors: cursors.slice(0, -1) })
  }, [emptied, resetKey, cursors])

  const next = data?.next_cursor ?? null
  const goNext = () => {
    if (next === null) return
    onPage()
    setStack({ key: resetKey, cursors: [...cursors, next] })
  }
  const goPrevious = () => {
    onPage()
    setStack({ key: resetKey, cursors: cursors.slice(0, -1) })
  }

  const act = ({ entry_id, name, occurrence_date }: UpcomingOccurrence, action: DueAction) => {
    if (action.does === 'review') openReview(entry_id, name)
    else if (action.does === 'record') openRecord(entry_id, name, occurrence_date, action.action)
  }

  const note = scheduledThroughNote(range)
  const pageText = data ? scheduledPageText(cursors.length, pageSize, data.items.length, data.total) : null
  // The pager stays while another page loads, or pages of another size: the count belongs to the range and filters. A refusal
  // takes it too.
  const knownTotal = useRef<{ key: string; total: number } | undefined>(undefined)
  if (data) knownTotal.current = { key: countedKey, total: data.total }
  else if (view.refused) knownTotal.current = undefined
  const total = data?.total ?? (knownTotal.current?.key === countedKey ? knownTotal.current.total : 0)

  return (
    <div className="space-y-4" data-testid="scheduled-view" aria-busy={busy}>
      {note !== null && (
        <p className="text-xs text-muted" data-testid="scheduled-through-note">{note}</p>
      )}
      <RefreshNotice of={[view]} />
      {view.phase === 'pending' && <Outline label="Loading scheduled transactions" />}
      {(view.phase === 'error' || view.refused) && (
        <div className="card p-4 space-y-3" role="alert" data-testid="scheduled-error">
          <p className="text-sm text-danger">Could not load the scheduled list.</p>
          <Button
            variant="secondary"
            className={TOUCH}
            onClick={view.retry}
            data-testid="scheduled-retry"
          >
            Retry
          </Button>
        </div>
      )}
      {data !== undefined && data.items.length === 0 && !busy && (
        <div className="card">
          <PanelMessage
            icon="transactions"
            title="Nothing scheduled"
            note={
              filtered
                ? 'Nothing scheduled matches the current filters in this range. Try adjusting them or reset to see more.'
                : 'No transactions or recurring payments are scheduled in this range.'
            }
            testId="scheduled-empty"
          />
        </div>
      )}
      {data !== undefined && data.items.length > 0 && (
        <ScheduledRows
          rows={data.items}
          autoPost={data.auto_post_scheduled}
          today={today}
          localDay={localDay}
          accountsById={accountsById}
          onOpenTransaction={onOpenTransaction}
          onAct={act}
          onChangeDate={({ entry_id, name, occurrence_date, effective_date }) => openChangeDate(entry_id, name, occurrence_date, effective_date ?? undefined)}
        />
      )}
      {total > 0 && (
        <nav
          className="flex flex-col gap-3 px-1 sm:flex-row sm:items-center sm:justify-between"
          aria-label="Scheduled pages"
          data-testid="scheduled-pager"
        >
          <p className="text-xs text-muted" data-testid="scheduled-range-text">{pageText}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              onClick={goPrevious}
              disabled={cursors.length === 0 || busy}
              className={TOUCH}
              data-testid="scheduled-previous"
            >
              Previous
            </Button>
            <Button
              variant="secondary"
              onClick={goNext}
              disabled={next === null || busy}
              className={TOUCH}
              data-testid="scheduled-next"
            >
              Next
            </Button>
            <div className="flex items-center gap-2 text-xs text-muted">
              <Select
                label="Per page"
                labelClassName=""
                value={String(pageSize)}
                onChange={(picked) => onPageSize(Number(picked))}
                choices={pageSizes.map((size) => ({ value: String(size), label: String(size) }))}
                className={`select-field focus-ring !h-auto !w-auto !gap-0 !py-0.5 ${TOUCH}`}
                data-testid="scheduled-page-size"
              />
            </div>
          </div>
        </nav>
      )}
      {dialogs}
    </div>
  )
}
