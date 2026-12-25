import {
  PENDING_POST_LABELS,
  RECURRING_ACTION_LABELS,
  effectiveDay,
  formatEntryDate,
  formatScheduleLabel,
  installmentPlanView,
  isForced,
  movedText,
  rowAmount,
  settlementLabel,
  shortDay,
  statementRowText,
  transactionDate,
  transactionDescription,
  transactionStatus,
  upcomingOccurrenceRow,
  wallDay,
} from '@tally-trace/shared'
import type {
  Account,
  BudgetEntry,
  CreditCheck,
  DueEntryRow,
  DueLimitedRow,
  DueMissedRow,
  DuePendingRow,
  DueStatementRow,
  EntryCreditWarning,
  FullTransaction,
  InstallmentPlan,
  NotPostedRow,
  PlanKind,
  RecurringAction,
  SharedFullTransaction,
  TagRef,
  Transaction,
  TransactionStatus,
  UpcomingOccurrence,
} from '@tally-trace/shared'
import type { AmountKind } from '../../utils/amount'
import { amountClass, formatAmount } from '../../utils/amount'
import { formatCurrency } from '../../utils/currency'
import type { CurrencyCode } from '../../utils/currency'
import { estimateText, estimateTitle } from '../../utils/fx'
import type { IconName } from '../Icon'
import type { StatusTone } from '../StatusText'

/**
 * One due item, whatever list it came from (STU-993): what its row shows, what it can do, and what its details say.
 * `packages/shared/src/utils/dueSection.ts` makes the rows out of the server's lists; this puts any of them into the one
 * form that `DueRow` draws and `useDueActions` acts on, so that Home can show them too.
 */
export interface DueItem {
  /** The row's own, which holds across reloads of the list. */
  key: string
  /** What the row's element says of it (`data-kind`, `data-view` and so on). */
  kind: 'pending' | 'recurring' | 'missed' | 'statement' | 'occurrence' | 'upcoming' | 'installment' | 'entry'
  view: string
  source?: string | undefined
  plan?: string | undefined
  day?: string | undefined
  loggedDays?: number | undefined
  name: string
  icon: IconName
  /** "Mar 15"; null for one with no date left. */
  date: string | null
  /** The same day in full, with the one it was moved from. */
  dateInFull: string | null
  /** How soon it is due; null for one that isn't, such as money already spent. */
  when: { text: string; tone: StatusTone } | null
  account: Account | undefined
  accountText: string | null
  autopay: boolean
  tags: readonly TagRef[]
  /** Null when the server sent none. */
  amount: { text: string; tip?: string | undefined; className: string } | null
  /** Its states and warnings, which stand under its name. */
  notes: DueNote[]
  credit?: CreditCheck | undefined
  /** The worst of its entry's credit checks and how many more there are, for a row that is about more than one date. */
  creditWarning?: EntryCreditWarning | undefined
  /** What it can do, the main action first. */
  actions: DueAction[]
  changeDate: { occurrenceDate: string; effectiveDate?: string | undefined } | null
  /** A row of missed dates: the scheduled days it is known to stand for, the oldest at least. */
  missedDays?: readonly string[] | undefined
  entryId: number | null
  /** The recurring entry behind it, when this person's list has it. */
  entry: BudgetEntry | undefined
  cardId: number | null
  transaction: Transaction | null
  /** What a press on the row opens. */
  opens: 'details' | 'transaction' | 'review' | 'nothing'
  /** Its details, in pairs. */
  facts: [label: string, value: string][]
}

export interface DueNote {
  id: string
  text: string
  tone: StatusTone
  /** A state, shown as a dot and a word. */
  dot?: true
  testId?: string
  state?: string | undefined
}

export type DueAction = {
  label: string
  /** What its button says once it is recorded. */
  saved: string
  testId: string
} & (
  | { does: 'record'; action: RecurringAction; entryId: number; occurrenceDate: string }
  | { does: 'review'; entryId: number; waits: boolean }
  | { does: 'post'; transaction: Transaction }
  | { does: 'pay'; cardId: number }
  | { does: 'post_due' }
)

/** What the rows are read with. */
export interface DueLookups {
  /** The Manila day the lists are for. */
  today: string
  /** The viewer's own day, for a transaction's "Planned" or "Pending". */
  localDay: string
  entryOf: (id: number) => BudgetEntry | undefined
  accountOf: (id: number) => Account | undefined
  categoryOf: (id: number) => string | undefined
  creditFor: (entryId: number, day: string) => CreditCheck | undefined
}

