import { entryCreditWarning, firstWalkedOccurrence, formatCadenceLabel, formatEntryDate, formatScheduleLabel, recurringActionsFor, settlementLabel, shortDay } from '@tally-trace/shared'
import type { Account, BudgetEntry, CardCredit, FullBudgetEntry, KindGroupKey, LimitedBudgetEntry, RecurringAction, RecurringSortKey, SharedFullBudgetEntry, TagRef } from '@tally-trace/shared'
import { amountClass, formatAmount } from '../../utils/amount'
import { createdByLabel, isSharedAccount } from '../../utils/createdBy'
import { entryFacts } from '../due/dueItemFacts'
import { dueWhen, kindOf, overdueNote, recordAction, reviewAction } from '../due/dueItemParts'
import type { DueItem, DueNote } from '../due/dueItem'

/** The pages a group is on, and whether its archive is unfolded. */
export interface GroupState {
  page: number
  archivedOpen: boolean
  archivedPage: number
}
export const FIRST_PAGES: GroupState = { page: 1, archivedOpen: false, archivedPage: 1 }

export type GroupStates = Partial<Record<KindGroupKey, GroupState>>

/** What the tab keeps of the list while another tab is open. Its filters are in the address. */
export interface RecurringPlace {
  sort: RecurringSortKey
  groups: GroupStates
}
export const FIRST_PLACE: RecurringPlace = { sort: 'due', groups: {} }

/** What the recurring list's rows are read with. */
export interface RecurringLookups {
  /** The Manila day. */
  today: string
  accountOf: (id: number) => Account | undefined
  categoryOf: (id: number) => string | undefined
  /** The name of the budget an entry is paid out of. */
  envelopeOf: (id: number) => string | undefined
  creditOf: (cardId: number) => CardCredit | undefined
  /** The person looking, as the server names a record's creator. */
  viewer: string | null
}

const TEST_IDS: Record<RecurringAction, string> = {
  mark_paid: 'entry-mark-paid-button',
  mark_received: 'entry-mark-received-button',
  charged: 'entry-charged-button',
  posted: 'entry-posted-button',
}

const muted = (id: string, text: string | null | undefined, testId?: string): DueNote[] =>
  text ? [{ id, text, tone: 'muted', ...(testId ? { testId } : {}) }] : []

const pair = (label: string, value: string | null | undefined): DueItem['facts'] => (value ? [[label, value]] : [])

/** Whether a card installment's months are recorded by themselves: on, off since its review, or waiting for one. */
function autoPostNote(entry: FullBudgetEntry | SharedFullBudgetEntry): DueNote {
  const shown = { id: 'auto-post', dot: true, testId: 'installment-auto-post-state' } as const
  if (entry.auto_post_enabled) return { ...shown, text: 'Auto-post on', tone: 'ok', state: 'on' }
  if (entry.installment_reviewed) return { ...shown, text: 'Auto-post off', tone: 'muted', state: 'off' }
  return { ...shown, text: 'Not reviewed', tone: 'warn', state: 'unreviewed' }
}

const shared = (entry: BudgetEntry): { tags: readonly TagRef[]; source: string; cardId: null; transaction: null } => ({
  tags: entry.tags,
  source: `budget_entry:${entry.id}`,
  cardId: null,
  transaction: null,
})

export const recurringKey = (entry: BudgetEntry): string => `entry:${entry.id}`

/** Someone else's entry on a shared account: only this much of it may be seen, and it opens nothing. */
function limitedItem(entry: LimitedBudgetEntry, look: RecurringLookups): DueItem {
  const income = entry.entry_type === 'income'
  const day = entry.next_occurrence.slice(0, 10)
  return {
    ...shared(entry),
    key: recurringKey(entry),
    kind: 'entry',
    view: 'limited',
    name: entry.display_name ?? 'Recurring entry',
    icon: income ? 'down' : 'receipt',
    date: shortDay(day, look.today),
    dateInFull: formatEntryDate(day),
    when: null,
    account: entry.account?.id == null ? undefined : look.accountOf(entry.account.id),
    accountText: entry.account?.name ?? null,
    autopay: false,
    amount: { text: formatAmount(income ? 'in' : 'out', entry.amount, entry.currency), className: amountClass(income ? 'in' : 'out') },
    notes: [
      ...muted('type', income ? 'Recurring income' : 'Recurring expense'),
      ...muted('cadence', formatCadenceLabel(entry.cadence)),
      ...muted('to', entry.counterpart && `Transfer to ${entry.counterpart.name}`),
      ...muted('category', entry.category_name),
      ...muted('ends', entry.end_date && `Ends ${formatEntryDate(entry.end_date)}`),
      ...muted('by', createdByLabel(entry.created_by, look.viewer, true), 'created-by'),
    ],
    actions: [],
    changeDate: null,
    entryId: entry.id,
    entry,
    opens: 'nothing',
    facts: [],
  }
}

/**
 * A recurring entry as a row of the list (STU-993): the due row's parts, with the entry's next date. What its row has no
 * room for is in its details, and for one that opens nothing under its name.
 */
