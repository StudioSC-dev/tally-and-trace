import {
  PENDING_POST_LABELS,
  effectiveDay,
  formatEntryDate,
  installmentPlanView,
  movedText,
  rowAmount,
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
  RecurringAction,
  SharedFullTransaction,
  TagRef,
  Transaction,
  TransactionStatus,
  UpcomingOccurrence,
} from '@tally-trace/shared'
import { amountClass, asIncome, formatAmount } from '../../utils/amount'
import { formatCurrency } from '../../utils/currency'
import type { CurrencyCode } from '../../utils/currency'
import { estimateText, estimateTitle } from '../../utils/fx'
import type { IconName } from '../Icon'
import type { StatusTone } from '../StatusText'
import { entryAmount, entryFacts, missedAmount, missedShows, rowShows } from './dueItemFacts'
import type { RowShows } from './onePress'
import { ENTRY_TEST_IDS, daysBetween, dueWhen, earlierNote, kindOf, mayBeLow, missedRowItem, movedNote, ofEntry, overdueNote, payAction, recordAction, reviewAction } from './dueItemParts'

/**
 * One due item, whatever list it came from (STU-993): what its row shows, what it can do, and what its details say.
 * `packages/shared/src/utils/dueSection.ts` makes the rows out of the server's lists; this puts any of them into the one
 * form that `DueRow` draws and `useDueActions` acts on, so that Home can show them too.
 */
export interface DueItem {
  /** The row's own, which holds across reloads of the list. */
  key: string
  /** What the row's element says of it (`data-kind`, `data-view` and so on). */
  kind: 'pending' | 'recurring' | 'missed' | 'statement' | 'occurrence' | 'upcoming' | 'installment' | 'entry' | 'loan'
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
  /** The account its details offer to open, where that isn't `account`; null for none. */
  opensAccount?: number | null | undefined
  autopay: boolean
  tags: readonly TagRef[]
  /** Null when the server sent none. */
  amount: { text: string; tip?: string | undefined; className: string } | null
  /** The date and the amount its row shows for one payment (STU-1020). Without one, or with an estimate, Mark paid asks. */
  shows?: RowShows | undefined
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
  /** The held payment behind it, for a list that knows its id and not the transaction. */
  heldId?: number | undefined
  /** What a press on the row opens. `payment` is the page that lists a held payment, as its main action does. */
  opens: 'details' | 'transaction' | 'review' | 'payment' | 'nothing'
  /** Its details, in pairs. */
  facts: [label: string, value: string][]
  /**
   * The item with its recurring entry, for a list that doesn't have the entries: its details read the entry each time
   * they open, and show the item as it is until then.
   */
  withEntry?: ((entry: BudgetEntry, categoryOf: DueLookups['categoryOf']) => DueItem) | undefined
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
  | { does: 'open'; transactionId: number; view?: 'scheduled' | undefined }
)

export type RecordAction = Extract<DueAction, { does: 'record' }>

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

const OCCURRENCE_TEST_IDS: Record<RecurringAction, string> = { mark_paid: 'upcoming-mark-paid', mark_received: 'upcoming-mark-received', charged: 'upcoming-charged', posted: 'upcoming-posted' }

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
    amount: text === null ? null : { text: income ? asIncome(text) : text, tip: estimateTitle(row.estimate), className: amountClass(income ? 'in' : 'out') },
    shows: rowShows(row.effectiveDate, row),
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

export function missedItem(row: DueMissedRow, look: DueLookups, plan?: string): DueItem {
  const item = missedRowItem(row, look, plan)
  const what = kindOf({ type: row.entry_type, kind: row.recurring_kind, planKind: plan === 'subscription' ? 'subscription' : null, entry: item.entry }, look.accountOf)
  return {
    ...item,
    shows: missedShows(row),
    facts: entryFacts({ amount: missedAmount(row, item.entry, look.today), due: item.dateInFull, what: what.text, type: row.entry_type, kind: row.recurring_kind, entry: item.entry, accountText: row.accountName }, look),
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
  const text = formatCurrency(shown.amount, shown.currency)
  const income = txn.transaction_type === 'credit'
  return { text: income ? asIncome(text) : text, className: amountClass(income ? 'in' : 'out') }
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

export function statementItem(row: DueStatementRow, look: DueLookups): DueItem {
  const shown = statementRowText(row)
  const account = look.accountOf(row.cardId)
  const day = row.overdue ? row.oldestDue : row.dueDate
  const amount = shown.unpostedOnly ? null : { text: formatCurrency(row.amount, row.currency), className: amountClass('out') }
  const notes: DueNote[] = [...overdueNote(row.overdue)]
  if (row.statements > 1) notes.push(earlierNote(row.statements - 1))
  if (shown.unpostedOnly && shown.text) notes.push({ id: 'unposted', text: shown.text, tone: 'warn', testId: 'due-unposted-text' })
  if (shown.note) notes.push({ id: 'note', text: shown.note, tone: 'warn', testId: 'due-unposted-note' })
  if (shown.guidance) notes.push({ id: 'guidance', text: shown.guidance, tone: 'warn', testId: 'due-unposted-guidance' })
  if (amount !== null && row.incomplete) notes.push(mayBeLow)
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
      ...(shown.pay ? [payAction(row.cardId)] : []),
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
  // Money in leads with `+`; money out and a transfer have no sign.
  const sign = !occ.is_transfer && occ.entry_type === 'income' ? 'in' : 'out'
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
    amount: { text, className: amountClass(sign) },
    shows: rowShows(day, { amount: occ.amount, currency: occ.currency as CurrencyCode, estimate: {} }),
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
