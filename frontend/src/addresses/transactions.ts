import type { Transaction } from '../store/api'
import { dayParam, listParam, monthParam, oneOf, positiveId, textParam } from '../utils/search'

// The API takes at most this many category names per request.
export const MAX_CATEGORY_NAMES = 50

const TRANSACTION_TYPES: readonly Transaction['transaction_type'][] = ['credit', 'debit', 'transfer']

/** What the Transactions address carries: the list view, period and dates, search and filters (STU-971). */
export interface TransactionsSearch {
  edit?: number
  from?: 'dashboard'
  view?: 'scheduled'
  period?: 'year'
  /** The month the period is anchored on, YYYY-MM; absent for the current one. */
  month?: string
  /** `custom`: the To date view lists `start` to `end`, an absent end being open. */
  range?: 'custom'
  start?: string
  end?: string
  /** The Scheduled view's own range; absent for today's defaults. */
  first?: string
  through?: string
  q?: string
  accounts?: number[]
  categories?: string[]
  uncategorized?: true
  by?: 'me'
  types?: Transaction['transaction_type'][]
  tag?: number
}

// `?edit=<id>` opens that transaction; `from=dashboard` goes back there when it closes.
// `?view=scheduled` lists what is coming after today instead of the month, so a reload or a link keeps it.
export function readTransactions(raw: Record<string, unknown>): TransactionsSearch {
  const custom = raw.range === 'custom'
  return {
    edit: positiveId(raw.edit),
    from: oneOf(raw.from, ['dashboard'] as const),
    view: oneOf(raw.view, ['scheduled'] as const),
    period: oneOf(raw.period, ['year'] as const),
    month: monthParam(raw.month),
    range: custom ? 'custom' : undefined,
    start: custom ? dayParam(raw.start) : undefined,
    end: custom ? dayParam(raw.end) : undefined,
    first: dayParam(raw.first),
    through: dayParam(raw.through),
    q: textParam(raw.q),
    accounts: listParam(raw.accounts, positiveId),
    categories: listParam(raw.categories, textParam)?.slice(0, MAX_CATEGORY_NAMES),
    uncategorized: raw.uncategorized === true ? true : undefined,
    by: oneOf(raw.by, ['me'] as const),
    types: listParam(raw.types, (item) => oneOf(item, TRANSACTION_TYPES)),
    tag: positiveId(raw.tag),
  }
}
