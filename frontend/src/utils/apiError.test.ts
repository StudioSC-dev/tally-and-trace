import { describe, expect, it } from 'vitest'
import { apiErrorMessage } from './apiError'

const refusal = (detail: unknown, status = 409) => ({ status, data: { detail } })

const dueChanged = {
  code: 'due_changed',
  message: 'What is owed changed since you confirmed; check it and try again',
  source: 'budget_entry',
  source_id: 12,
  name: 'Internet',
  currency: 'PHP',
  items: [{ due_date: '2026-03-15', amount: 1650 }],
  total: 1650,
}

describe('apiErrorMessage', () => {
  it('reads the sentence of a payment refused because what is owed changed', () => {
    expect(apiErrorMessage(refusal(dueChanged))).toBe(dueChanged.message)
    expect(apiErrorMessage(refusal({ ...dueChanged, items: [], total: 0 }))).toBe(dueChanged.message)
    expect(apiErrorMessage(refusal({ ...dueChanged, items: [{ due_date: null, amount: 200 }] }))).toBe(dueChanged.message)
  })

  it('reads a sentence and a validation list as before', () => {
    expect(apiErrorMessage(refusal('Record the oldest unrecorded month first', 400))).toBe('Record the oldest unrecorded month first')
    expect(apiErrorMessage(refusal([{ msg: 'Field required' }, { msg: 'Input should be greater than 0' }], 422))).toBe(
      'Field required; Input should be greater than 0',
    )
  })

  it('has no sentence for any other answer', () => {
    for (const error of [undefined, null, 'boom', { status: 'FETCH_ERROR' }, refusal({ code: 'stale_copy', message: 'x' }), refusal(dueChanged, 400)]) {
      expect(apiErrorMessage(error)).toBe('')
    }
  })
})
