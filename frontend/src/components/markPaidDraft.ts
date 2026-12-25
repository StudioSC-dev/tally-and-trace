import { payFromRequestFields } from '@tally-trace/shared'
import type { RecurringAction } from '@tally-trace/shared'
import type { MarkPaidDraft } from '../store/outboxForms'
import type { CurrencyCode } from '../utils/currency'

/** What the dialog holds when it queues a background Mark paid or Post all due. */
export interface MarkPaidDraftInput {
  entryId: number
  name: string
  /** The occurrence being recorded (`YYYY-MM-DD`), or null for Post all due. */
  occurrenceDate: string | null
  action: RecurringAction | null
  day: string | null
  amount: string | null
  received: string
  /** The currency the typed amount is in: the chosen account's, or the entry's own account's. */
  chargeCurrency: CurrencyCode
  /** Pay from as the dialog stands: whether it is shown, the pick, the checkbox and the entry's own account. */
  payFrom: {
    shown: boolean
    pick: number | null
    makeEntryAccount: boolean
    entryAccountId: number | null | undefined
  }
  /** Whether it is sent with what the form showed (STU-993). */
  checked?: boolean
}

/**
 * The draft a queued Mark paid keeps for Edit after a refusal (STU-843). It carries `account_id` and
 * `make_entry_account` (false unless ticked) only while Pay from names another account, the same rule as the
 * request's fields, and always the currency the typed amount was in.
 */
export function buildMarkPaidDraft(input: MarkPaidDraftInput): MarkPaidDraft {
  const fields = payFromRequestFields(input.payFrom)
  return {
    entryId: input.entryId,
    name: input.name,
    occurrenceDate: input.occurrenceDate,
    action: input.action,
    day: input.day,
    amount: input.amount,
    received: input.received,
    charge_currency: input.chargeCurrency,
    ...(input.checked ? { checked: true } : {}),
    ...(fields.account_id === undefined
      ? {}
      : { account_id: fields.account_id, make_entry_account: fields.make_entry_account === true }),
  }
}
