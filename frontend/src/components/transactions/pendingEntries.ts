// The rows of a list for new entries whose own save is not in it yet (STU-605).
import { completionShown, transactionDate, wallDay } from '@tally-trace/shared'
import type { ListRange, Transaction } from '@tally-trace/shared'
import type { RootState } from '../../store'

/** A display-only "Saving…" row in the main list: built from what was typed, it feeds no total. */
export type PendingListRow = {
  key: string
  date: string
  description: string
  amount: string
  account: string
  /** `failed`: refused or not confirmed; a refusal's row reopens its form on click. */
  state: 'saving' | 'failed'
  editClientId: string | null
}

/** One row of the list: an entry, or a new one that is not in it yet. */
export type ListItem = { kind: 'row'; row: Transaction } | { kind: 'pending'; row: PendingListRow }

/** The day a row stands under, `YYYY-MM-DD`. */
export const itemDay = (item: ListItem): string => wallDay(item.kind === 'row' ? transactionDate(item.row) : item.row.date)

/**
 * Places the "Saving…" rows among a date-descending page of rows: before the first row dated
 * earlier. A row dated before the whole page goes at its end only on the last page, and one
 * dated after it only on page 1, so it shows on the page it will land on.
 */
export function withPendingRows(rows: Transaction[], pending: PendingListRow[], page: number, lastPage: boolean): ListItem[] {
  const items: ListItem[] = rows.map((row) => ({ kind: 'row', row }))
  const firstDay = rows.length > 0 ? transactionDate(rows[0]) : null
  for (const p of pending) {
    if (firstDay !== null && p.date > firstDay && page !== 1) continue
    const at = items.findIndex((item) => item.kind === 'row' && transactionDate(item.row) < p.date)
    if (at === -1) {
      if (lastPage || rows.length === 0) items.push({ kind: 'pending', row: p })
      continue
    }
    items.splice(at, 0, { kind: 'pending', row: p })
  }
  return items
}

/**
 * Display-only "Saving…" rows for creates (STU-605), kept until the list has refetched with the server row. `range` is
 * what the list covers, and `listDrainSeq` the outbox drain its rows were loaded under.
 */
export function pendingEntries(outbox: RootState['outbox'], transactions: Transaction[], range: ListRange | null, listDrainSeq: number): PendingListRow[] {
  const listedIds = new Set(transactions.map((transaction) => transaction.id))
  const inRange = (day: string) =>
    range !== null && (range.start === undefined || day >= range.start) && (range.end === undefined || day <= range.end)
  const pendingRows: PendingListRow[] = []
  for (const entry of outbox.entries) {
    if (entry.form !== 'transaction' || !entry.display || entry.targetId !== undefined) continue
    if (!inRange(entry.display.date)) continue
    const failed = entry.status === 'failed'
    pendingRows.push({
      key: `pending-${entry.clientId}`,
      ...entry.display,
      state: failed ? 'failed' : 'saving',
      editClientId: failed && entry.error && !entry.error.retryable ? entry.clientId : null,
    })
  }
  for (const completion of outbox.completions) {
    if (completion.form !== 'transaction' || !completion.display || completion.targetId !== undefined) continue
    if (completion.kind === 'delete' || !inRange(completion.display.date)) continue
    if (!completionShown(completion, listDrainSeq)) continue
    if (completion.serverId !== undefined && listedIds.has(completion.serverId)) continue
    pendingRows.push({ key: `pending-${completion.clientId}`, ...completion.display, state: 'saving', editClientId: null })
  }
  return pendingRows
}
