// What the toast of a bill paid in one press says (STU-1020), read from the server's answer. The outbox asks for it once
// the answer is there. The code that sends such a payment takes its Undo from here and so brings the file with it: nothing of
// it is in what every page loads.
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

/** Undo of the payment that was sent with the key: it has a key of its own, which every Retry repeats. */
export function undoOf(entryId: number, name: string, paymentKey: string): NewOutboxEntry {
  const clientId = newOutboxId()
  return {
    clientId,
    kind: 'delete',
    targetId: entryId,
    form: DUE_ENTRY_FORM,
    draft: null,
    label: `Deleting "${name}"…`,
    description: name,
    said: `${name} is due again.`,
    request: { method: 'POST', url: `budget-entries/${entryId}/materialize/undo`, body: { payment_key: paymentKey } },
    idempotencyKey: clientId,
    tags: DUE_TAGS,
  }
}

/** "Water, ₱1,000.00 from Joint account, Dec 20". A date that was already paid has its bill's name alone. */
export async function onePressWords(entry: OutboxEntry, { data, outcome }: OutboxAnswer, dispatch: Dispatch): Promise<Pick<OutboxAnswerWords, 'said'>> {
  if (entry.onePress === undefined || outcome === null || outcome === 'already_posted') return {}
  const transaction = data as Transaction
  const amount = formatCurrency(transaction.amount, transaction.currency)
  const day = shortDay(wallDay(transactionDate(transaction)), manilaToday())
  const account = await accountOf(transaction, entry.onePress, dispatch)
  return { said: `${entry.description}, ${amount}${account === null ? '' : ` from ${account}`}, ${day}` }
}
