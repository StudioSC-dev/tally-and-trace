import type { Account, EntryOccurrence, EntryOccurrences, MaterializeOutcome, OccurrenceOutcome, RecurringKind } from '../types/api'
import { entryDay, formatEntryDate, parseEntryDate } from './entryDate'
import { daysInMonth, generateOccurrences } from './recurrence'
import type { RecurringSchedule } from './recurrence'
import { wallDay } from './transactionList'

/**
 * Mark paid: which day a payment defaults to, which statement cycle it lands in,
 * and how to read what the materialise endpoints report back. Days are
 * `YYYY-MM-DD` strings and all arithmetic goes through UTC components.
 */

const DAY = /^\d{4}-\d{2}-\d{2}$/

/** The most skipped dates the notice lists before it falls back to a count. */
const SKIPPED_LIST_LIMIT = 5

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function day(value: string): string {
  return DAY.test(value) ? value : wallDay(value)
}

/**
 * The day a Mark paid dialog opens on. A forced occurrence opens on its effective date,
 * even a future one: that is the date the owner chose. Otherwise a card installment opens on
 * its occurrence (the statement it falls in is what matters) and everything else on the
 * earlier of the occurrence and today, so an unforced future occurrence is never dated ahead.
 */
export function defaultMarkPaidDay(args: {
  kind: RecurringKind | null | undefined
  occurrenceDate: string
  /** The occurrence's forced date; absent or equal to the occurrence when it is not forced. */
  effectiveDate?: string | null | undefined
  today: string
}): string {
  const occurrence = day(args.occurrenceDate)
  if (args.effectiveDate != null && day(args.effectiveDate) !== occurrence) return day(args.effectiveDate)
  if (args.kind === 'installment') return occurrence
  const today = day(args.today)
  return occurrence < today ? occurrence : today
}

/** A chosen day as the wire value the materialise endpoint takes: `YYYY-MM-DDT00:00:00Z`. */
export function markPaidWireDate(value: string): string {
  if (!DAY.test(value)) throw new RangeError(`Not a calendar day: ${value}`)
  return `${value}T00:00:00Z`
}

/** The card terms a statement cycle is read from. */
export type StatementCycleSettings = Pick<Account, 'billing_cycle_start' | 'due_date' | 'days_until_due_date' | 'statement_closes'>

/** The statement close day of month: `billing_cycle_start`, else the due day less the days until due. */
function closeDayOfMonth(card: StatementCycleSettings): number | null {
  if (card.billing_cycle_start) return card.billing_cycle_start
  if (card.due_date) {
    const anchor = new Date(Date.UTC(2000, 0, Math.min(card.due_date, 31)))
    anchor.setUTCDate(anchor.getUTCDate() - (card.days_until_due_date ?? 21))
    return anchor.getUTCDate()
  }
  return null
}

/**
 * The card's statement close day of month (`billing_cycle_start`, else the legacy
 * due day less the days until due), or null when the card has no cycle settings.
 * A card installment is charged monthly on it.
 */
export function statementCloseDay(card: StatementCycleSettings): number | null {
  return closeDayOfMonth(card)
}

/** The close in a month: the card's recorded override, else the usual close day (a short month's last day at most). */
function closeIn(card: StatementCycleSettings, closeDay: number, y: number, m: number, useOverrides: boolean): string {
  const month = `${y}-${pad(m)}`
  if (useOverrides) {
    const override = card.statement_closes?.find((entry) => entry.month === month)
    if (override) return override.close
  }
  return `${month}-${pad(Math.min(closeDay, daysInMonth(y, m)))}`
}

function cycleClose(card: StatementCycleSettings, onDay: string, useOverrides: boolean): string | null {
  const closeDay = closeDayOfMonth(card)
  if (closeDay === null) return null
  const target = day(onDay)
  if (!DAY.test(target)) return null
  let year = Number(target.slice(0, 4))
  let month = Number(target.slice(5, 7))
  let result = closeIn(card, closeDay, year, month, useOverrides)
  if (target > result) {
    month += 1
    if (month > 12) {
      month = 1
      year += 1
    }
    result = closeIn(card, closeDay, year, month, useOverrides)
  }
  return result
}

