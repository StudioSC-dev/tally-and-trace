// What the toast of a bill paid in one press says (STU-1020), and that of a payment taken off a bill that is due again for it
// (STU-1043), read from the server's answer. The outbox asks for it once the answer is there. The code that sends a payment
// takes its Undo from here and so brings the file with it: nothing of it is in what every page loads.
import type { ThunkDispatch, UnknownAction } from '@reduxjs/toolkit'
import { formatCurrency, manilaToday, shortDay, transactionDate, wallDay } from '@tally-trace/shared'
import type { BillDueAgainReply, NewOutboxEntry, OutboxAnswerWords, OutboxEntry, Transaction } from '@tally-trace/shared'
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

/** "Water. The bill is due again on Nov 5, 2026. Autopay is now off." */
function dueAgainWords(name: string, { due_date, autopay_off }: BillDueAgainReply['bill_due_again']): string {
  // No day of today's to compare with: the year is always said.
  return `${/[.!?]$/.test(name) ? name : `${name}.`} The bill is due again on ${shortDay(due_date, '')}.${autopay_off ? ' Autopay is now off.' : ''}`
}

/** "Water, ₱1,000.00 from Joint account, Dec 20". A date that was already paid has its bill's name alone. */
export async function onePressWords(entry: OutboxEntry, { data, outcome }: OutboxAnswer, dispatch: Dispatch): Promise<Omit<OutboxAnswerWords, 'undo'>> {
  const dueAgain = (data as Partial<BillDueAgainReply> | null)?.bill_due_again
  // The row that was changed may not name its bill, so its save can't be counted on to have the tag.
  if (dueAgain) return { said: dueAgainWords(entry.description, dueAgain), tags: ['BudgetEntry'] }
  if (entry.onePress === undefined || outcome === null || outcome === 'already_posted') return {}
  const transaction = data as Transaction
  const amount = formatCurrency(transaction.amount, transaction.currency)
  const day = shortDay(wallDay(transactionDate(transaction)), manilaToday())
  const account = await accountOf(transaction, entry.onePress, dispatch)
  return { said: `${entry.description}, ${amount}${account === null ? '' : ` from ${account}`}, ${day}` }
}
