// Whether one press on Mark paid is enough (STU-1020). The one place that decides it, for Home and for Plans: it comes
// with the windows that a due row opens (useDueActions.tsx).
import {
  billVaries,
  confirmationFields,
  confirmedOccurrence,
  defaultMarkPaidDay,
  effectiveDay,
  firstWalkedOccurrence,
  markPaidWireDate,
} from '@tally-trace/shared'
import type { Account, BudgetEntry, BudgetEntryMaterializeInput, EntryOccurrences } from '@tally-trace/shared'
import type { CurrencyCode } from '../../utils/currency'

/** What a row shows for its one payment: the day it is due and an amount that is no estimate. */
export interface RowShows {
  day: string
  amount: number
  currency: CurrencyCode
}

/** The bill, its dates and its account as they are now. */
export interface FreshBill {
  entry: BudgetEntry
  listing: EntryOccurrences
  /** Null for a bill without one. */
  account: Account | null
}

const sameMoney = (a: number, b: number): boolean => Math.round(a * 100) === Math.round(b * 100)

/**
 * What the untouched form would send for the date, or null when that isn't certain, and the form has to ask: only for a
 * fixed bill on an account of its own currency that this person may pay from, whose next date it is and the only one
 * owed, never moved, with nothing recorded or planned for it on any account, and still at the day and the amount that the
 * row showed.
 */
export function onePressPayment(occurrenceDate: string, shown: RowShows | undefined, { entry, listing, account }: FreshBill): BudgetEntryMaterializeInput | null {
  if (shown === undefined || entry.view === 'limited' || account === null) return null
  if (entry.entry_type !== 'expense' || entry.transfer_to_account_id != null || entry.kind !== 'cash' || billVaries(entry)) return null
  if (!entry.permissions.can_edit || !account.permissions.can_add_transactions || entry.account_id !== account.id) return null
  if (entry.currency !== account.currency) return null

  const { occurrences, due_unposted: owed, oldest_unrecorded: oldest } = listing
  const occurrence = occurrences[0]
  if (occurrence?.occurrence_date !== occurrenceDate || firstWalkedOccurrence(entry) !== occurrenceDate) return null
  if (occurrence.skipped_before !== 0 || (occurrence.omitted_before ?? 0) !== 0 || (oldest != null && oldest !== occurrenceDate)) return null
  if (owed !== (occurrence.due ? 1 : 0) || occurrence.linked !== null || occurrence.held_elsewhere) return null
  const day = effectiveDay(occurrenceDate, occurrence.effective_date)
  if (day !== occurrenceDate) return null

  const confirmed = confirmedOccurrence({ entry, occurrence, occurrences, held: [] })
  if (shown.day !== day || shown.currency !== entry.currency || !sameMoney(shown.amount, confirmed.amount)) return null
  return {
    occurrence_date: markPaidWireDate(occurrenceDate),
    transaction_date: markPaidWireDate(defaultMarkPaidDay({ kind: entry.kind, occurrenceDate, effectiveDate: occurrence.effective_date, today: listing.today })),
    ...confirmationFields(confirmed, null),
  }
}