/**
 * The actual close of the statement a day falls in: this month's close when the day is on or
 * before it, else next month's. A close day past a short month's end lands on its last day,
 * and a statement printed with another close (`statement_closes`) uses that. null when the
 * card has no cycle settings.
 */
export function statementCycleClose(card: StatementCycleSettings, onDay: string): string | null {
  return cycleClose(card, onDay, true)
}

/** As `statementCycleClose`, but on the card's usual close day: the value a card installment stores. */
export function statementUsualClose(card: StatementCycleSettings, onDay: string): string | null {
  return cycleClose(card, onDay, false)
}

/**
 * The actual close of the statement closing in a month (`YYYY-MM`), or null when the card has
 * no cycle settings or the month is unreadable.
 */
export function statementCloseInMonth(card: StatementCycleSettings, month: string): string | null {
  const closeDay = closeDayOfMonth(card)
  if (closeDay === null || !/^\d{4}-\d{2}$/.test(month)) return null
  return closeIn(card, closeDay, Number(month.slice(0, 4)), Number(month.slice(5, 7)), true)
}

/** Whether two days fall in one statement. A card with no cycle settings has nothing to warn about, so true. */
export function sameStatementCycle(card: StatementCycleSettings, a: string, b: string): boolean {
  const first = statementCycleClose(card, a)
  const second = statementCycleClose(card, b)
  if (first === null || second === null) return true
  return first === second
}

/**
 * The hint for a posted day that puts a card row on another statement than its transaction day,
 * or null when both land on one statement or the card has no cycle settings. The server places a
 * posted row on the later of the two days, so a posted day before the transaction day gives no hint.
 */
export function postedCycleHint(card: StatementCycleSettings, transactionDay: string, postedDay: string): string | null {
  const own = day(transactionDay)
  const posted = day(postedDay)
  if (!DAY.test(own) || !DAY.test(posted)) return null
  const placed = posted > own ? posted : own
  const ownClose = statementCycleClose(card, own)
  const placedClose = statementCycleClose(card, placed)
  if (ownClose === null || placedClose === null || ownClose === placedClose) return null
  return `This puts it on the statement closing ${formatEntryDate(placedClose)}, not the one closing ${formatEntryDate(ownClose)}.`
}

/**
 * The skipped-occurrences warning, or null when none were skipped. Up to five
 * dates are listed; above that, the count and the oldest date.
 */
export function skippedNotice(skippedCount: number, skipped: readonly string[]): string | null {
  if (skippedCount <= 0) return null
  const noun = skippedCount === 1 ? 'occurrence' : 'occurrences'
  if (skippedCount <= SKIPPED_LIST_LIMIT && skipped.length >= skippedCount) {
    const dates = skipped.slice(0, skippedCount).map(formatEntryDate).join(', ')
    return `Skipping ${skippedCount} earlier ${noun}: ${dates}`
  }
  const oldest = skipped[0]
  return oldest === undefined
    ? `Skipping ${skippedCount} earlier ${noun}`
    : `Skipping ${skippedCount} earlier ${noun}, the oldest on ${formatEntryDate(oldest)}`
}

/** Anything with a case-insensitive `get`, which is what `Headers` is. */
export interface HeaderReader {
  get(name: string): string | null
}

const OUTCOMES: readonly OccurrenceOutcome[] = ['created', 'posted_pending', 'already_posted']

/**
 * The `X-Occurrence-*` headers of a materialise response. Absent headers read as
 * no outcome, no recorded day, nothing skipped; `X-Occurrences-Skipped` is a
 * comma-separated list of days.
 */
export function readMaterializeHeaders(headers: HeaderReader): Omit<MaterializeOutcome, 'transaction'> {
  const outcome = headers.get('X-Occurrence-Outcome')
  const count = Number.parseInt(headers.get('X-Occurrences-Skipped-Count') ?? '', 10)
  const skipped = (headers.get('X-Occurrences-Skipped') ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value !== '')
  return {
    outcome: OUTCOMES.find((known) => known === outcome) ?? null,
    recorded: headers.get('X-Occurrence-Recorded'),
    skippedCount: Number.isFinite(count) && count > 0 ? count : 0,
    skipped,
  }
}

