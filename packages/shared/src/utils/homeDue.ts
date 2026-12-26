import type {
  CardStatementDue,
  DueLists,
  Estimate,
  LimitedEvent,
  Payable,
  PlanKind,
  RecurringKind,
  Settlement,
  UpcomingItem,
} from '../types/api'
import { isLimitedEvent } from '../types/api'
import type { CurrencyCode } from './currency'
import { day, entryMissed, estimateOf, missedRow } from './dueParts'
import type { DueMissedRow } from './dueSection'
import { type RecurringAction, recurringActionsFor } from './recurringActions'
import { upcomingItemAmount } from './records'
import { statusFromDate } from './transactionList'
import { fullCardChargeKeys, isOtherUpcoming } from './upcoming'

/** Which way a row's money goes: out, in, or between accounts of your own. Null when it moves none of yours. */
export type HomeDueFlow = 'out' | 'in' | 'move' | null

/** What a statement's row says beside its amount: only the row for everything the card has closed says any of it. */
export interface HomeStatementNotes {
  /** Earlier closed statements in the same row. */
  earlier: number
  /** Something recorded is owed, so it can be paid. */
  pay: boolean
  /** Installment months on closed statements that are not posted yet. */
  unposted: number
  /** Its amount has charges on the card that are not recorded yet. */
  unrecorded: boolean
  /** Some foreign charge has no exchange rate, so the amount may be low. */
  incomplete: boolean
}

interface HomeRowBase {
  /** Its own, which holds from one read to the next. */
  key: string
  /** The real day it is due, by which it is sorted: `YYYY-MM-DD`. */
  day: string
  name: string
}

/** A row that the reader sees in full. */
export interface HomeDueEntry extends HomeRowBase {
  kind: Payable['source']
  /** The entry's, transaction's, card's or loan's id. Null for a payment into a loan the reader can't open. */
  id: number | null
  flow: HomeDueFlow
  /** Your household's bill on an account that isn't in your cash. */
  household: boolean
  overdue: boolean
  /** The scheduled day, when it was moved to `day`. */
  movedFrom: string | null
  /** An entry's occurrence, as its payment names it. */
  occurrenceDate: string | null
  /** Null when it has no exchange rate: `estimate` has the figure then. */
  amount: number | null
  currency: CurrencyCode | null
  estimate: Partial<Estimate>
  accountId: number | null
  accountName: string | null
  overflowName: string | null
  /** It goes to an account, a card or a loan, not to a shop or a person. */
  transfer: boolean
  /** The entry's derived kind; null for one of another source, for income and for a transfer. */
  recurringKind: RecurringKind | null
  settlement: Settlement | null
  can_mark_paid: boolean
  actions: RecurringAction[]
  /** A transaction that is still to be posted: Pending once its day has come, and Planned before it. */
  status: 'pending' | 'planned' | null
  statement: HomeStatementNotes | null
}

export interface HomeDueMissed extends HomeRowBase {
  kind: 'missed'
  missed: DueMissedRow
}

/** Someone else's item, of which only this much may be seen. */
export interface HomeDueLimited extends HomeRowBase {
  kind: 'limited'
  overdue: boolean
  flow: HomeDueFlow
  household: boolean
  amount: number
  currency: CurrencyCode
  accountName: string | null
}

export type HomeDueRow = HomeDueEntry | HomeDueMissed | HomeDueLimited

export interface HomeDue {
  rows: HomeDueRow[]
  /** There was a subscription, which only Plans lists. */
  subscriptions: boolean
}

const centavos = (value: number): number => Math.round(value * 100)

type HomeDueSource = Pick<DueLists, 'payables' | 'upcoming_this_month' | 'missed' | 'card_charges' | 'card_statements_due' | 'auto_post_scheduled'>
type FullItem = Payable | UpcomingItem

const isSubscription = (row: { kind?: string | null; plan_kind?: PlanKind | null }): boolean =>
  row.plan_kind === 'subscription' || row.kind === 'subscription'

const realDay = (row: FullItem): string => day(row.original_date ?? row.due_date)

/** What makes two rows the same one; null for a row with no id, which is the same as no other. */
function sameness(row: FullItem): string | null {
  if (row.source_id === null) return null
  const id = `${row.source}:${row.source_id}`
  switch (row.source) {
    // A transaction has one date.
    case 'transaction':
      return id
    case 'loan':
      return `${id}:${row.loan_due_date === undefined ? realDay(row) : day(row.loan_due_date)}`
    case 'budget_entry':
      return `${id}:${row.occurrence_date === undefined ? realDay(row) : day(row.occurrence_date)}`
    case 'statement':
      return 'statement_close' in row && row.statement_close !== undefined ? `${id}:closed ${day(row.statement_close)}` : `${id}:${realDay(row)}`
  }
}

