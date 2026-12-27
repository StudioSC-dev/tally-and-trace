import type { DueLists, Estimate, InstallmentAutoPostState, InstallmentBlockReason, Payable, PlanKind } from '../types/api'
import { isLimitedEvent } from '../types/api'
import type { DueMissedDate, DueMissedRow } from './dueSection'
import type { CurrencyCode } from './currency'
import { formatEntryDate } from './entryDate'
import { autoPostLabel } from './installmentReview'
import { recurringActionsFor } from './recurringActions'
import { wallDay } from './transactionList'

// What Plans' due list (dueSection.ts) and Home's (homeDue.ts) are both made with. Each page loads its own list's file.

/** Only the estimate labels a row carries, so they travel with its amount. */
export function estimateOf(row: Partial<Estimate>): Partial<Estimate> {
  return {
    ...(row.estimated !== undefined ? { estimated: row.estimated } : {}),
    ...(row.unconverted !== undefined ? { unconverted: row.unconverted } : {}),
    ...(row.original_amount !== undefined ? { original_amount: row.original_amount } : {}),
    ...(row.original_currency !== undefined ? { original_currency: row.original_currency } : {}),
    ...(row.rate !== undefined ? { rate: row.rate } : {}),
    ...(row.rate_as_of !== undefined ? { rate_as_of: row.rate_as_of } : {}),
    ...(row.rate_stale !== undefined ? { rate_stale: row.rate_stale } : {}),
  }
}

export const day = (value: string): string => (/^\d{4}-\d{2}-\d{2}$/.test(value) ? value : wallDay(value))

export interface MissedSource {
  view: 'full' | 'shared_full' | null
  entry_id: number
  name: string
  entry_type: string | null
  kind: string | null
  capped: boolean
  account_name: string | null
  count: number
  oldest: string
  /** `oldest` on its forced date; null when the API does not say (an older API). */
  oldest_effective: string | null
  unlinked_count: number
  oldest_unlinked: string | null
  /** What that date costs, for a bill with one date left to pay; null for any other row, or when the API does not say. */
  amount: number | null
  currency: CurrencyCode | null
  can_mark_paid: boolean
  auto_post: InstallmentAutoPostState | null
  block_reason: InstallmentBlockReason | null
  can_review: boolean
  plan_kind: PlanKind | null
}

export function entryMissed(snapshot: Pick<DueLists, 'missed'>): MissedSource[] {
  return snapshot.missed.map((m) => ({
    view: m.view,
    entry_id: m.entry_id,
    name: m.name,
    entry_type: m.is_transfer ? 'transfer' : m.entry_type,
    kind: m.kind,
    capped: m.capped,
    account_name: m.account_name,
    count: m.count,
    oldest: m.oldest,
    oldest_effective: m.oldest_effective ?? null,
    unlinked_count: m.unlinked_count,
    oldest_unlinked: m.oldest_unlinked,
    amount: m.amount ?? null,
    currency: m.currency ?? null,
    can_mark_paid: m.can_mark_paid,
    auto_post: m.auto_post,
    block_reason: m.block_reason,
    can_review: m.can_review,
    plan_kind: m.plan_kind ?? null,
  }))
}

/** The payables of a recurring entry's overdue dates. The server lists each one, but only for an entry with a last payment. */
export function overduePayables(due: Pick<DueLists, 'payables'>, entryId: number): Payable[] {
  return due.payables.filter((p): p is Payable => !isLimitedEvent(p) && p.source === 'budget_entry' && p.source_id === entryId && p.overdue === true)
}

/** The missed dates a row stands for, by their payables; null unless those are all there. */
export function missedDates(snapshot: Pick<DueLists, 'payables'>, m: MissedSource, oldest: string): DueMissedDate[] | null {
  const dates = overduePayables(snapshot, m.entry_id)
    .map((p): DueMissedDate => ({
      occurrenceDate: day(p.occurrence_date ?? p.due_date),
      effectiveDate: day(p.original_date ?? p.due_date),
      amount: p.amount,
      currency: p.currency ?? null,
      estimate: estimateOf(p),
    }))
    .sort((a, b) => a.occurrenceDate.localeCompare(b.occurrenceDate))
  return dates.length === m.unlinked_count && dates[0]?.occurrenceDate === oldest ? dates : null
}

/** The one missed date with the amount that the server sent for it, which the payables lack for a bill without a last payment. */
function sentDate({ unlinked_count, amount, currency }: MissedSource, occurrenceDate: string, effectiveDate: string): DueMissedDate[] | null {
  return unlinked_count !== 1 || amount === null || currency === null ? null : [{ occurrenceDate, effectiveDate, amount, currency, estimate: {} }]
}

/** The missed row of an entry, or null while each of its missed dates has a payment waiting. */
export function missedRow(snapshot: Pick<DueLists, 'payables' | 'auto_post_scheduled'>, m: MissedSource): DueMissedRow | null {
  if (m.unlinked_count <= 0 || m.oldest_unlinked === null) return null
  const oldest = day(m.oldest_unlinked)
  // `oldest_effective` belongs to the oldest missed day; a later unlinked one has no forced date to show.
  const known = m.oldest_effective !== null && day(m.oldest) === oldest
  const oldestEffective = known && m.oldest_effective !== null ? day(m.oldest_effective) : oldest
  return {
    kind: 'missed',
    view: m.view,
    key: `missed:${m.entry_id}`,
    entryId: m.entry_id,
    name: m.name,
    entry_type: m.entry_type,
    recurring_kind: m.kind,
    capped: m.capped,
    accountName: m.account_name,
    count: m.unlinked_count,
    dates: missedDates(snapshot, m, oldest) ?? sentDate(m, oldest, oldestEffective),
    oldest,
    oldestEffective,
    oldestEffectiveKnown: known,
    text: `${m.unlinked_count} missed since ${formatEntryDate(oldestEffective)}`,
    can_mark_paid: m.can_mark_paid,
    // The oldest unlinked occurrence has no pending link and no posted one.
    actions: recurringActionsFor({ kind: m.kind, entry_type: m.entry_type, can_mark_paid: m.can_mark_paid }),
    autoPost: m.auto_post,
    blockReason: m.block_reason,
    autoPostLabel: autoPostLabel(m.auto_post, snapshot.auto_post_scheduled, m.block_reason),
    review: m.can_review && (m.auto_post === 'unreviewed' || m.auto_post === 'held'),
  }
}
