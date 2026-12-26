// What the toast of a bill paid in one press says (STU-1020), read from the server's answer. The outbox asks for it once
// the answer is there, so nothing of it is in what every page loads.
import type { ThunkDispatch, UnknownAction } from '@reduxjs/toolkit'
import { formatCurrency, manilaToday, shortDay, transactionDate, wallDay } from '@tally-trace/shared'
import type { NewOutboxEntry, OutboxAnswerWords, OutboxEntry, Transaction } from '@tally-trace/shared'
import { accountingApi } from './api'
import type { OutboxAnswer } from './api'
import { newOutboxId } from './outbox'
import { DUE_ENTRY_FORM, DUE_TAGS } from './outboxForms'

type Dispatch = ThunkDispatch<unknown, unknown, UnknownAction>

/** How long the name of another account is waited for: the next save waits as well. */
const NAME_TIMEOUT_MS = 5000

/** The account that the payment is on, or null when this person can't see it. */
async function accountOf(transaction: Transaction, known: NonNullable<OutboxEntry['onePress']>, dispatch: Dispatch): Promise<string | null> {
  // One it can't see is there without an id, under a name that says nothing.
  if (transaction.view === 'limited') return transaction.account?.id == null ? null : transaction.account.name
  if (transaction.account_id === known.id) return known.name
  // The bill moved to it after it was read for the press.
  const read = dispatch(accountingApi.endpoints.getAccount.initiate(transaction.account_id, { subscribe: false, forceRefetch: true }))
  const late = new Promise<null>((resolve) => setTimeout(() => resolve(null), NAME_TIMEOUT_MS))
  return Promise.race([read.then(({ data }) => data?.name ?? null), late])
}

/** Undo of a payment: sent with a key of its own, which every Retry repeats. */
function undoOf({ targetId, description, idempotencyKey }: OutboxEntry): NewOutboxEntry | undefined {
  if (targetId === undefined || idempotencyKey === undefined) return undefined
  const clientId = newOutboxId()
  return {
    clientId,
    kind: 'delete',
    targetId,
    form: DUE_ENTRY_FORM,
    draft: null,
    label: `Deleting "${description}"…`,
    description,
    said: `${description} is due again.`,
    request: { method: 'POST', url: `budget-entries/${targetId}/materialize/undo`, body: { payment_key: idempotencyKey } },
    idempotencyKey: clientId,
    tags: DUE_TAGS,
  }
}

/** "Water, ₱1,000.00 from Joint account, Dec 20", and Undo for a payment that this save recorded, not one that was there. */
export async function onePressWords(entry: OutboxEntry, { data, outcome }: OutboxAnswer, dispatch: Dispatch): Promise<OutboxAnswerWords> {
  if (entry.onePress === undefined || outcome === null || outcome === 'already_posted') return {}
  const transaction = data as Transaction
  const account = await accountOf(transaction, entry.onePress, dispatch)
  const amount = formatCurrency(transaction.amount, transaction.currency)
  const day = shortDay(wallDay(transactionDate(transaction)), manilaToday())
  const undo = outcome === 'created' ? undoOf(entry) : undefined
  return { said: `${entry.description}, ${amount}${account === null ? '' : ` from ${account}`}, ${day}`, ...(undo ? { undo } : {}) }
}
