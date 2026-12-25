// What each outbox form offers in its toasts: where View and Edit go, and how Undo is queued.
// A form missing here still saves in the background; its toasts offer Retry and Discard only.
import { HELD_PAYMENT_FORM } from '@tally-trace/shared'
import type { NewOutboxEntry, OutboxCompletion, OutboxEntry, RecurringAction, Transaction } from '@tally-trace/shared'
import type { CurrencyCode } from '../utils/currency'
import { newOutboxId } from './outbox'

export interface OutboxFormHandlers {
  /** The page that lists the saved row (View) and hosts the form (Edit, unless `editTarget` names another or it `isNewEntry`). */
  path: '/transactions' | '/allocations'
  /** The page Edit reopens the draft on, read from the draft, when it is not `path`. */
  editTarget?: (draft: unknown) => OutboxEditTarget | null
  /** The delete that undoes a create, or null when the create named no row. */
  undo?: (completion: OutboxCompletion) => NewOutboxEntry | null
  /** The success toast's first line, when it is not "Saved". */
  savedState?: string
}

/**
 * A page Edit can reopen a form on, other than the form's `path`: the account page a transaction was edited on, or Plans,
 * where a held payment was posted.
 */
export type OutboxEditTarget = { to: '/accounts/$accountId'; params: { accountId: string } } | { to: '/allocations' }

/** An account's page, as an edit target. */
export const accountTarget = (accountId: number): OutboxEditTarget => ({ to: '/accounts/$accountId', params: { accountId: String(accountId) } })

/**
 * The account page a transaction draft was saved from (STU-894), or null for a draft from the Transactions page. Both
 * pages save under the one `transaction` form, so a later save of a row from either page supersedes a failed one; the
 * draft's `openerAccountId` is what sends a refusal's Edit back to the account page, whichever side of a transfer it
 * was opened from.
 */
export function draftOpenerAccountId(draft: unknown): number | null {
  if (typeof draft !== 'object' || draft === null) return null
  const id = (draft as { openerAccountId?: unknown }).openerAccountId
  return typeof id === 'number' ? id : null
}

/** The account page a queued change was made on (its draft's, or its own for a Post or delete), or null for Transactions. */
export function entryOpenerAccountId(entry: OutboxEntry): number | null {
  return draftOpenerAccountId(entry.draft) ?? entry.openerAccountId ?? null
}

/**
 * Whether Edit reopens this entry in the app's own form (STU-990): a new transaction, repeating entry or installment
 * plan, which belong to no page. A change of a row reopens on the page it was made on. The one rule for it: the toast
 * and every opener of the form follow it, so one form, and only one, answers each Edit.
 */
export function isNewEntry(entry: OutboxEntry): boolean {
  return entry.targetId === undefined && (entry.form === 'transaction' || entry.form === INSTALLMENT_PLAN_FORM)
}

/** Tags a transaction save invalidates (as the mutations it replaces did). */
export const TRANSACTION_TAGS = ['Transaction', 'Balance', 'Allocation', 'Due']

/** Queues the delete of a transaction row (the Transactions page's Delete and the toast's Undo). */
export function transactionDelete(id: number, description: string): NewOutboxEntry {
  return {
    clientId: newOutboxId(),
    kind: 'delete',
    targetId: id,
    form: 'transaction',
    draft: null,
    label: `Deleting "${description}"…`,
    description,
    request: { method: 'DELETE', url: `transactions/${id}` },
    tags: TRANSACTION_TAGS,
  }
}

/** Tags a Due-card save invalidates (as Mark paid, Post all due and Pay card did). */
export const DUE_TAGS = ['BudgetEntry', 'Transaction', 'Account', 'Allocation', 'Due']

/** The outbox form of a recurring entry's Due-card action; its targetId is the entry id. */
export const DUE_ENTRY_FORM = 'due-entry' as const
/** The outbox form of a card payment from the Due card; its targetId is the card id. */
export const CARD_PAY_FORM = 'card-pay' as const

