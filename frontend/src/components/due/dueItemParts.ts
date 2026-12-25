// What a due item is made with, whichever page lists it (dueItem.ts has the item itself). A file of its own, so that Home
// loads none of what only Plans' lists need (STU-997).
import { RECURRING_ACTION_LABELS, formatScheduleLabel, isForced, movedText, settlementLabel, shortDay } from '@tally-trace/shared'
import type { Account, BudgetEntry, DueMissedRow, PlanKind, RecurringAction } from '@tally-trace/shared'
import { formatAmount } from '../../utils/amount'
import type { AmountKind } from '../../utils/amount'
import type { CurrencyCode } from '../../utils/currency'
import { estimateText } from '../../utils/fx'
import type { IconName } from '../Icon'
import type { StatusTone } from '../StatusText'
import type { DueAction, DueItem, DueLookups, DueNote } from './dueItem'

/** What a recorded payment says on its row: the word for the button that recorded it. */
export const SAVED_WORDS: Record<RecurringAction, string> = { mark_paid: 'Paid', mark_received: 'Received', charged: 'Charged', posted: 'Posted' }

const DAY_MS = 86_400_000
export const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS)

/** How soon `day` is, as a due row says it. */
export function dueWhen(day: string, today: string): { text: string; tone: StatusTone } {
  const days = daysBetween(today, day)
  if (days < 0) return { text: days === -1 ? '1 day overdue' : `${-days} days overdue`, tone: 'danger' }
  if (days === 0) return { text: 'Due today', tone: 'warn' }
  if (days === 1) return { text: 'Due tomorrow', tone: 'warn' }
  return { text: `In ${days} days`, tone: days <= 3 ? 'warn' : 'muted' }
}

const OVERDUE: DueNote = { id: 'overdue', text: 'Overdue', tone: 'danger', dot: true, testId: 'due-overdue' }
export const overdueNote = (overdue: boolean): DueNote[] => (overdue ? [OVERDUE] : [])
export const movedNote = (scheduled: string, effective: string | null | undefined, today: string): DueNote[] =>
  isForced(scheduled, effective) ? [{ id: 'moved', text: `Moved from ${shortDay(scheduled, today)}`, tone: 'muted', testId: 'due-moved' }] : []

interface Repeating {
  type: string | null
  kind: string | null
  planKind?: PlanKind | null | undefined
  entry: BudgetEntry | undefined
}

/** What kind of thing repeats, and its picture. The data has no picture for a category. */
export function kindOf({ type, kind, planKind, entry }: Repeating, accountOf: DueLookups['accountOf']): { text: string; icon: IconName } {
  const into = entry !== undefined && entry.view !== 'limited' ? entry.transfer_to_account_id : undefined
  if (into != null || type === 'transfer') {
    const to = into != null ? accountOf(into)?.account_type : undefined
    if (to === 'loan') return { text: 'Loan payment', icon: 'loan' }
    if (to === 'credit') return { text: 'Card payment', icon: 'card' }
    return { text: 'Transfer', icon: 'transactions' }
  }
  if (type === 'income') return { text: 'Income', icon: 'down' }
  if (kind === 'installment') return { text: 'Card installment', icon: 'card' }
  if (kind === 'subscription' || planKind === 'subscription') return { text: 'Subscription', icon: 'receipt' }
  return { text: 'Bill', icon: 'receipt' }
}

/** Whether the entry's amount is only a guess at the next one: a bill and an income are asked for theirs each time. */
const varies = (type: string | null, kind: string | null): boolean => type === 'income' || kind === 'bill'

interface FactsOf {
  amount: string
  due: string | null
  what: string
  type: string | null
  kind: string | null
  entry: BudgetEntry | undefined
  accountText: string | null
}

export function entryFacts({ amount, due, what, type, kind, entry, accountText }: FactsOf, { categoryOf }: Pick<DueLookups, 'categoryOf'>): DueItem['facts'] {
  const full = entry !== undefined && entry.view !== 'limited' ? entry : undefined
  const category = full === undefined ? undefined : full.view === 'full' ? (full.category_id != null ? categoryOf(full.category_id) : undefined) : full.category_name
  const facts: [string, string | null | undefined][] = [
    ['Amount', amount],
    ['Due', due],
    ['Kind', what],
    ['Repeats', full && formatScheduleLabel(full.cadence, full)],
    ['Account', accountText],
    ['Category', category],
    ['Settled by', full && settlementLabel(full.settlement)],
    ['Fixed or estimate', varies(type, kind) ? 'Estimate' : 'Fixed'],
    ['Tags', full && full.tags.length > 0 ? full.tags.map((tag) => (tag.archived ? `${tag.name} (archived)` : tag.name)).join(', ') : null],
  ]
  return facts.filter((fact): fact is [string, string] => typeof fact[1] === 'string' && fact[1] !== '')
}

