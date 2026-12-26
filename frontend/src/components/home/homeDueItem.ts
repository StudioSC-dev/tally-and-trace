import { formatCurrency, movedText, shortDay } from '@tally-trace/shared'
import type { Account, BudgetEntry, HomeDueEntry, HomeDueFlow, HomeDueLimited, HomeDueMissed, HomeDueRow } from '@tally-trace/shared'
import { amountClass } from '../../utils/amount'
import { estimateText, estimateTitle } from '../../utils/fx'
import type { EstimateLabels } from '../../utils/fx'
import { ENTRY_TEST_IDS, dueWhen, earlierNote, kindOf, mayBeLow, missedRowItem, ofEntry, overdueNote, payAction, recordAction } from '../due/dueItemParts'
import type { DueAction, DueItem, DueLookups, DueNote } from '../due/dueItem'

/** What Home's rows are read with. Home has the accounts, and neither the recurring entries nor the categories. */
export interface HomeLookups {
  /** The Manila day. */
  today: string
  accountOf: (id: number) => Account | undefined
}

/** One of Home's rows as the due row takes it, with what homeDueDetails.ts makes its details of. */
export interface HomeDueItem extends DueItem {
  row: HomeDueRow
  /** What kind of thing it is, in words. */
  what: string
  /** The kind of its recurring entry; null for a row that isn't one's. */
  type: string | null
  /** The same row once its recurring entry has been read. */
  withRead: (entry: BudgetEntry) => HomeDueItem
}
type Made = Omit<HomeDueItem, 'row' | 'withRead'>

/** What the parts that any due item is made with read. `entry` is there once the details have read it. */
const lookups = ({ today, accountOf }: HomeLookups, entry: BudgetEntry | undefined): DueLookups => ({
  today,
  localDay: today,
  entryOf: () => entry,
  accountOf,
  categoryOf: () => undefined,
  creditFor: () => undefined,
})

const muted = (id: string, text: string, testId?: string): DueNote => ({ id, text, tone: 'muted', ...(testId ? { testId } : {}) })
const HOUSEHOLD = muted('household', 'Household bill, not paid from your cash', 'due-household')
const SHARED = muted('shared', 'Shared item', 'due-shared')

/** The amount as its row shows it. Money in has a plus sign, before the code when it is an estimate. */
function amountOf(text: string, flow: HomeDueFlow, labels: EstimateLabels = {}): NonNullable<DueItem['amount']> {
  const signed = flow !== 'in' || text === '—' ? text : text.startsWith('≈ ') ? `≈ +${text.slice(2)}` : `+${text}`
  return { text: signed, tip: estimateTitle(labels), className: amountClass(flow === 'in' ? 'in' : 'out') }
}

function notesOf(row: HomeDueEntry, today: string): DueNote[] {
  const { statement: s } = row
  const notes = overdueNote(row.overdue)
  if (row.status !== null) notes.push({ id: 'status', text: row.status === 'planned' ? 'Planned' : 'Pending', tone: 'muted', dot: true, testId: 'due-pending-state' })
  if (row.movedFrom !== null) notes.push(muted('moved', `moved from ${shortDay(row.movedFrom, today)}`, 'due-moved'))
  if (row.overflowName !== null) notes.push(muted('overflow', `Overflow: ${row.overflowName}`, 'due-overflow'))
  if (row.household) notes.push(HOUSEHOLD)
  if (s === null) return notes
  if (s.earlier > 0) notes.push(earlierNote(s.earlier))
  if (s.unposted > 0) notes.push({ id: 'unposted', text: `${s.unposted} installment ${s.unposted === 1 ? 'month' : 'months'} not yet posted`, tone: 'warn', testId: 'due-unposted-text' })
  if (s.unrecorded) notes.push({ id: 'unrecorded', text: 'Includes charges not recorded yet', tone: 'warn', testId: 'due-unrecorded' })
  if (s.incomplete) notes.push(mayBeLow)
  return notes
}

/** A held or planned payment opens in Activity, on the side of today that lists it (`heldPaymentLink`'s rule). */
const openAction = (transactionId: number, day: string, today: string): DueAction => ({
  does: 'open', transactionId, view: day > today ? 'scheduled' : undefined, label: 'Open', saved: 'Posted', testId: 'due-open',
})

const SOURCES: Record<HomeDueEntry['kind'], DueItem['kind']> = { budget_entry: 'recurring', transaction: 'pending', statement: 'statement', loan: 'loan' }

