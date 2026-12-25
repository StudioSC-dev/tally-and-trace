import type {
  BudgetEntryMaterializeInput,
  DashboardDue,
  DueChanged,
  DueChangedItem,
  DueLists,
  EntryOccurrence,
  FullTransaction,
  SharedFullTransaction,
  Transaction,
} from '../types/api'
import { isLimitedEvent } from '../types/api'
import { formatCurrency } from './currency'
import type { CurrencyCode } from './currency'
import { entryDay, parseEntryDate } from './entryDate'
import { effectiveDay } from './forcedDate'
import { generateOccurrences } from './recurrence'
import type { RecurringSchedule } from './recurrence'
import { wallDay } from './transactionList'

/**
 * Paying what is really owed (STU-993): a payment made from the due list says what the person was looking at when they
 * pressed, and the server refuses it with 409 `due_changed` when that is no longer so. `docs/idempotency.md`,
 * "Payments from the due list", has the server's side.
 */

type DueRows = DueLists &
  Partial<Pick<DashboardDue, 'linked_pending' | 'upcoming_occurrences' | 'subscription_occurrences'>> & { unposted?: { items: readonly Transaction[] } }
type FullRow = FullTransaction | SharedFullTransaction

/** To the cent, as the server compares amounts. */
const cents = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100

const calendarDay = (value: string): string => (/^\d{4}-\d{2}-\d{2}$/.test(value) ? value : wallDay(value))

// ─── What the due list showed ───────────────────────────────────────────────

/** What the due list showed for one recurring entry as its form opened. Kept as it was: reading it again at Save would check nothing. */
export interface EntryDue {
  /** The marker of one of its rows; null when none has one. */
  dueMarker: string | null
  /** The held (unposted) transactions listed that belong to it. */
  held: readonly FullRow[]
}

/** The rows of the list that stand for an occurrence of the entry, or its missed ones. */
function entryMarkers(due: DueRows, entryId: number): Array<string | undefined> {
  const ofEntry = (row: { source: string; source_id: number | null }) => row.source === 'budget_entry' && row.source_id === entryId
  return [
    ...due.missed.filter((m) => m.entry_id === entryId).map((m) => m.due_marker),
    ...due.payables.flatMap((p) => (!isLimitedEvent(p) && ofEntry(p) ? [p.due_marker] : [])),
    ...due.upcoming_this_month.flatMap((i) => (!isLimitedEvent(i) && ofEntry(i) ? [i.due_marker] : [])),
    ...due.autopay_due.filter(ofEntry).map((a) => a.due_marker),
    ...(due.upcoming_occurrences?.items ?? []).filter((o) => o.entry_id === entryId).map((o) => o.due_marker),
    ...(due.subscription_occurrences?.items ?? []).filter((o) => o.entry_id === entryId).map((o) => o.due_marker),
  ]
}

const heldRows = (due: DueRows): FullRow[] => {
  const byId = new Map<number, FullRow>()
  for (const t of [...(due.linked_pending ?? []), ...(due.unposted?.items ?? [])]) {
    if (t.view !== 'limited' && !t.is_posted && !byId.has(t.id)) byId.set(t.id, t)
  }
  return [...byId.values()]
}

/** What the list says of an entry: the marker of a row of it, and its held transactions. */
export function entryDue(due: DueRows, entryId: number): EntryDue {
  const missedIds = new Set(
    [...due.missed, ...due.card_charges.flatMap((c) => c.missed)].filter((m) => m.entry_id === entryId).flatMap((m) => m.pending_transaction_ids),
  )
  return {
    dueMarker: entryMarkers(due, entryId).find((marker) => marker !== undefined) ?? null,
    held: heldRows(due).filter((t) => missedIds.has(t.id) || (t.view === 'full' && t.budget_entry_id === entryId)),
  }
}

/** The marker of a card's statement row; null when the list has none. */
export function cardDueMarker(due: DueLists, cardId: number): string | null {
  return due.card_statements_due.find((s) => s.account_id === cardId)?.due_marker ?? null
}

