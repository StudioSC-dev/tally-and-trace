// What a due row is made with, whichever page lists it: dueItem.ts has the item itself, dueItemFacts.ts what its details
// say. A file of its own, so that Home loads none of what only Plans' lists need (STU-997).
import { RECURRING_ACTION_LABELS, isForced, movedText, shortDay } from '@tally-trace/shared'
import type { Account, BudgetEntry, DueMissedRow, PlanKind, RecurringAction } from '@tally-trace/shared'
import { amountClass, asIncome } from '../../utils/amount'
import { estimateText, estimateTitle } from '../../utils/fx'
import type { IconName } from '../Icon'
import type { StatusTone } from '../StatusText'
import type { DueAction, DueItem, DueLookups, DueNote } from './dueItem'

/** The two choices of a row's menu that need nothing but the row. */
export const DUE_CHOICES = {
  amount: { label: 'Change amount or account', testId: 'change-amount' },
  date: { label: 'Change date', testId: 'change-date' },
} as const

/** What a recorded payment says on its row: the word for the button that recorded it. */
export const SAVED_WORDS: Record<RecurringAction, string> = { mark_paid: 'Paid', mark_received: 'Received', charged: 'Charged', posted: 'Posted' }

/** Said when a press on Mark paid led to nothing, as after leaving the page before it was sent. */
export const notPaid = (name: string): string => `${name} wasn't marked as paid.`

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

export const recordAction = (action: RecurringAction, entryId: number, occurrenceDate: string, testIds: Record<RecurringAction, string>): DueAction => ({
  does: 'record', action, entryId, occurrenceDate, label: RECURRING_ACTION_LABELS[action], saved: SAVED_WORDS[action], testId: testIds[action],
})
export const payAction = (cardId: number): DueAction => ({ does: 'pay', cardId, label: 'Pay', saved: 'Paid', testId: 'due-pay' })
export const reviewAction = (entryId: number, testId: string, waits = false): DueAction => ({ does: 'review', entryId, waits, label: 'Review', saved: 'Saved', testId })

/** The item's action that does what `pressed` was to do, for the same date. Undefined once it no longer offers that. */
export const offered = (item: DueItem | null, pressed: DueAction): DueAction | undefined =>
  item?.actions.find((action) => (action.does === 'record' ? pressed.does === 'record' && pressed.occurrenceDate === action.occurrenceDate : pressed.does === action.does) && action.testId === pressed.testId)
/** Whether the item's date can be changed for the date that `pressed` had. */
export const offersDate = (item: DueItem | null, pressed: DueItem['changeDate']): boolean =>
  item !== null && item.changeDate !== null && item.changeDate.occurrenceDate === pressed?.occurrenceDate

export const ENTRY_TEST_IDS: Record<RecurringAction, string> = { mark_paid: 'due-mark-paid', mark_received: 'due-mark-received', charged: 'due-charged', posted: 'due-posted' }

const entryAccount = (entry: BudgetEntry | undefined, { accountOf }: DueLookups): Account | undefined =>
  entry !== undefined && entry.view !== 'limited' && entry.account_id !== undefined ? accountOf(entry.account_id) : undefined
const isAutopay = (entry: BudgetEntry | undefined): boolean => entry !== undefined && entry.view !== 'limited' && entry.settlement === 'autopay'

/** The parts that an item of a recurring entry shares, whichever list names it. */
export function ofEntry(id: number, look: DueLookups): Pick<DueItem, 'entryId' | 'entry' | 'account' | 'autopay' | 'tags' | 'cardId' | 'transaction' | 'source'> {
  const entry = look.entryOf(id)
  return { entryId: id, entry, account: entryAccount(entry, look), autopay: isAutopay(entry), tags: entry?.tags ?? [], cardId: null, transaction: null, source: `budget_entry:${id}` }
}

/** The row of an entry's missed dates, but for its details. */
export function missedRowItem(row: DueMissedRow, look: DueLookups, plan?: string): Omit<DueItem, 'facts'> {
  const shared = ofEntry(row.entryId, look)
  const what = kindOf({ type: row.entry_type, kind: row.recurring_kind, planKind: plan === 'subscription' ? 'subscription' : null, entry: shared.entry }, look.accountOf)
  const effectiveDate = row.oldestEffectiveKnown ? row.oldestEffective : undefined
  const [only, ...others] = row.dates ?? []
  const income = row.entry_type === 'income'
  const figure = only && others.length === 0 && only.currency !== null ? { text: estimateText(only.amount, only.currency, only.estimate), tip: estimateTitle(only.estimate) } : null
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
    // One that stands for several dates has no one amount: its details and form say what each is.
    amount: figure && { text: income ? asIncome(figure.text) : figure.text, tip: figure.tip, className: amountClass(income ? 'in' : 'out') },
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
  }
}

export const mayBeLow: DueNote = { id: 'low', text: 'May be low: some foreign charges have no exchange rate', tone: 'warn', testId: 'due-may-be-low' }
export const earlierNote = (earlier: number): DueNote => ({ id: 'earlier', text: `includes ${earlier} earlier ${earlier === 1 ? 'statement' : 'statements'}`, tone: 'muted', testId: 'due-earlier-statements' })
