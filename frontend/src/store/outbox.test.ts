import type { OutboxEntry } from '@tally-trace/shared'
import { describe, expect, it } from 'vitest'
import { outboxActions, outboxReducer } from './outbox'

const payment = (clientId: string): OutboxEntry => ({
  clientId,
  kind: 'due-action',
  form: 'due-entry',
  draft: null,
  label: 'Saving ₱1,500.00…',
  description: 'Rent',
  request: { url: '/budget-entries/1/mark-paid', method: 'POST', body: {} },
  idempotencyKey: `key-${clientId}`,
  tags: ['Due'],
  status: 'pending',
})

const saving = (clientId: string) => ({ clientId, key: `row-${clientId}`, word: 'Paid' })
const run = (...actions: Parameters<typeof outboxReducer>[1][]) => actions.reduce(outboxReducer, outboxReducer(undefined, { type: 'start' }))

describe('a due row answers for its payment', () => {
  const sent = [outboxActions.enqueued(payment('a')), outboxActions.rowsSpeakFor({ view: 'due 0', saving: [saving('a')] }), outboxActions.sending('a')]

  it('keeps what the row says from the answer until the row is up to date', () => {
    const answered = run(...sent, outboxActions.succeeded({ clientId: 'a' }))
    expect(answered.onRows).toEqual([{ ...saving('a'), view: 'due 0', outcome: 'recorded' }])
    // The toast leaves the pulse to the row.
    expect(answered.answered).toEqual(['a'])
    // Nothing on its way any more, and its toast gone: the row still says it.
    const later = [outboxActions.rowsSpeakFor({ view: 'due 0', saving: [] }), outboxActions.drained(), outboxActions.completionForgotten('a')].reduce(outboxReducer, answered)
    expect(later.onRows).toEqual([{ ...saving('a'), view: 'due 0', outcome: 'recorded', drained: true }])
    expect(outboxReducer(later, outboxActions.rowsUpToDate(['a'])).onRows).toEqual([])
  })

  it('knows a payment that someone else made', () => {
    expect(run(...sent, outboxActions.succeeded({ clientId: 'a', alreadyRecorded: true })).onRows).toMatchObject([{ outcome: 'already' }])
  })

  it('leaves the pulse to the toast once another part of the list is shown', () => {
    const elsewhere = run(...sent, outboxActions.rowsSpeakFor({ view: 'upcoming 0', saving: [] }), outboxActions.succeeded({ clientId: 'a' }))
    expect(elsewhere.onRows).toEqual([])
    expect(elsewhere.answered).toEqual([])
  })

  it('says nothing for a payment that was refused', () => {
    const refused = run(...sent, outboxActions.failed({ clientId: 'a', error: { retryable: false, message: 'No' } }))
    expect(refused.answered).toEqual([])
    expect(refused.onRows.every((save) => save.outcome === undefined)).toBe(true)
  })
})