/** The marker of a held payment's row, whichever part of the list has it; null when none does. */
export function heldDueMarker(due: DueRows, transactionId: number): string | null {
  const ofRow = (row: { source: string; source_id: number | null }) => row.source === 'transaction' && row.source_id === transactionId
  const markers = [
    ...[...(due.linked_pending ?? []), ...(due.unposted?.items ?? [])].flatMap((t: Transaction) => (t.view !== 'limited' && t.id === transactionId ? [t.due_marker] : [])),
    ...due.payables.flatMap((p) => (!isLimitedEvent(p) && ofRow(p) ? [p.due_marker] : [])),
    ...due.upcoming_this_month.flatMap((i) => (!isLimitedEvent(i) && ofRow(i) ? [i.due_marker] : [])),
    ...due.card_charges.flatMap((c) => c.charges.flatMap((charge) => (charge.view !== 'limited' && ofRow(charge) ? [charge.due_marker] : []))),
  ]
  return markers.find((marker) => marker !== undefined) ?? null
}

// ─── What a Mark paid confirms ──────────────────────────────────────────────

/** An occurrence as the form shows it: the day it is due and what it costs, in the entry's own currency. */
export interface ConfirmedOccurrence {
  dueDate: string
  amount: number
}

/** The fields of a full entry that its amount is read from. */
type PaidEntry = RecurringSchedule & { amount: number; currency: CurrencyCode; final_amount?: number | null }
type ListedOccurrence = Pick<EntryOccurrence, 'occurrence_date' | 'effective_date' | 'linked' | 'omitted_before'>

/** The day an occurrence is due: its forced date, else its scheduled one. */
const dueDay = (o: ListedOccurrence): string => effectiveDay(o.occurrence_date, o.effective_date)

const FAR = new Date(Date.UTC(9999, 0, 1))

/**
 * The day billed at `final_amount`: the last payment of an entry with a set number of them. The server's
 * `final_occurrence_day`: the count is of calendar days, so two that a short month merges (the 30th and the 31st on
 * Feb 28) are one payment. `generateOccurrences` counts both, so it is asked for the days alone, and they are counted here.
 */
function finalDay(entry: PaidEntry): string | null {
  const count = entry.max_occurrences
  if (entry.final_amount == null || entry.end_mode !== 'after_occurrences' || count == null || count <= 0) return null
  const next = parseEntryDate(entry.next_occurrence)
  // Every month has one day at least, but the first may be past its last.
  const listed = generateOccurrences({ ...entry, end_mode: 'on_date', max_occurrences: null }, next, FAR, count + 1)
  const days = [...new Set(listed.map(entryDay))].slice(0, count)
  return days[days.length - 1] ?? entryDay(next)
}

/** What the entry bills on the day, whatever is held for it. The server's `occurrence_amount`. */
export function entryAmountOn(entry: PaidEntry, occurrenceDate: string): number {
  return entry.final_amount != null && finalDay(entry) === calendarDay(occurrenceDate) ? entry.final_amount : entry.amount
}

/** What a held transaction costs and in which currency: a loan payment with its interest, a foreign purchase at its price. */
function heldFace(row: FullRow): { amount: number; currency: CurrencyCode } {
  if (row.transaction_type === 'transfer') {
    return { amount: row.loan_payment_kind ? cents(row.amount + (row.transfer_fee ?? 0)) : row.amount, currency: row.currency }
  }
  return { amount: row.projected_amount ?? row.amount, currency: row.projected_currency ?? row.currency }
}

/**
 * The one held transaction that stands for an occurrence, if the due list has it: the one on the occurrence's day, else
 * the only one there is while no other occurrence has one. Its own day may have been changed since it was planned, and
 * the list doesn't say which occurrence it is for, so when that is not certain there is none.
 */
function heldFor(occurrence: ListedOccurrence, occurrences: readonly ListedOccurrence[], held: readonly FullRow[]): FullRow | null {
  if (occurrence.linked !== 'pending') return null
  const days = new Set([calendarDay(occurrence.occurrence_date), dueDay(occurrence)])
  const onDay = held.filter((t) => days.has(calendarDay(t.transaction_date)))
  if (onDay.length === 1) return onDay[0] ?? null
  const alone = occurrences.filter((o) => o.linked === 'pending').length === 1 && occurrences.every((o) => !o.omitted_before)
  return onDay.length === 0 && alone && held.length === 1 ? (held[0] ?? null) : null
}