/** The entry's own amount for its next date, for a row that has none. */
export function entryAmount(entry: BudgetEntry | undefined): string | null {
  if (entry === undefined || entry.view === 'limited') return null
  const kind: AmountKind = entry.entry_type === 'income' ? 'in' : 'out'
  return formatAmount(kind, entry.next_occurrence_amount ?? entry.amount, entry.currency as CurrencyCode)
}

export const recordAction = (action: RecurringAction, entryId: number, occurrenceDate: string, testIds: Record<RecurringAction, string>): DueAction => ({
  does: 'record', action, entryId, occurrenceDate, label: RECURRING_ACTION_LABELS[action], saved: SAVED_WORDS[action], testId: testIds[action],
})
export const reviewAction = (entryId: number, testId: string, waits = false): DueAction => ({ does: 'review', entryId, waits, label: 'Review', saved: 'Saved', testId })

export const ENTRY_TEST_IDS: Record<RecurringAction, string> = { mark_paid: 'due-mark-paid', mark_received: 'due-mark-received', charged: 'due-charged', posted: 'due-posted' }

const entryAccount = (entry: BudgetEntry | undefined, { accountOf }: DueLookups): Account | undefined =>
  entry !== undefined && entry.view !== 'limited' && entry.account_id !== undefined ? accountOf(entry.account_id) : undefined
const isAutopay = (entry: BudgetEntry | undefined): boolean => entry !== undefined && entry.view !== 'limited' && entry.settlement === 'autopay'

/** The parts that an item of a recurring entry shares, whichever list names it. */
export function ofEntry(id: number, look: DueLookups): Pick<DueItem, 'entryId' | 'entry' | 'account' | 'autopay' | 'tags' | 'cardId' | 'transaction' | 'source'> {
  const entry = look.entryOf(id)
  return { entryId: id, entry, account: entryAccount(entry, look), autopay: isAutopay(entry), tags: entry?.tags ?? [], cardId: null, transaction: null, source: `budget_entry:${id}` }
}

/** What each missed date costs: the payables' own amounts where the row has them, or else the entry's. */
function missedAmount(row: DueMissedRow, entry: BudgetEntry | undefined, today: string): string {
  const days = new Map<string, string[]>()
  for (const { amount, currency, estimate, effectiveDate } of row.dates ?? []) {
    if (currency === null) continue
    const text = estimateText(amount, currency, estimate)
    days.set(text, [...(days.get(text) ?? []), shortDay(effectiveDate, today)])
  }
  if (days.size > 1) return [...days].map(([text, of]) => `${text} for ${of.length === 1 ? of[0] : `each of ${of.length} dates`}`).join(', ')
  const each = [...days.keys()][0] ?? entryAmount(entry)
  return each === null ? 'Not shown to you' : row.count > 1 ? `${each} for each date` : each
}

export function missedItem(row: DueMissedRow, look: DueLookups, plan?: string): DueItem {
  const shared = ofEntry(row.entryId, look)
  const what = kindOf({ type: row.entry_type, kind: row.recurring_kind, planKind: plan === 'subscription' ? 'subscription' : null, entry: shared.entry }, look.accountOf)
  const effectiveDate = row.oldestEffectiveKnown ? row.oldestEffective : undefined
  return {
    ...shared,
    key: row.key,
    kind: 'missed',
    view: row.view ?? 'full',
    plan,
    name: row.name,
    icon: what.icon,
    date: shortDay(row.oldestEffective, look.today),
    dateInFull: movedText(row.oldest, effectiveDate),
    when: dueWhen(row.oldestEffective, look.today),
    accountText: row.accountName,
    // It stands for several dates, so it has no one amount: its details and form say what each is.
    amount: null,
    notes: [
      { id: 'missed', text: row.text, tone: 'warn', testId: 'due-missed-text' },
      ...(row.autoPostLabel ? [{ id: 'auto-post', text: row.autoPostLabel, tone: 'muted' as const, testId: 'due-auto-post', state: row.autoPost ?? undefined }] : []),
    ],
    actions: [
      ...(row.review ? [reviewAction(row.entryId, 'due-review')] : []),
      ...row.actions.map((action) => recordAction(action, row.entryId, row.oldest, ENTRY_TEST_IDS)),
    ],
    changeDate: row.can_mark_paid ? { occurrenceDate: row.oldest, effectiveDate } : null,
    missedDays: row.dates?.map((date) => date.occurrenceDate) ?? [row.oldest],
    opens: 'details',
    facts: entryFacts(
      { amount: missedAmount(row, shared.entry, look.today), due: movedText(row.oldest, effectiveDate), what: what.text, type: row.entry_type, kind: row.recurring_kind, entry: shared.entry, accountText: row.accountName },
      look,
    ),
  }
}