/** What a recorded payment says on its row: the word for the button that recorded it. */
export const SAVED_WORDS: Record<RecurringAction, string> = { mark_paid: 'Paid', mark_received: 'Received', charged: 'Charged', posted: 'Posted' }

const DAY_MS = 86_400_000
const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS)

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
const movedNote = (scheduled: string, effective: string | null | undefined, today: string): DueNote[] =>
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
function entryAmount(entry: BudgetEntry | undefined): string | null {
  if (entry === undefined || entry.view === 'limited') return null
  const kind: AmountKind = entry.entry_type === 'income' ? 'in' : 'out'
  return formatAmount(kind, entry.next_occurrence_amount ?? entry.amount, entry.currency as CurrencyCode)
}

export const recordAction = (action: RecurringAction, entryId: number, occurrenceDate: string, testIds: Record<RecurringAction, string>): DueAction => ({
  does: 'record', action, entryId, occurrenceDate, label: RECURRING_ACTION_LABELS[action], saved: SAVED_WORDS[action], testId: testIds[action],
})
export const reviewAction = (entryId: number, testId: string, waits = false): DueAction => ({ does: 'review', entryId, waits, label: 'Review', saved: 'Saved', testId })

const ENTRY_TEST_IDS: Record<RecurringAction, string> = { mark_paid: 'due-mark-paid', mark_received: 'due-mark-received', charged: 'due-charged', posted: 'due-posted' }
const OCCURRENCE_TEST_IDS: Record<RecurringAction, string> = { mark_paid: 'upcoming-mark-paid', mark_received: 'upcoming-mark-received', charged: 'upcoming-charged', posted: 'upcoming-posted' }

const entryAccount = (entry: BudgetEntry | undefined, { accountOf }: DueLookups): Account | undefined =>
  entry !== undefined && entry.view !== 'limited' && entry.account_id !== undefined ? accountOf(entry.account_id) : undefined
const isAutopay = (entry: BudgetEntry | undefined): boolean => entry !== undefined && entry.view !== 'limited' && entry.settlement === 'autopay'

/** The parts that an item of a recurring entry shares, whichever list names it. */
export function ofEntry(id: number, look: DueLookups): Pick<DueItem, 'entryId' | 'entry' | 'account' | 'autopay' | 'tags' | 'cardId' | 'transaction' | 'source'> {
  const entry = look.entryOf(id)
  return { entryId: id, entry, account: entryAccount(entry, look), autopay: isAutopay(entry), tags: entry?.tags ?? [], cardId: null, transaction: null, source: `budget_entry:${id}` }
}

