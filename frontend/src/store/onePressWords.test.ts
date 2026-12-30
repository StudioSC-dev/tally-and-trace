import { configureStore } from '@reduxjs/toolkit'
import type { OutboxEntry } from '@tally-trace/shared'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

// STU-1020: a payment that one press recorded can be undone, whatever fails while its words are read.

const ROW = { view: 'full', id: 9, account_id: 12, amount: 1000, currency: 'PHP', transaction_date: '2026-03-12T00:00:00' }
let outcome = 'created'
let row: Record<string, unknown> = ROW
let account: () => Promise<Response>
const json = (body: unknown, status = 200, headers = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })

beforeAll(() => {
  vi.stubEnv('VITE_API_URL', 'http://api.test')
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined })
  vi.stubGlobal('fetch', (input: Request) => (input.method === 'POST' ? Promise.resolve(json(row, 201, { 'X-Occurrence-Outcome': outcome })) : account()))
})
afterAll(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

/** Sends a payment as one press does, and gives what its toast has. */
async function toastOf() {
  const { accountingApi } = await import('./api')
  const { outboxActions, outboxListener, outboxReducer } = await import('./outbox')
  const { undoOf } = await import('./onePressWords')
  const store = configureStore({
    reducer: { [accountingApi.reducerPath]: accountingApi.reducer, outbox: outboxReducer },
    middleware: (getDefault) => getDefault().prepend(outboxListener.middleware).concat(accountingApi.middleware),
  })
  store.dispatch(
    outboxActions.enqueued({
      clientId: 'press', kind: 'due-action', targetId: 5, form: 'due-entry', draft: null, label: 'Recording "Water"…', description: 'Water',
      request: { method: 'POST', url: 'budget-entries/5/materialize' }, idempotencyKey: 'press', tags: [], onePress: { id: 11, name: 'Payroll', undo: undoOf(5, 'Water', 'press') },
    }),
  )
  await vi.waitFor(() => expect(store.getState().outbox.completions).toHaveLength(1))
  const { description, undo } = store.getState().outbox.completions[0]
  return { said: description.replace(/, 2026$/, ''), undo: undo?.request }
}

const UNDO = { method: 'POST', url: 'budget-entries/5/materialize/undo', body: { payment_key: 'press' } }
const named = () => Promise.resolve(json({ id: 12, name: 'Joint' }))
it.each([
  ['everything there', {}, named, 'Water, ₱1,000.00 from Joint, Mar 12'],
  ['a name that is refused', {}, () => Promise.resolve(json({ detail: 'No' }, 500)), 'Water, ₱1,000.00, Mar 12'],
  ['no connection for the name', {}, () => Promise.reject(new TypeError('Failed to fetch')), 'Water, ₱1,000.00, Mar 12'],
  ['a currency that is none', { currency: '??' }, named, 'Water'],
  ['an answer without a date', { transaction_date: undefined }, named, 'Water'],
])('Undo is there with %s', async (_what, over, read, said) => {
  outcome = 'created'
  row = { ...ROW, ...over }
  account = read
  expect(await toastOf()).toEqual({ said, undo: UNDO })
})

it('Undo is only for a payment that this press recorded', async () => {
  row = ROW
  account = named
  outcome = 'posted_pending'
  expect((await toastOf()).undo).toBeUndefined()
  outcome = 'already_posted'
  expect(await toastOf()).toEqual({ said: 'Water', undo: undefined })
})

// STU-1043: a payment that comes off its bill.
it.each([
  ['a bill given back', 'Water', { due_date: '2026-11-05', autopay_off: false }, 'Water. The bill is due again on Nov 5, 2026.'],
  ['one whose autopay went off', 'Water', { due_date: '2026-11-05', autopay_off: true }, 'Water. The bill is due again on Nov 5, 2026. Autopay is now off.'],
  ['a name that ends its own sentence', 'Paid!', { due_date: '2027-01-31', autopay_off: false }, 'Paid! The bill is due again on Jan 31, 2027.'],
])('says the bill is due again: %s', async (_what, name, back, said) => {
  const { onePressWords } = await import('./onePressWords')
  const entry: OutboxEntry = {
    clientId: 'gone', kind: 'delete', targetId: 9, form: 'transaction', draft: null, label: `Deleting "${name}"…`, description: name,
    request: { method: 'DELETE', url: 'transactions/9' }, idempotencyKey: 'gone', tags: [], status: 'sending',
  }
  const answer = { data: { message: 'Transaction deleted successfully', bill_due_again: { entry_id: 5, ...back } }, outcome: null }
  expect(await onePressWords(entry, answer, vi.fn())).toEqual({ said, tags: ['BudgetEntry'] })
  expect(await onePressWords(entry, { data: { message: 'Transaction deleted successfully' }, outcome: null }, vi.fn())).toEqual({})
})