function homeEntry(row: FullItem, key: string, flow: HomeDueFlow, transfer: boolean, today: string): HomeDueEntry {
  const due = realDay(row)
  const scheduled = row.source === 'loan' ? row.loan_due_date : row.source === 'budget_entry' ? row.occurrence_date : undefined
  const household = 'household_occurrence' in row && row.household_occurrence === true
  const can = row.source === 'budget_entry' && row.source_id !== null && !household && row.can_mark_paid === true
  const payable = 'account_name' in row ? row : null
  return {
    kind: row.source,
    key,
    day: due,
    name: row.name,
    id: row.source_id,
    flow: household ? null : flow,
    household,
    overdue: row.overdue === true,
    movedFrom: scheduled !== undefined && day(scheduled) !== due ? day(scheduled) : null,
    occurrenceDate: row.source === 'budget_entry' ? (row.occurrence_date === undefined ? due : day(row.occurrence_date)) : null,
    amount: row.unconverted === true ? null : row.amount,
    currency: row.currency ?? null,
    estimate: estimateOf(row),
    accountId: payable?.account_id ?? null,
    accountName: payable?.account_name ?? null,
    overflowName: payable?.overflow_account_name ?? null,
    transfer,
    recurringKind: row.kind ?? null,
    settlement: row.settlement ?? null,
    can_mark_paid: can,
    actions: recurringActionsFor({ kind: row.kind ?? null, entry_type: flow === 'in' ? 'income' : null, can_mark_paid: can }),
    status: row.source === 'transaction' ? (statusFromDate(row.due_date, false, today) === 'planned' ? 'planned' : 'pending') : null,
    statement: null,
  }
}

function homeLimited(row: LimitedEvent): HomeDueLimited {
  return {
    kind: 'limited',
    key: `limited:${row.public_id}`,
    day: day(row.original_date ?? row.date),
    name: row.display_name,
    overdue: row.overdue,
    flow: row.kind === 'household' ? null : upcomingItemAmount(row).direction === 'in' ? 'in' : 'out',
    household: row.kind === 'household',
    amount: row.face_amount,
    currency: row.currency,
    accountName: row.account?.name ?? null,
  }
}

/** The estimate of several rows added up: what it was made from only where they all have that in one currency and at one rate. */
function sumOfEstimates(rows: readonly Payable[]): Partial<Estimate> {
  const [first] = rows
  if (first === undefined || !rows.some((row) => row.estimated === true)) return {}
  const alike = rows.every((row) => row.original_amount != null && row.original_currency === first.original_currency && row.rate === first.rate)
  return alike ? { ...estimateOf(first), original_amount: rows.reduce((sum, row) => sum + centavos(row.original_amount ?? 0), 0) / 100 } : { estimated: true }
}

/** The rows of a card's statements: one for everything closed up to its row in `card_statements_due`, in the first row's place. */
function closedStatements(first: Payable, rows: readonly Payable[], card: CardStatementDue, today: string): HomeDueEntry {
  const total = rows.reduce((sum, row) => sum + centavos(row.amount), 0)
  const estimate = sumOfEstimates(rows)
  const comparable = estimate.estimated !== true && first.currency === card.currency
  return {
    ...homeEntry(first, `statement:${card.account_id}`, 'out', false, today),
    day: rows.map(realDay).reduce((a, b) => (b < a ? b : a)),
    overdue: rows.some((row) => row.overdue === true),
    amount: total / 100,
    estimate,
    statement: {
      earlier: Math.max(0, card.statement_count - 1),
      pay: card.clear_through > 0,
      unposted: card.unposted_installments,
      unrecorded: card.unposted_installments === 0 && comparable && total > centavos(card.clear_through),
      incomplete: card.incomplete,
    },
  }
}

/**
 * Home's "Due next" (STU-997): the next 30 days and what is overdue, once each, from the snapshot alone, by day. A row in
 * both `payables` and `upcoming_this_month` is the one from `payables`, whose amounts are shown as they are sent. What
 * the server leaves to the payables or the card charges is not looked for anywhere else. Subscriptions and the missed
 * months of card installments are Plans' to list, and a charge on a card stays in Card charges.
 */