/** What kind of thing the row is, and its picture. */
function whatOf(row: HomeDueEntry, { accountOf }: HomeLookups, entry: BudgetEntry | undefined): ReturnType<typeof kindOf> {
  if (row.kind === 'statement') return { text: 'Card statement', icon: 'card' }
  // One into a loan the reader can't open is a payment that is waiting, and still a loan's.
  if (row.kind === 'loan' || row.id === null) return { text: 'Loan payment', icon: 'loan' }
  if (row.kind === 'transaction') return { text: 'Payment', icon: row.flow === 'in' ? 'down' : 'transactions' }
  return kindOf({ type: typeOf(row), kind: row.recurringKind, entry }, accountOf)
}
const typeOf = (row: HomeDueEntry): string => (row.flow === 'in' ? 'income' : row.transfer ? 'transfer' : 'expense')

function entryItem(row: HomeDueEntry, home: HomeLookups, entry: BudgetEntry | undefined): Made {
  const { today } = home
  const { id } = row
  const what = whatOf(row, home, entry)
  const amount = amountOf(row.currency === null ? '—' : estimateText(row.amount, row.currency, row.estimate), row.flow, row.estimate)
  // A date of a recurring entry that the reader may open.
  const own = row.kind === 'budget_entry' && id !== null && !row.household ? { ...ofEntry(id, lookups(home, entry)), id } : null
  const date = own !== null && row.occurrenceDate !== null ? { entryId: own.id, occurrenceDate: row.occurrenceDate } : null
  // Money in and a move come without theirs, until their recurring entry has been read.
  const account = row.accountId === null ? own?.account : home.accountOf(row.accountId)

  const actions: DueAction[] = []
  if (row.statement?.pay && id !== null) actions.push(payAction(id))
  if (row.kind === 'transaction' && id !== null) actions.push(openAction(id, row.day, today))
  if (date !== null) actions.push(...row.actions.map((action) => recordAction(action, date.entryId, date.occurrenceDate, ENTRY_TEST_IDS)))

  return {
    key: row.key,
    kind: SOURCES[row.kind],
    view: 'full',
    source: id === null ? undefined : `${row.kind}:${id}`,
    name: row.name,
    icon: what.icon,
    what: what.text,
    type: typeOf(row),
    date: shortDay(row.day, today),
    dateInFull: movedText(row.movedFrom ?? row.day, row.day),
    when: dueWhen(row.day, today),
    account,
    accountText: row.accountName ?? account?.name ?? null,
    // A bill's own account is one press away in Accounts; the card or the loan that is paid is what a person looks for.
    opensAccount: row.kind === 'statement' || row.kind === 'loan' ? id : null,
    autopay: row.settlement === 'autopay',
    tags: own?.tags ?? [],
    amount,
    notes: notesOf(row, today),
    actions,
    changeDate: date !== null && row.can_mark_paid ? { occurrenceDate: date.occurrenceDate, effectiveDate: row.day } : null,
    entryId: own?.id ?? null,
    entry: own?.entry,
    // Only the row that a payment of the card clears speaks for it.
    cardId: row.statement === null ? null : id,
    transaction: null,
    heldId: row.kind === 'transaction' && id !== null ? id : undefined,
    opens: id === null || row.household ? 'nothing' : row.kind === 'transaction' ? 'payment' : 'details',
    facts: [],
  }
}

function missedOf({ missed }: HomeDueMissed, home: HomeLookups, entry: BudgetEntry | undefined): Made {
  const { entry_type: type, recurring_kind: kind } = missed
  return { ...missedRowItem(missed, lookups(home, entry)), what: kindOf({ type, kind, entry }, home.accountOf).text, type, opensAccount: null, facts: [] }
}

function limitedOf(row: HomeDueLimited, { today }: HomeLookups): Made {
  return {
    key: row.key,
    kind: 'recurring',
    view: 'limited',
    name: row.name,
    icon: 'info',
    what: '',
    type: null,
    date: shortDay(row.day, today),
    dateInFull: null,
    when: dueWhen(row.day, today),
    account: undefined,
    accountText: row.accountName,
    autopay: false,
    tags: [],
    amount: amountOf(formatCurrency(row.amount, row.currency), row.flow),
    notes: [...overdueNote(row.overdue), row.household ? HOUSEHOLD : SHARED],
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

/**
 * A row of Home's "Due next" as the due row takes it (STU-997): `homeDueRows` made it, and this adds its words. What its
 * details say comes with them (homeDueDetails.ts), and `entry` once they have read it.
 */
export function homeDueItem(row: HomeDueRow, look: HomeLookups, entry?: BudgetEntry): HomeDueItem {
  const made = row.kind === 'missed' ? missedOf(row, look, entry) : row.kind === 'limited' ? limitedOf(row, look) : entryItem(row, look, entry)
  return { ...made, row, withRead: (read) => homeDueItem(row, look, read) }
}
