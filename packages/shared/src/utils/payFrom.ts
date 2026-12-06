import type { BudgetEntry, BudgetEntryMaterializeInput, BudgetEntryType, EntryOccurrence } from '../types/api'
import type { CurrencyCode } from './currency'

/**
 * Mark paid's "Pay from" (STU-843): which entries offer it, which fields the request carries,
 * and what a refused background save restores when it reopens.
 */

/**
 * Whether Mark paid shows Pay from: the caller is the entry's creator (`view` "full"), the entry is
 * an expense and not a recurring transfer, it is not capped by a count, and the selected occurrence
 * has no linked row. An expense that ends on a calendar date is eligible.
 */
export function payFromShown(args: {
  view: BudgetEntry['view'] | undefined
  entry_type: BudgetEntryType | undefined
  transfer_to_account_id?: number | null | undefined
  capped: boolean
  occurrence: Pick<EntryOccurrence, 'linked'> | null | undefined
}): boolean {
  return (
    args.view === 'full' &&
    args.entry_type === 'expense' &&
    (args.transfer_to_account_id ?? null) === null &&
    !args.capped &&
    args.occurrence != null &&
    args.occurrence.linked === null
  )
}

/**
 * The Pay from fields of a Mark paid request. Hidden, unpicked, or the entry's own account sends
 * neither field; `make_entry_account` goes only with a different account and a ticked checkbox.
 */
export function payFromRequestFields(args: {
  shown: boolean
  pick: number | null | undefined
  entryAccountId: number | null | undefined
  makeEntryAccount: boolean
}): Pick<BudgetEntryMaterializeInput, 'account_id' | 'make_entry_account'> {
  if (!args.shown || args.pick == null || args.pick === args.entryAccountId) return {}
  return args.makeEntryAccount ? { account_id: args.pick, make_entry_account: true } : { account_id: args.pick }
}

/** What a queued Mark paid draft remembers of the dialog (a subset of the frontend's draft). */
export interface PayFromDraftInput {
  /** The occurrence it recorded (`YYYY-MM-DD`), or null for Post all due. */
  occurrenceDate: string | null
  /** The typed payment day; null where the default was kept. */
  day: string | null
  /** The typed amount; null where the default was kept. */
  amount: string | null
  account_id?: number
  make_entry_account?: boolean
  /** The currency the typed amount was in. Absent from a draft saved before Pay from. */
  charge_currency?: CurrencyCode
}

/** What the dialog starts from when it reopens on a refused save. */
export interface PayFromRestored {
  occurrenceDate: string | null
  day: string | null
  amount: string | null
  /** The restored Pay from pick, or null for the entry's own account. */
  pick: number | null
  makeEntryAccount: boolean
}

/**
 * What a refused Mark paid draft restores, given the listing as it is now.
 *
 * A draft saved without a Pay from pick restores as it always did.
 * A Pay from draft restores its occurrence, date, amount, pick and checkbox only while the
 * occurrence is still listed and unlinked, and the account is still offered and not now the
 * entry's own. Otherwise the pick and checkbox drop; a listed occurrence stays selected, and a
 * typed amount survives only when the account it now charges has the draft's `charge_currency`.
 * An occurrence no longer listed restores nothing of the draft's, so nothing of it carries to
 * another occurrence.
 */
export function restoreMarkPaidDraft(args: {
  draft: PayFromDraftInput
  occurrences: readonly Pick<EntryOccurrence, 'occurrence_date' | 'linked'>[]
  /** Ids of the accounts the Pay from picker offers. */
  offeredAccountIds: readonly number[]
  entryAccountId: number | null | undefined
  /** The currency of each known account, by id (the entry's account and any picked one). */
  currencies: ReadonlyMap<number, CurrencyCode>
}): PayFromRestored {
  const { draft } = args
  const asSaved: PayFromRestored = {
    occurrenceDate: draft.occurrenceDate,
    day: draft.day,
    amount: draft.amount,
    pick: null,
    makeEntryAccount: false,
  }
  // Only a draft saved with a pick carries `account_id`; one that never had a pick restores as it always did.
  if (draft.account_id === undefined) return asSaved

  const occurrence = draft.occurrenceDate === null ? undefined : args.occurrences.find((o) => o.occurrence_date === draft.occurrenceDate)
  if (occurrence === undefined) return { occurrenceDate: null, day: null, amount: null, pick: null, makeEntryAccount: false }

  const amountFor = (accountId: number | null | undefined): string | null => {
    if (draft.amount === null || draft.charge_currency === undefined || accountId == null) return null
    return args.currencies.get(accountId) === draft.charge_currency ? draft.amount : null
  }

  // A pick that is now the entry's own account (the entry moved to it) restores as the entry's account, unticked.
  const offered =
    occurrence.linked === null && draft.account_id !== args.entryAccountId && args.offeredAccountIds.includes(draft.account_id)
  if (offered) {
    return {
      occurrenceDate: draft.occurrenceDate,
      day: draft.day,
      amount: amountFor(draft.account_id),
      pick: draft.account_id,
      makeEntryAccount: draft.make_entry_account === true,
    }
  }
  return { occurrenceDate: draft.occurrenceDate, day: draft.day, amount: amountFor(args.entryAccountId), pick: null, makeEntryAccount: false }
}