export function recurringItem(entry: BudgetEntry, look: RecurringLookups): DueItem {
  if (entry.view === 'limited') return limitedItem(entry, look)
  // The stored date need not be one of the entry's days (days 1 and 15 from the 26th). The server records the first that is.
  const day = firstWalkedOccurrence(entry)
  const account = entry.account_id === undefined ? undefined : look.accountOf(entry.account_id)
  const into = entry.transfer_to_account_id == null ? undefined : look.accountOf(entry.transfer_to_account_id)
  const income = entry.entry_type === 'income'
  const type = entry.transfer_to_account_id != null ? 'transfer' : entry.entry_type
  const kind = entry.kind ?? null
  const what = kindOf({ type, kind, planKind: entry.kind === 'cash' && entry.billing_kind === 'subscription' && entry.end_mode === 'indefinite' ? 'subscription' : null, entry }, look.accountOf)

  // The server counts the payments left down, so all of them are those left and those made.
  const capped = entry.end_mode === 'after_occurrences'
  const left = capped ? (entry.max_occurrences ?? 0) : null
  const made = entry.occurrences_paid ?? 0
  const all = made + (left ?? 0)
  const done = left === 0
  const ended = day === null && !done
  const next = entry.is_active && !done ? day : null
  const runs = next !== null

  const canEdit = entry.permissions.can_edit
  const reviewed = entry.auto_post_enabled === true || entry.installment_reviewed === true
  const autoPosts = entry.kind === 'installment' && runs
  const actions = next === null ? [] : recurringActionsFor({ ...entry, can_mark_paid: entry.permissions.can_post }).map((action) => recordAction(action, entry.id, next, TEST_IDS))
  const warning =
    entry.is_active && (entry.kind === 'subscription' || entry.kind === 'bill') && entry.account_id !== undefined
      ? entryCreditWarning(look.creditOf(entry.account_id)?.checks ?? [], entry.id)
      : null

  const by = createdByLabel(entry.created_by, look.viewer, isSharedAccount(account) || isSharedAccount(into))
  const category = entry.view === 'shared_full' ? entry.category_name : entry.category_id != null ? look.categoryOf(entry.category_id) : null
  const envelope = entry.view === 'full' && entry.allocation_id != null ? look.envelopeOf(entry.allocation_id) : null
  const ends = entry.end_mode === 'on_date' && entry.end_date ? formatEntryDate(entry.end_date) : null
  const payments = capped && all > 0 ? (made > 0 ? `Payment ${made} of ${all}` : `${all} payment${all === 1 ? '' : 's'} planned`) : null
  const reminder = entry.lead_time_days > 0 ? `${entry.lead_time_days} day${entry.lead_time_days === 1 ? '' : 's'} ahead` : null
  const accountText = into === undefined ? (account?.name ?? null) : `${account?.name ?? 'Source'} to ${into.name}`
  const sign = income ? 'in' : 'out'
  const amount = formatAmount(sign, entry.amount, entry.currency)
  const nextAmount = entry.next_occurrence_amount

  return {
    ...shared(entry),
    key: recurringKey(entry),
    kind: 'entry',
    view: entry.view,
    plan: kind ?? undefined,
    name: entry.name,
    icon: what.icon,
    date: day === null ? null : shortDay(day, look.today),
    dateInFull: day === null ? null : formatEntryDate(day),
    when: next === null ? null : dueWhen(next, look.today),
    account,
    accountText,
    autopay: entry.settlement === 'autopay',
    amount: { text: amount, className: amountClass(sign) },
    notes: [
      ...overdueNote(next !== null && next < look.today),
      ...(done ? [{ id: 'paid', text: 'Fully paid', tone: 'ok', dot: true, testId: 'installment-paid' } as const] : []),
      ...(ended ? [{ id: 'ended', text: 'No date left', tone: 'muted', dot: true, testId: 'ended-badge' } as const] : []),
      ...(entry.is_active ? [] : [{ id: 'paused', text: 'Paused', tone: 'muted', dot: true, testId: 'paused-badge' } as const]),
      ...(autoPosts ? [autoPostNote(entry)] : []),
      ...muted('left', left !== null && left > 0 ? `${left} left` : null),
      ...muted('by', by, 'created-by'),
      ...(canEdit
        ? []
        : [
            ...muted('cadence', formatScheduleLabel(entry.cadence, entry)),
            ...muted('settled', settlementLabel(entry.settlement)),
            ...muted('category', category),
            ...muted('reminder', reminder && `Reminder ${reminder}`),
            ...muted('ends', ends ? `Ends ${ends}` : payments),
            ...muted('about', entry.description),
          ]),
    ],
    creditWarning: warning ?? undefined,
    actions: [
      ...(autoPosts && canEdit && !reviewed ? [reviewAction(entry.id, 'installment-review')] : []),
      ...actions,
    ],
    // The form asks the server for the day it stands on now: the list has only the scheduled one.
    changeDate: next !== null && canEdit && entry.permissions.can_post ? { occurrenceDate: next } : null,
    entryId: entry.id,
    entry,
    opens: canEdit ? 'details' : 'nothing',
    facts: [
      ...entryFacts({ amount, due: day === null ? null : formatEntryDate(day), what: what.text, type, kind, entry, accountText }, look),
      ...pair('Next payment', nextAmount != null && nextAmount !== entry.amount ? formatAmount(sign, nextAmount, entry.currency) : null),
      ...pair('Ends', ends),
      ...pair('Payments', payments),
      ...pair('Envelope', envelope),
      ...pair('Reminder', reminder),
      ...pair('Added', by),
      ...pair('Description', entry.description),
    ],
  }
}

/** Whether its row's one own act is Delete: the person may remove it and not change it, so no form offers that. */
export const onlyDeletes = (entry: BudgetEntry): boolean => entry.permissions.can_delete && (entry.view === 'limited' || !entry.permissions.can_edit)