export function homeDueRows(snapshot: HomeDueSource, today: string): HomeDue {
  const rows: HomeDueRow[] = []
  const keys = new Set<string>()
  let subscriptions = false
  /** A row with no id has a place of its own for a key. */
  const add = (key: string | null, place: string, make: (key: string) => HomeDueRow) => {
    if (key !== null && keys.has(key)) return
    const row = make(key ?? place)
    keys.add(row.key)
    rows.push(row)
  }

  const missed = entryMissed(snapshot).flatMap((m) => {
    const row = missedRow(snapshot, m)
    if (row === null || m.plan_kind === 'installment') return []
    if (isSubscription({ plan_kind: m.plan_kind, kind: m.kind })) {
      subscriptions = true
      return []
    }
    return [{ row, from: day(m.oldest) }]
  })
  const missedFrom = new Map(missed.map(({ row, from }) => [row.entryId, from]))
  const replaced = (row: FullItem): boolean => {
    if (row.source !== 'budget_entry' || row.source_id === null) return false
    const from = missedFrom.get(row.source_id)
    return from !== undefined && realDay(row) < today && day(row.occurrence_date ?? realDay(row)) >= from
  }
  /** Whether the row is Plans' alone, or a missed row stands for it. */
  const leftOut = (row: FullItem): boolean => {
    if (isSubscription(row)) subscriptions = true
    return isSubscription(row) || replaced(row)
  }

  // A planned payment among the payables doesn't say whether it is a transfer; its upcoming row does.
  const transfers = new Set(
    snapshot.upcoming_this_month.flatMap((row) => (isLimitedEvent(row) || row.entry_type !== 'transfer' ? [] : [sameness(row)])),
  )
  const isTransfer = (row: Payable): boolean => row.source_id === null || (row.source === 'budget_entry' && row.kind === null) || transfers.has(sameness(row))

  // Two currencies can't be added up, so only the first one's statements are joined.
  const closed = new Map<number, Payable[]>()
  const cards = new Map(snapshot.card_statements_due.map((card) => [card.account_id, card]))
  for (const row of snapshot.payables) {
    if (isLimitedEvent(row) || row.source !== 'statement' || row.source_id === null || row.statement_close === undefined) continue
    const card = cards.get(row.source_id)
    if (card === undefined || day(row.statement_close) > day(card.close_date)) continue
    const own = closed.get(card.account_id)
    if (own === undefined) closed.set(card.account_id, [row])
    else if (own[0]?.currency === row.currency) own.push(row)
  }

  snapshot.payables.forEach((row, index) => {
    if (isLimitedEvent(row)) return add(`limited:${row.public_id}`, '', () => homeLimited(row))
    if (leftOut(row)) return
    const card = row.source_id === null || row.source !== 'statement' ? undefined : cards.get(row.source_id)
    const joined = card === undefined ? undefined : closed.get(card.account_id)
    if (card !== undefined && joined?.includes(row)) return add(`statement:${card.account_id}`, '', () => closedStatements(row, joined, card, today))
    add(sameness(row), `payables:${index}`, (key) => homeEntry(row, key, 'out', isTransfer(row), today))
  })
  const first = rows.length

  const onCard = fullCardChargeKeys(snapshot.card_charges)
  const isOther = isOtherUpcoming(onCard)
  snapshot.upcoming_this_month.forEach((row, index) => {
    if (isLimitedEvent(row)) {
      if (isOther(row)) add(`limited:${row.public_id}`, '', () => homeLimited(row))
      return
    }
    if (leftOut(row) || onCard.has(`${row.source}:${row.source_id}`)) return
    const flow: HomeDueFlow = row.entry_type === 'transfer' ? 'move' : upcomingItemAmount(row).direction === 'in' ? 'in' : 'out'
    const listed =
      row.unconverted === true ||
      (row.source_id !== null &&
        (row.household_occurrence === true || flow === 'in' || (flow === 'move' && (row.source === 'budget_entry' || row.source === 'transaction'))))
    if (listed) add(sameness(row), `upcoming:${index}`, (key) => homeEntry(row, key, flow, row.entry_type === 'transfer', today))
  })
  for (const { row } of missed) add(row.key, '', () => ({ kind: 'missed', key: row.key, day: row.oldestEffective, name: row.name, missed: row }))

  const order = rows.map((row, at) => ({ row, at }))
  order.sort((a, b) => a.row.day.localeCompare(b.row.day) || Number(a.at >= first) - Number(b.at >= first) || a.at - b.at)
  return { rows: order.map(({ row }) => row), subscriptions }
}
