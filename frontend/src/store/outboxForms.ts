// What each outbox form offers in its toasts: where View and Edit go, and how Undo is queued.
// A form missing here still saves in the background; its toasts offer Retry and Discard only.
import { pendingTargets } from '@tally-trace/shared'
import type { NewOutboxEntry, OutboxCompletion, OutboxKind, OutboxState, RecurringAction } from '@tally-trace/shared'
import type { CurrencyCode } from '../utils/currency'
import { newOutboxId } from './outbox'

export interface OutboxFormHandlers {
  /** The page that lists the saved row (View) and hosts the form (Edit, unless `editTarget` names another). */
  path: '/transactions'
  /** The page Edit reopens the draft on, read from the draft, when it is not `path`. */
  editTarget?: (draft: unknown) => OutboxEditTarget | null
  /** The form View's highlight is for on `path`, when the listed row is known there under another form. */
  viewForm?: string
  /** The delete that undoes a create, or null when the create named no row. */
  undo?: (completion: OutboxCompletion) => NewOutboxEntry | null
  /** The success toast's text, when it is not `Saved "<description>"`. */
  savedMessage?: (completion: OutboxCompletion) => string
}

/** A page Edit can reopen a form on, other than the form's `path`: the account page a transaction was edited on. */
export interface OutboxEditTarget {
  to: '/accounts/$accountId'
  params: { accountId: string }
}

/**
 * The outbox form of a transaction edited from an account page (STU-894). Its draft names that account
 * (`openerAccountId`), so a refusal's Edit reopens the form there, whichever side of a transfer it was opened from.
 */
export const ACCOUNT_TRANSACTION_FORM = 'account-transaction' as const

/** The account page a transaction draft was saved from, or null for a draft from the Transactions page. */
export function draftOpenerAccountId(draft: unknown): number | null {
  if (typeof draft !== 'object' || draft === null) return null
  const id = (draft as { openerAccountId?: unknown }).openerAccountId
  return typeof id === 'number' ? id : null
}

/**
 * The transaction rows with a save of their own pending, from either page: the Transactions page's saves, posts and
 * deletes (`transaction`) and an account page's edits. A row in it reads "Saving…" and cannot be opened.
 */
export function transactionPendingTargets(state: OutboxState): Map<number, OutboxKind> {
  return new Map([...pendingTargets(state, ACCOUNT_TRANSACTION_FORM), ...pendingTargets(state, 'transaction')])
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
}

/** What a card payment was sent with: Edit on a refusal reopens Pay with it. */
export interface CardPayDraft {
  cardId: number
  amount: string
  payerId: number
  paymentDate: string
  /** The amount sent, in the payer's currency, when it differs from the card's (`amount` is then the card's). */
  sent?: string
}

/**
 * Queues a Due-card POST (Mark paid, Post all due, Pay card): sent with its own client id as the
 * idempotency key, so Retry after an unknown outcome cannot record it twice. `draft` is the
 * dialog's input, for Edit after a refusal.
 */
export function dueAction(
  form: typeof DUE_ENTRY_FORM | typeof CARD_PAY_FORM,
  targetId: number,
  label: string,
  description: string,
  url: string,
  draft: MarkPaidDraft | CardPayDraft,
  body?: unknown,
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
  }
}

/**
 * The outbox form of a card installment saved as a plan only (buy now, pay later, STU-805): one
 * `POST /budget-entries/` and no transaction, so its success offers no View or Undo of a
 * transaction row. Edit reopens Add Transaction with the draft.
 */
export const INSTALLMENT_PLAN_FORM = 'installment-plan' as const

/**
 * Tags a plan save invalidates (as `createBudgetEntry` does): the card's Installments tab and
 * credit figures read `BudgetEntry`, the Due card `Due`.
 */
export const INSTALLMENT_PLAN_TAGS = ['BudgetEntry', 'Transaction', 'Allocation', 'Due']

export const OUTBOX_FORMS: Record<string, OutboxFormHandlers> = {
  transaction: {
    path: '/transactions',
    undo: (completion) =>
      completion.serverId === undefined ? null : transactionDelete(completion.serverId, completion.description),
  },
  // An edit from an account page: Edit reopens the form on that page, and View shows the row on Transactions.
  [ACCOUNT_TRANSACTION_FORM]: {
    path: '/transactions',
    viewForm: 'transaction',
    editTarget: (draft) => {
      const accountId = draftOpenerAccountId(draft)
      return accountId === null ? null : { to: '/accounts/$accountId', params: { accountId: String(accountId) } }
    },
  },
  // The Due card's dialogs: Edit reopens them on Transactions (DueAndOverdueSection).
  [DUE_ENTRY_FORM]: { path: '/transactions' },
  [CARD_PAY_FORM]: { path: '/transactions' },
  [INSTALLMENT_PLAN_FORM]: {
    path: '/transactions',
    savedMessage: (completion) => `Installment plan saved: "${completion.description}"`,
  },
}
