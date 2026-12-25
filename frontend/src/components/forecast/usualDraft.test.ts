import { describe, expect, it } from 'vitest'
import type { CurrencyEstimateFigures, EstimateSettings } from '@tally-trace/shared'
import { asUsual, categoryLines, changesBetween, choicesIn, monthWith, withChange } from './usualDraft'

const settings: EstimateSettings = {
  mode: 'default',
  adjust: 12,
  categories_left_out: [{ category_id: 9, name: 'Hobbies' }],
  entries: [{ transaction_id: 70, choice: 'keep', date: '2026-01-05', amount: 549, currency: 'PHP', description: null, account_id: null, account_name: null, category_id: null, category: 'Streaming' }],
}
const category = (category_id: number | null, everyday: number, one_offs = 0): CurrencyEstimateFigures['categories'][number] => ({ kind: category_id === null ? 'fees' : 'category', category_id, name: `Name ${category_id}`, everyday, one_offs })
const spent = (categories: CurrencyEstimateFigures['categories']): CurrencyEstimateFigures => ({
  currency: 'PHP', status: 'ok', counts_by_default: true, months_used: 9, everyday_level: 1_000.01, one_off_share: 200, one_offs: [], categories, left_out: [], monthly_repeats: [], months: [], notes: [],
  purchases: { total: 0, cash: 0, cards_in_period: 0, still_owed_on_cards: 0, absorbed: 0, unconverted: 0 },
})

describe('the changes', () => {
  const saved = choicesIn(settings)
  it('are none between the same choices', () => expect(changesBetween(saved, choicesIn(settings))).toEqual([]))

  it('are purchases, then categories, then the percentage', () => {
    const draft = [{ kind: 'adjust', adjust: 0 }, { kind: 'category', id: 9, leftOut: false }, { kind: 'category', id: 4, leftOut: true }, { kind: 'purchase', id: 70, choice: null }, { kind: 'purchase', id: 71, choice: 'leave_out' }] as const
    const wanted = draft.reduce(withChange, saved)
    const changes = changesBetween(saved, wanted)
    expect(changes).toEqual([draft[3], draft[4], draft[1], draft[2], draft[0]])
    expect(saved, 'the first choices are left alone').toEqual(choicesIn(settings))
    // Each one saved is no longer a change.
    changes.reduce((server, change, i) => {
      const next = withChange(server, change)
      expect(changesBetween(next, wanted)).toEqual(changes.slice(i + 1))
      return next
    }, saved)
  })

  it('have what failed once more, as it is wanted now', () => {
    const failed = [{ kind: 'adjust', adjust: -5 }, { kind: 'category', id: 4, leftOut: true }, { kind: 'purchase', id: 71, choice: 'leave_out' }, { kind: 'purchase', id: 70, choice: null }] as const
    expect(changesBetween(saved, saved, failed)).toEqual([{ kind: 'purchase', id: 71, choice: null }, { kind: 'purchase', id: 70, choice: 'keep' }, { kind: 'category', id: 4, leftOut: false }, { kind: 'adjust', adjust: 12 }])
    // Once each, where it differs as well.
    expect(changesBetween(saved, withChange(saved, failed[2]), [failed[2]])).toEqual([failed[2]])
  })

  it('of a reset leave the purchases', () => expect(changesBetween(saved, asUsual(saved))).toEqual([{ kind: 'category', id: 9, leftOut: false }, { kind: 'adjust', adjust: 0 }]))
})

describe('a month', () => {
  const figures = spent([category(1, 700, 200), category(4, 250), category(null, 50)])
  const lines = categoryLines(figures, settings)
  const usual = { ...choicesIn(settings), adjust: 0 }

  it('has each category once, those left out before at the end', () => {
    expect(lines.map(({ id, amount }) => [id, amount])).toEqual([[1, 900], [4, 250], [null, 50], [9, null]])
    expect(categoryLines(spent([category(9, 80), category(1, 700)]), settings).map(({ id, amount }) => [id, amount])).toEqual([[1, 700], [9, null]])
  })

  it('is the total as sent with every one on, and the sum of those on otherwise', () => {
    expect(monthWith(usual, lines, figures)).toBe(1_200.01)
    expect(monthWith({ ...usual, adjust: -10 }, lines, figures)).toBeCloseTo(1_080.009)
    expect(monthWith(withChange(usual, { kind: 'category', id: 4, leftOut: true }), lines, figures)).toBe(950)
  })

  it('does not guess at one put back', () => expect(monthWith(asUsual(usual), lines, figures)).toBe(1_200.01))
  it('is zero with all of them off', () => {
    const one = spent([category(1, 700)])
    expect(monthWith(withChange(usual, { kind: 'category', id: 1, leftOut: true }), categoryLines(one, settings), one)).toBe(0)
  })
})
