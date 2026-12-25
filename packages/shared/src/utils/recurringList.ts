import type { BudgetEntry } from '../types/api'
import { entryDay, parseEntryDate } from './entryDate'
import { firstWalkedOccurrence } from './markPaid'

/** How the recurring list is ordered: the next due first, the largest amount first, or by name. */
export type RecurringSortKey = 'due' | 'amount' | 'name'
/** The status filter: every entry, only active ones, or only paused ones. */
export type RecurringStatusFilter = 'all' | 'active' | 'paused'

/** Entries on one page of a group of the recurring list. */
export const RECURRING_PAGE_SIZE = 10

/** The recurring list's sort and filters, which every group takes. */
export interface RecurringView {
  sort: RecurringSortKey
  status: RecurringStatusFilter
  /** Only entries touching this account; null for every account. */
  accountId: number | null
}

export const DEFAULT_RECURRING_VIEW: RecurringView = {
  sort: 'due',
  status: 'all',
  accountId: null,
}

/** Whether the list is filtered; its sort alone is not a filter. */
export function hasRecurringFilter(view: Pick<RecurringView, 'status' | 'accountId'>): boolean {
  return view.status !== 'all' || view.accountId !== null
}

/**
 * The account ids an entry exposes: its own account, a transfer's other end and its overflow
 * (secondary funding) account. A limited entry exposes the two account refs the API gives it,
 * and only those with an id.
 */
export function entryAccountIds(entry: BudgetEntry): number[] {
  const ids =
    entry.view === 'limited'
      ? [entry.account?.id, entry.counterpart?.id]
      : [entry.account_id, entry.transfer_to_account_id, entry.overflow_account_id]
  return [...new Set(ids.filter((id): id is number => typeof id === 'number'))]
}

export interface RecurringAccountOption {
  id: number
  name: string
}

/**
 * The accounts the entries expose, for the account filter, by name. A name comes from
 * `names` first (the caller's accounts), then from a limited entry's own ref, else "Account n".
 */
export function recurringAccountOptions(
  entries: readonly BudgetEntry[],
  names: ReadonlyMap<number, string> = new Map(),
): RecurringAccountOption[] {
  const refNames = new Map<number, string>()
  const ids = new Set<number>()
  for (const entry of entries) {
    for (const id of entryAccountIds(entry)) ids.add(id)
    if (entry.view === 'limited') {
      for (const ref of [entry.account, entry.counterpart]) {
        if (ref && typeof ref.id === 'number' && !refNames.has(ref.id)) refNames.set(ref.id, ref.name)
      }
    }
  }
  const found = new Map([...ids].map((id) => [id, names.get(id) ?? refNames.get(id) ?? `Account ${id}`]))
  return [...found].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id)
}

/**
 * The entries that pass the status and account filters, in their order. A limited entry
 * carries no status, so it shows only under "all"; an account filter matches either end of a transfer.
 */
export function filterRecurringEntries<T extends BudgetEntry>(
  entries: readonly T[],
  view: Pick<RecurringView, 'status' | 'accountId'>,
): T[] {
  return entries.filter((entry) => {
    if (view.status !== 'all') {
      if (entry.view === 'limited') return false
      if (view.status === 'active' ? !entry.is_active : entry.is_active) return false
    }
    return view.accountId === null || entryAccountIds(entry).includes(view.accountId)
  })
}

function entryName(entry: BudgetEntry): string {
  return (entry.view === 'limited' ? entry.display_name : entry.name) ?? ''
}

/**
 * When an entry is next due, as the list shows it: the first of its own days (one due twice a month can be stored off
 * them), and never once no date is left, so that it goes last.
 */
function dueTime(entry: BudgetEntry): number {
  const first = entry.view === 'limited' ? undefined : firstWalkedOccurrence(entry)
  if (first === null) return Number.POSITIVE_INFINITY
  // Wall time stored as UTC parts: read it so, never through the browser's zone (a DST gap would reorder it).
  const stored = parseEntryDate(entry.next_occurrence)
  const time = (first === undefined || first === entryDay(stored) ? stored : parseEntryDate(first)).getTime()
  return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time
}

/**
 * A new array in the chosen order: the next due and the names go up, the amounts down. Amounts are compared as they are,
 * whatever their currency. Ties fall back to the id, so the order is the same every time.
 */
export function sortRecurringEntries<T extends BudgetEntry>(entries: readonly T[], sort: RecurringSortKey): T[] {
  const compare = (a: T, b: T): number => {
    if (sort === 'amount') return b.amount - a.amount
    if (sort === 'name') return entryName(a).localeCompare(entryName(b), undefined, { sensitivity: 'base' })
    const x = dueTime(a)
    const y = dueTime(b)
    return x === y ? 0 : x < y ? -1 : 1
  }
  return [...entries].sort((a, b) => compare(a, b) || a.id - b.id)
}

/** Filter, then sort: what a group lists before it is cut into pages. */
export function viewRecurringEntries<T extends BudgetEntry>(entries: readonly T[], view: RecurringView): T[] {
  return sortRecurringEntries(filterRecurringEntries(entries, view), view.sort)
}

/** The page that exists nearest to `page`: at least 1, at most the last page of `total` entries. */
export function clampRecurringPage(page: number, total: number, pageSize: number = RECURRING_PAGE_SIZE): number {
  const last = Math.max(1, Math.ceil(total / pageSize))
  return Math.min(Math.max(1, Math.floor(page) || 1), last)
}

/** The entries on one page (1-based). */
export function recurringPageSlice<T>(entries: readonly T[], page: number, pageSize: number = RECURRING_PAGE_SIZE): T[] {
  const current = clampRecurringPage(page, entries.length, pageSize)
  return entries.slice((current - 1) * pageSize, current * pageSize)
}

/**
 * A finished installment plan: a capped installment with no payments left that has switched itself
 * off. A limited entry carries none of these fields, so it never counts.
 */
export function isFinishedInstallment(entry: BudgetEntry): boolean {
  return (
    entry.view !== 'limited' &&
    entry.kind === 'installment' &&
    entry.end_mode === 'after_occurrences' &&
    entry.max_occurrences === 0 &&
    entry.is_active === false
  )
}

/** Whether the entry sits in the archive: only a finished installment can; a limited entry never reports it. */
export function isArchivedEntry(entry: BudgetEntry): boolean {
  return entry.view !== 'limited' && entry.archived === true && isFinishedInstallment(entry)
}

/** The entries split into the live list and the archive, each in the input order. */
export function splitArchived<T extends BudgetEntry>(entries: readonly T[]): { live: T[]; archived: T[] } {
  const live: T[] = []
  const archived: T[] = []
  for (const entry of entries) (isArchivedEntry(entry) ? archived : live).push(entry)
  return { live, archived }
}

/** Whether the caller may archive the entry: a finished installment, not yet archived, that they can edit. */
export function canArchive(entry: BudgetEntry): boolean {
  return isFinishedInstallment(entry) && !isArchivedEntry(entry) && entry.permissions.can_edit
}

/** Whether the caller may bring an archived entry back: it is archived and they can edit it. */
export function canUnarchive(entry: BudgetEntry): boolean {
  return isArchivedEntry(entry) && entry.permissions.can_edit
}