/**
 * Whether the dialog offers "Post all due": a non-capped subscription or cash
 * expense in its account's currency with more than one due occurrence unposted.
 * A capped entry is marked paid month by month, whatever its kind.
 */
export function canPostAllDue(args: {
  kind: RecurringKind | null | undefined
  capped: boolean
  sameCurrency: boolean
  due_unposted: number
}): boolean {
  return (
    !args.capped &&
    (args.kind === 'subscription' || args.kind === 'cash') &&
    args.sameCurrency &&
    args.due_unposted > 1
  )
}

/**
 * The oldest and latest due unposted day "Post all due" covers. The server reports them
 * over the whole walk, which the listed occurrences may not reach (the list is truncated);
 * an API that does not send them (undefined) falls back to the listed occurrences.
 * Null when there is none.
 */
export function postAllDueRange(
  listing: Pick<EntryOccurrences, 'oldest_due' | 'latest_due'>,
  listed: readonly EntryOccurrence[],
): { oldest: string; latest: string } | null {
  if (listing.oldest_due !== undefined || listing.latest_due !== undefined) {
    return listing.oldest_due && listing.latest_due ? { oldest: listing.oldest_due, latest: listing.latest_due } : null
  }
  const due = listed.filter((o) => o.due && o.linked !== 'posted')
  const first = due[0]
  const last = due[due.length - 1]
  return first && last ? { oldest: first.occurrence_date, latest: last.occurrence_date } : null
}

/**
 * Whether Mark paid sends `amount`. A foreign entry always does (the charge is asked for).
 * A bill's or income's amount is prefilled and editable, but when its occurrence is already linked to a
 * pending row the server would overwrite that row's recorded amount with the entry's nominal
 * one, so it is sent only when the user edited the field.
 */
export function markPaidSendsAmount(args: {
  needsCharged: boolean
  editableAmount: boolean
  linked: EntryOccurrence['linked'] | undefined
  edited: boolean
}): boolean {
  if (args.needsCharged) return true
  if (!args.editableAmount) return false
  return args.linked === 'pending' ? args.edited : true
}

/** Hint shown on a pending-linked bill's or income's blank amount field. */
export const PENDING_AMOUNT_HINT = "Leave blank to keep the pending transaction's amount"

/**
 * What the Mark paid amount field shows. A bill's or income's usual amount is prefilled, except when its
 * occurrence is linked to a pending row: that row's own amount is posted unless the user types
 * one, so the field starts empty rather than showing a figure that is not what gets posted.
 * `input` is what the user typed (null until they touch the field).
 */
export function markPaidAmountShown(args: {
  editableAmount: boolean
  linked: EntryOccurrence['linked'] | undefined
  input: string | null
  usual: number | undefined
}): string {
  if (args.input !== null) return args.input
  if (!args.editableAmount || args.usual === undefined || args.linked === 'pending') return ''
  return String(args.usual)
}

/** Whether the field counts as edited: for a pending bill, an edited-then-cleared field is not. */
export function markPaidAmountEdited(args: { linked: EntryOccurrence['linked'] | undefined; input: string | null }): boolean {
  if (args.input === null) return false
  return args.linked === 'pending' ? args.input.trim() !== '' : true
}

/** A run of walked occurrences the listing left out, shown before the listed occurrence on `before`. */
export interface OmittedRun {
  before: string
  count: number
}

/**
 * Whether a listed occurrence is unrecorded, read from `linked` alone: a day linked to one posted
 * row ('posted') or to more than one row ('ambiguous') counts as recorded; one pending row or none
 * does not.
 */
const isUnrecorded = (occurrence: EntryOccurrence): boolean => occurrence.linked !== 'posted' && occurrence.linked !== 'ambiguous'

/**
 * Where the listing left walked occurrences out. The server's `omitted_before` marks every
 * run, recorded or not, with its size. An API that does not send it (undefined on every
 * occurrence) falls back to a jump in `skipped_before` larger than the occurrence before it
 * accounts for, which cannot see a fully recorded run; when exactly one run is found
 * there, `omitted` is its exact size.
 */