/**
 * What a Mark paid of an occurrence confirms, by the server's rule (`_amount` in `due_confirmation.py`): the held
 * transaction's amount when one stands for it in the entry's currency, else the entry's own, the last payment's for the
 * last. A held transaction the list lacks isn't asked for: the server then refuses, and its answer has the amount.
 */
export function confirmedOccurrence(args: {
  entry: PaidEntry
  occurrence: ListedOccurrence
  occurrences: readonly ListedOccurrence[]
  held: readonly FullRow[]
}): ConfirmedOccurrence {
  const { entry, occurrence, occurrences, held } = args
  const row = heldFor(occurrence, occurrences, held)
  const face = row === null ? null : heldFace(row)
  return {
    dueDate: dueDay(occurrence),
    amount: face !== null && face.currency === entry.currency ? face.amount : entryAmountOn(entry, occurrence.occurrence_date),
  }
}

/** "Mar 15", with the year when it isn't `today`'s. */
export function shortDay(value: string, today: string): string {
  const year = value.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' as const }
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', ...year, timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`))
}

/** The line the form shows for what it confirms: "Due Mar 15, ₱1,500.00". */
export function confirmLine(confirmed: ConfirmedOccurrence, currency: CurrencyCode, today: string): string {
  return `Due ${shortDay(confirmed.dueDate, today)}, ${formatCurrency(confirmed.amount, currency)}`
}

/** The fields a confirmed Mark paid adds to its request. */
export function confirmationFields(
  confirmed: ConfirmedOccurrence,
  dueMarker: string | null,
): Required<Pick<BudgetEntryMaterializeInput, 'confirmed_due_date' | 'confirmed_amount'>> & Pick<BudgetEntryMaterializeInput, 'due_marker'> {
  return {
    confirmed_due_date: confirmed.dueDate,
    confirmed_amount: confirmed.amount,
    ...(dueMarker !== null ? { due_marker: dueMarker } : {}),
  }
}

// ─── The refusal ────────────────────────────────────────────────────────────

const recordOf = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {})

const isItem = (value: unknown): value is DueChangedItem => {
  const item = recordOf(value)
  return typeof item.amount === 'number' && (item.due_date === null || typeof item.due_date === 'string')
}

/** The server's answer when what is owed changed since the payment was confirmed (409, `detail.code` "due_changed"); null for any other error. */
export function readDueChanged(raw: unknown): DueChanged | null {
  const error = recordOf(raw)
  const detail = recordOf(recordOf(error.data).detail)
  if (error.status !== 409 || detail.code !== 'due_changed') return null
  if (typeof detail.message !== 'string' || typeof detail.currency !== 'string' || typeof detail.total !== 'number') return null
  if (!Array.isArray(detail.items) || !detail.items.every(isItem)) return null
  return detail as unknown as DueChanged
}

/** The amounts a refusal gives for a date, each once, lowest first. More than one: the person says which they are paying. */
export function amountsOwedOn(changed: Pick<DueChanged, 'items'>, dueDate: string): number[] {
  const amounts = changed.items.filter((item) => item.due_date === dueDate).map((item) => cents(item.amount))
  return [...new Set(amounts)].sort((a, b) => a - b)
}

/**
 * Which occurrence an amount picked from the refusal belongs to, when several fall on one date: the chosen one unless its
 * own amount is known to be another and exactly one other on that date can have this one. An occurrence nothing is held
 * for costs what the entry bills, and a held one may cost anything.
 */
export function occurrenceForAmount<T extends ListedOccurrence>(args: { entry: PaidEntry; occurrences: readonly T[]; chosen: T; amount: number }): T {
  const { entry, occurrences, chosen, amount } = args
  const own = (o: T) => cents(entryAmountOn(entry, o.occurrence_date)) === cents(amount)
  const canBe = (o: T) => o.linked === 'pending' || (o.linked === null && own(o))
  const sameDay = occurrences.filter((o) => o.occurrence_date !== chosen.occurrence_date && dueDay(o) === dueDay(chosen))
  const exact = (o: T) => o.linked === null && own(o)
  if (exact(chosen)) return chosen
  const billed = sameDay.filter(exact)
  if (billed.length === 1) return billed[0] ?? chosen
  if (canBe(chosen)) return chosen
  const possible = sameDay.filter(canBe)
  return possible.length === 1 ? (possible[0] ?? chosen) : chosen
}