export function entryItem(row: DueEntryRow, look: DueLookups, plan?: string): DueItem {
  const shared = ofEntry(row.entryId, look)
  const what = kindOf({ type: row.entry_type, kind: row.recurring_kind, planKind: plan === 'subscription' ? 'subscription' : null, entry: shared.entry }, look.accountOf)
  const income = row.entry_type === 'income'
  const text = row.currency !== null && (row.amount !== null || row.estimate.unconverted) ? estimateText(row.amount, row.currency, row.estimate) : null
  const days = daysBetween(look.today, row.effectiveDate)
  return {
    ...shared,
    key: row.key,
    kind: 'recurring',
    view: row.view ?? 'full',
    plan,
    name: row.name,
    icon: what.icon,
    date: shortDay(row.effectiveDate, look.today),
    dateInFull: movedText(row.occurrenceDate, row.effectiveDate),
    when: days >= 0 || row.overdue ? dueWhen(row.effectiveDate, look.today) : null,
    accountText: row.accountName,
    amount: text === null ? null : { text: income && !text.startsWith('≈') ? `+${text}` : text, tip: estimateTitle(row.estimate), className: amountClass(income ? 'in' : 'out') },
    notes: [...overdueNote(row.overdue), ...movedNote(row.occurrenceDate, row.effectiveDate, look.today)],
    credit: plan === 'subscription' ? look.creditFor(row.entryId, row.occurrenceDate) : undefined,
    actions: row.actions.map((action) => recordAction(action, row.entryId, row.occurrenceDate, ENTRY_TEST_IDS)),
    changeDate: row.can_mark_paid ? { occurrenceDate: row.occurrenceDate, effectiveDate: row.effectiveDate } : null,
    opens: 'details',
    facts: entryFacts(
      { amount: text ?? entryAmount(shared.entry) ?? 'Not shown to you', due: movedText(row.occurrenceDate, row.effectiveDate), what: what.text, type: row.entry_type, kind: row.recurring_kind, entry: shared.entry, accountText: row.accountName },
      look,
    ),
  }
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

/** Someone else's entry on a shared account, of which only this much may be seen. */
export function limitedItem(row: DueLimitedRow, look: DueLookups): DueItem {
  const days = daysBetween(look.today, row.date)
  return {
    key: row.key,
    kind: 'recurring',
    view: 'limited',
    name: row.name,
    icon: 'receipt',
    date: shortDay(row.date, look.today),
    dateInFull: formatEntryDate(row.date),
    when: days >= 0 || row.overdue ? dueWhen(row.date, look.today) : null,
    account: undefined,
    accountText: row.accountName ?? null,
    autopay: false,
    tags: [],
    amount: row.amount !== undefined && row.currency !== undefined ? { text: formatCurrency(row.amount, row.currency), className: amountClass('out') } : null,
    notes: [...overdueNote(row.overdue), { id: 'shared', text: 'Shared item', tone: 'muted' }],
    actions: [],
    changeDate: null,
    entryId: null,
    entry: undefined,
    cardId: null,
    transaction: null,
    opens: 'nothing',
    facts: [],
  }
}

/** A transaction's figure in its account's own currency; a row whose account isn't known keeps its stored one. */
function transactionAmount(txn: Transaction, look: DueLookups): DueItem['amount'] {
  const currency = txn.view === 'limited' ? undefined : (look.accountOf(txn.account_id)?.currency as CurrencyCode | undefined)
  const shown = currency ? rowAmount(txn, currency) : { amount: txn.amount, currency: txn.currency }
  return { text: formatCurrency(shown.amount, shown.currency), className: amountClass('out') }
}

function ofTransaction(txn: Transaction, day: string, look: DueLookups): Omit<DueItem, 'key' | 'kind' | 'name' | 'when' | 'notes' | 'actions'> {
  const account = txn.view === 'limited' ? undefined : look.accountOf(txn.account_id)
  return {
    view: txn.view,
    source: `transaction:${txn.id}`,
    icon: txn.transaction_type === 'credit' ? 'down' : 'transactions',
    date: shortDay(day, look.today),
    dateInFull: formatEntryDate(day),
    account,
    accountText: account?.name ?? (txn.view === 'limited' ? (txn.account?.name ?? null) : null),
    autopay: false,
    tags: txn.tags,
    amount: transactionAmount(txn, look),
    changeDate: null,
    entryId: null,
    entry: undefined,
    cardId: null,
    transaction: txn,
    opens: 'transaction',
    facts: [],
  }
}

const postAction = (txn: FullTransaction | SharedFullTransaction, action: 'posted' | 'mark_posted'): DueAction => ({
  does: 'post', transaction: txn, label: PENDING_POST_LABELS[action], saved: 'Posted', testId: action === 'posted' ? 'due-posted' : 'due-mark-posted',
})

export function pendingItem(row: DuePendingRow, look: DueLookups): DueItem {
  const days = daysBetween(look.today, row.date)
  return {
    ...ofTransaction(row.transaction, row.date, look),
    key: row.key,
    kind: 'pending',
    name: transactionDescription(row.transaction) ?? 'Pending transaction',
    when: days >= 0 || row.overdue ? dueWhen(row.date, look.today) : null,
    notes: [
      // A recurring charge that its card already took is Charged; any other held row is still Pending.
      row.action === 'posted'
        ? { id: 'state', text: 'Charged', tone: 'ok', dot: true, testId: 'due-pending-state' }
        : { id: 'state', text: 'Pending', tone: 'muted', dot: true, testId: 'due-pending-state' },
      ...overdueNote(row.overdue),
    ],
    actions: row.action ? [postAction(row.transaction, row.action)] : [],
  }
}

/** Money logged on its day and not posted yet: it is never overdue. */
export function notPostedItem(row: NotPostedRow, look: DueLookups): DueItem {
  return {
    ...ofTransaction(row.transaction, row.date, look),
    key: row.key,
    kind: 'pending',
    loggedDays: row.daysAgo ?? undefined,
    name: transactionDescription(row.transaction) ?? 'Pending transaction',
    when: null,
    notes: [{ id: 'logged', text: row.logged, tone: 'muted', testId: 'due-logged' }],
    actions: row.action ? [postAction(row.transaction, row.action)] : [],
  }
}

const STATUS_LABELS: Record<TransactionStatus, string> = { planned: 'Planned', pending: 'Pending', posted: 'Posted' }

export function upcomingTransactionItem(txn: Transaction, key: string, look: DueLookups): DueItem {
  const day = wallDay(transactionDate(txn))
  const status = transactionStatus(txn, look.localDay)
  return {
    ...ofTransaction(txn, day, look),
    key,
    kind: 'upcoming',
    day,
    name: transactionDescription(txn) ?? 'Transaction',
    when: day >= look.today ? dueWhen(day, look.today) : null,
    notes: [{ id: 'status', text: STATUS_LABELS[status], tone: status === 'posted' ? 'ok' : 'muted', dot: true, testId: 'upcoming-status' }],
    actions: [],
  }
}

const MAY_BE_LOW = 'May be low: some foreign charges have no exchange rate'

export function statementItem(row: DueStatementRow, look: DueLookups): DueItem {
  const shown = statementRowText(row)
  const account = look.accountOf(row.cardId)
  const day = row.overdue ? row.oldestDue : row.dueDate
  const amount = shown.unpostedOnly ? null : { text: formatCurrency(row.amount, row.currency), className: amountClass('out') }
  const notes: DueNote[] = [...overdueNote(row.overdue)]
  if (row.statements > 1) notes.push({ id: 'earlier', text: `includes ${row.statements - 1} earlier ${row.statements === 2 ? 'statement' : 'statements'}`, tone: 'muted', testId: 'due-earlier-statements' })
  if (shown.unpostedOnly && shown.text) notes.push({ id: 'unposted', text: shown.text, tone: 'warn', testId: 'due-unposted-text' })
  if (shown.note) notes.push({ id: 'note', text: shown.note, tone: 'warn', testId: 'due-unposted-note' })
  if (shown.guidance) notes.push({ id: 'guidance', text: shown.guidance, tone: 'warn', testId: 'due-unposted-guidance' })
  if (amount !== null && row.incomplete) notes.push({ id: 'low', text: MAY_BE_LOW, tone: 'warn', testId: 'due-may-be-low' })
  return {
    key: row.key,
    kind: 'statement',
    view: 'full',
    source: `statement:${row.cardId}`,
    name: shown.unpostedOnly ? row.name : `${row.name} statement`,
    icon: 'card',
    date: shortDay(day, look.today),
    dateInFull: formatEntryDate(day),
    when: dueWhen(day, look.today),
    account,
    accountText: null,
    autopay: false,
    tags: [],
    amount,
    notes,
    actions: [
      ...(shown.pay ? [{ does: 'pay', cardId: row.cardId, label: 'Pay', saved: 'Paid', testId: 'due-pay' } as const] : []),
      ...(shown.post ? [{ does: 'post_due', label: 'Post due installments now', saved: 'Posted', testId: 'due-unposted-post' } as const] : []),
    ],
    changeDate: null,
    entryId: null,
    entry: undefined,
    cardId: row.cardId,
    transaction: null,
    opens: 'details',
    facts: [
      ...(amount ? [['Amount', amount.text] as [string, string]] : []),
      ['Due', formatEntryDate(row.dueDate)],
      ...(day !== row.dueDate ? [['Overdue since', formatEntryDate(day)] as [string, string]] : []),
      ['Closed', formatEntryDate(row.closeDate)],
      ['Kind', 'Card statement'],
      ['Account', account?.name ?? row.name],
    ],
  }
}

const NOT_RECORDED = 'Not recorded'

/** A date of a recurring entry that nothing is recorded for yet. */
export function occurrenceItem(occ: UpcomingOccurrence, key: string, scheduled: boolean, look: DueLookups, credit?: CreditCheck): DueItem {
  const shared = ofEntry(occ.entry_id, look)
  const view = upcomingOccurrenceRow(occ, scheduled)
  const type = occ.is_transfer ? 'transfer' : occ.entry_type
  const what = kindOf({ type, kind: occ.kind, planKind: occ.plan_kind, entry: shared.entry }, look.accountOf)
  const day = effectiveDay(occ.occurrence_date, occ.effective_date)
  // Money in leads with `+`, money out with a minus sign, a transfer with nothing.
  const sign = occ.is_transfer ? 'out' : occ.entry_type === 'income' ? 'in' : 'negative'
  const text = formatAmount(sign, occ.amount, occ.currency as CurrencyCode)
  const accountText = occ.is_transfer ? `${occ.account_name ?? 'Source'} to ${occ.transfer_to_account_name ?? 'Destination'}` : occ.account_name
  const inFull = movedText(occ.occurrence_date, occ.effective_date)
  // The note starts with "Not recorded"; the rest is what auto-post will do.
  const autoPost = view.note.replace(NOT_RECORDED, '').replace(/^ · /, '')
  return {
    ...shared,
    key,
    kind: 'occurrence',
    view: occ.view,
    plan: occ.plan_kind ?? undefined,
    day: occ.occurrence_date,
    name: occ.name,
    icon: what.icon,
    date: shortDay(day, look.today),
    dateInFull: inFull,
    when: dueWhen(day, look.today),
    accountText,
    amount: { text, className: amountClass(!occ.is_transfer && occ.entry_type === 'income' ? 'in' : 'out') },
    notes: [
      { id: 'not-recorded', text: NOT_RECORDED, tone: 'warn', testId: 'upcoming-not-recorded' },
      ...(autoPost ? [{ id: 'auto-post', text: autoPost, tone: 'muted' as const, testId: 'upcoming-occurrence-note' }] : []),
      ...movedNote(occ.occurrence_date, occ.effective_date, look.today),
    ],
    credit,
    actions: [
      ...(view.review ? [reviewAction(occ.entry_id, 'upcoming-review', true)] : []),
      ...view.actions.map((action) => recordAction(action, occ.entry_id, occ.occurrence_date, OCCURRENCE_TEST_IDS)),
    ],
    changeDate: occ.can_mark_paid ? { occurrenceDate: occ.occurrence_date, effectiveDate: occ.effective_date } : null,
    opens: 'details',
    facts: entryFacts({ amount: text, due: inFull, what: what.text, type, kind: occ.kind, entry: shared.entry, accountText }, look),
  }
}

/** One installment plan: its next charge and how many are left. */
export function planItem(plan: InstallmentPlan, scheduled: boolean, look: DueLookups): DueItem {
  const shared = ofEntry(plan.entry_id, look)
  const shown = installmentPlanView(plan, look.today, scheduled)
  const next = plan.next_charge
  const day = next === null ? null : effectiveDay(next, plan.effective_date)
  const text = formatCurrency(plan.amount, plan.currency as CurrencyCode)
  const review = next !== null && shown.review
  const inFull = next === null ? null : movedText(next, plan.effective_date)
  return {
    ...shared,
    key: `plan:${plan.entry_id}`,
    kind: 'installment',
    view: plan.view,
    plan: 'installment',
    day: next ?? undefined,
    name: plan.name,
    icon: 'card',
    date: day === null ? null : shortDay(day, look.today),
    dateInFull: inFull,
    when: day === null || (day < look.today && !shown.overdue) ? null : dueWhen(day, look.today),
    accountText: plan.account_name,
    amount: { text, className: amountClass('out') },
    notes: [
      { id: 'left', text: shown.leftText, tone: 'muted', testId: 'due-payments-left' },
      ...(next === null ? [{ id: 'next', text: shown.nextText, tone: 'muted' as const }] : []),
      ...overdueNote(shown.overdue),
      ...(shown.missedText !== null ? [{ id: 'missed', text: shown.missedText, tone: 'warn' as const, testId: 'due-installment-missed' }] : []),
      ...(next !== null ? movedNote(next, plan.effective_date, look.today) : []),
      ...(shown.autoPostLabel ? [{ id: 'auto-post', text: shown.autoPostLabel, tone: 'muted' as const, testId: 'due-auto-post', state: plan.auto_post ?? undefined }] : []),
    ],
    actions:
      next === null
        ? []
        : [...(review ? [reviewAction(plan.entry_id, 'due-review')] : []), ...shown.actions.map((action) => recordAction(action, plan.entry_id, next, ENTRY_TEST_IDS))],
    changeDate: next !== null && plan.can_mark_paid ? { occurrenceDate: next } : null,
    opens: review ? 'review' : 'details',
    facts: entryFacts({ amount: text, due: inFull ?? shown.nextText, what: 'Card installment', type: 'expense', kind: 'installment', entry: shared.entry, accountText: plan.account_name }, look),
  }
}