export function omittedRuns(occurrences: readonly EntryOccurrence[], omitted: number): OmittedRun[] {
  if (occurrences.some((o) => o.omitted_before !== undefined)) {
    return occurrences.flatMap((o) => ((o.omitted_before ?? 0) > 0 ? [{ before: o.occurrence_date, count: o.omitted_before ?? 0 }] : []))
  }
  const runs: OmittedRun[] = []
  occurrences.forEach((occurrence, index) => {
    const previous = occurrences[index - 1]
    if (!previous) return
    const expected = previous.skipped_before + (isUnrecorded(previous) ? 1 : 0)
    const jump = occurrence.skipped_before - expected
    if (jump > 0) runs.push({ before: occurrence.occurrence_date, count: jump })
  })
  const only = runs.length === 1 ? runs[0] : undefined
  if (only && omitted > 0) only.count = omitted
  return runs
}

/**
 * The unrecorded occurrences before the selected one: their number (the server's
 * `skipped_before`) and the dates known, oldest first. The server's `oldest_unrecorded` is
 * the true oldest, which a listing that starts on a recorded prefix does not show; without
 * it (an older API) only the listed unrecorded dates are known.
 */
export function skippedBefore(
  listing: Pick<EntryOccurrences, 'oldest_unrecorded'>,
  occurrences: readonly EntryOccurrence[],
  selected: EntryOccurrence,
): { count: number; dates: string[] } {
  const dates = occurrences
    .filter((o) => o.occurrence_date < selected.occurrence_date && isUnrecorded(o))
    .map((o) => o.occurrence_date)
  const oldest = listing.oldest_unrecorded
  if (oldest && oldest < selected.occurrence_date && !dates.includes(oldest)) dates.unshift(oldest)
  return { count: selected.skipped_before, dates }
}

/** A semi-monthly schedule's gap between two scheduled days is at most 31 days. */
const FIRST_OCCURRENCE_REACH_MS = 32 * 24 * 60 * 60 * 1000

/**
 * The first occurrence of an entry's schedule walked from `next_occurrence`, as the server
 * walks it (`YYYY-MM-DD`): `next_occurrence` itself, except a semi-monthly one stored off its
 * days, whose first is its next scheduled day (days 1/15 from Dec 26: Jan 1). Null when the
 * walk yields nothing: an end date before it, or no occurrences left.
 */
export function firstWalkedOccurrence(entry: RecurringSchedule): string | null {
  const anchor = parseEntryDate(entry.next_occurrence)
  if (Number.isNaN(anchor.getTime())) return null
  const [first] = generateOccurrences(entry, anchor, new Date(anchor.getTime() + FIRST_OCCURRENCE_REACH_MS), 3)
  return first ? entryDay(first) : null
}

/**
 * The occurrence a Mark paid dialog asks the server for. Opened on the entry's own
 * `next_occurrence` (the entry's row, not a listed occurrence), that is the first walked
 * occurrence (`firstWalkedOccurrence`): an off-day semi-monthly `next_occurrence` is not an
 * occurrence, and its first one may be more than 31 days out, past the plain listing. Any
 * other day, or no entry to read, is asked for as it is.
 */
export function markPaidRequestedOccurrence(occurrenceDate: string | null, entry: RecurringSchedule | undefined): string | null {
  if (occurrenceDate === null || entry === undefined || occurrenceDate !== entryDay(entry.next_occurrence)) return occurrenceDate
  return firstWalkedOccurrence(entry) ?? occurrenceDate
}

/**
 * Why a Mark paid dialog lists no occurrence: every one recorded (a cap used up), an end date
 * before the next scheduled day, or a first occurrence too far ahead to record yet. Without the
 * entry, the plain line.
 */
export function noOccurrenceReason(entry: RecurringSchedule | undefined): string {
  const plain = 'This entry has no occurrence left to record.'
  if (entry === undefined) return plain
  if (entry.end_mode === 'after_occurrences' && entry.max_occurrences != null && entry.max_occurrences <= 0) {
    return 'Every occurrence of this entry is already recorded.'
  }
  const first = firstWalkedOccurrence(entry)
  if (first === null) {
    return entry.end_mode === 'on_date' && entry.end_date
      ? `This entry ends on ${formatEntryDate(entry.end_date)}, before its next scheduled day.`
      : plain
  }
  return `Its next occurrence, ${formatEntryDate(first)}, is too far ahead to record yet.`
}