/** What Mark paid (or Post all due) was sent with: Edit on a refusal reopens the dialog with it. */
export interface MarkPaidDraft {
  entryId: number
  name: string
  /** The occurrence it recorded (`YYYY-MM-DD`), or null for Post all due. */
  occurrenceDate: string | null
  /** The action that opened the dialog. */
  action: RecurringAction | null
  /** The typed day, amount and received amount; null where the dialog's default was kept. */
  day: string | null
  amount: string | null
  received: string
  /** Pay from (STU-843): the account picked for this one occurrence. Absent when none was picked or Pay from was hidden. */
  account_id?: number
  /** Present with `account_id`: whether "Also pay future occurrences from this account" was ticked. */
  make_entry_account?: boolean
  /** The currency the typed amount was in, so a restore never carries it to another currency. */
  charge_currency?: CurrencyCode
  /** Whether it was sent with what the form showed (STU-993): then it is never sent again without. */
  checked?: boolean
}

/** What a card payment was sent with: Edit on a refusal reopens Pay with it. */
export interface CardPayDraft {
  cardId: number
  amount: string
  payerId: number
  paymentDate: string
  /** The amount sent, in the payer's currency, when it differs from the card's (`amount` is then the card's). */
  sent?: string
  /** Whether the amount was the full one: it then follows what is owed (STU-993). */
  full?: boolean
  /** Whether it was sent with its row's marker (STU-993): then it is never sent again without. */
  checked?: boolean
}

/** What posting a held payment on Plans was sent with (STU-993): Edit reopens its action dialog with it. */
export interface HeldPaymentDraft {
  /** The payment as it was when posted, which the dialog shows until it is read again. */
  transaction: Transaction
  /** The posting form as typed; null for one that needed no figure. */
  posting: { amount: string; received: string; postedOn: string } | null
  /** Whether it was sent with its row's marker: then it is never sent again without. */
  checked?: boolean
}

/**
 * Queues a Due-card POST (Mark paid, Post all due, Pay card): sent with its own client id as the
 * idempotency key, so Retry after an unknown outcome cannot record it twice. `draft` is the
 * dialog's input, for Edit after a refusal. `onlyAdvances`: the form said the occurrence is already
 * recorded, so an answer that says the same is no news.
 */
export function dueAction(
  form: typeof DUE_ENTRY_FORM | typeof CARD_PAY_FORM,
  targetId: number,
  label: string,
  description: string,
  url: string,
  draft: MarkPaidDraft | CardPayDraft,
  body?: unknown,
  { onlyAdvances = false }: Pick<OutboxEntry, 'onlyAdvances'> = {},
): NewOutboxEntry {
  const clientId = newOutboxId()
  return {
    clientId,
    kind: 'due-action',
    targetId,
    form,
    draft,
    label,
    description,
    request: body === undefined ? { method: 'POST', url } : { method: 'POST', url, body },
    idempotencyKey: clientId,
    tags: DUE_TAGS,
    ...(onlyAdvances ? { onlyAdvances } : {}),
  }
}

/**
 * The outbox form of a card installment saved as a plan only (buy now, pay later, STU-805): one
 * `POST /budget-entries/` and no transaction, so its success offers no View or Undo of a
 * transaction row. Edit reopens Add transaction with the draft (`isNewEntry`).
 */
export const INSTALLMENT_PLAN_FORM = 'installment-plan' as const

/**
 * Tags a plan save invalidates (as `createBudgetEntry` does): the card's Installments tab and
 * credit figures read `BudgetEntry`, the Due card `Due`.
 */
export const INSTALLMENT_PLAN_TAGS = ['BudgetEntry', 'Transaction', 'Allocation', 'Due']

export const OUTBOX_FORMS: Record<string, OutboxFormHandlers> = {
  // A change from either page: Edit reopens a draft saved on an account page there, and any other on Transactions.
  transaction: {
    path: '/transactions',
    editTarget: (draft) => {
      const accountId = draftOpenerAccountId(draft)
      return accountId === null ? null : accountTarget(accountId)
    },
    undo: (completion) =>
      completion.serverId === undefined ? null : transactionDelete(completion.serverId, completion.description),
  },
  // The due list's dialogs: Edit reopens them in Plans, on the Recurring tab (DueAndOverdueSection).
  [DUE_ENTRY_FORM]: { path: '/allocations' },
  [CARD_PAY_FORM]: { path: '/allocations' },
  // A held payment posted there: View shows the transaction it is, on Activity, and Edit its dialog in Plans.
  [HELD_PAYMENT_FORM]: { path: '/transactions', editTarget: () => ({ to: '/allocations' }) },
  [INSTALLMENT_PLAN_FORM]: {
    path: '/transactions',
    savedState: 'Installment plan saved',
  },
}
