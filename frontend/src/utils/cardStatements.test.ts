import { describe, expect, it } from 'vitest'
import type { CardCreditDetail, LimitedStatement, StatementDue } from '@tally-trace/shared'
import { cardStatementLists, identifyLines } from './cardStatements'

const TODAY = '2026-03-12'

const closed = (close: string, over: Partial<StatementDue> = {}): StatementDue => ({
  close_date: close,
  due_date: close,
  due_overridden: false,
  computed_due_date: close,
  status: 'paid',
  owed: 100,
  clear_through: 0,
  outstanding: 0,
  incomplete: false,
  minimum_due: { amount: null, remaining: null, source: 'unavailable', reason: 'no_rule', assumptions: [], components: null } as unknown as StatementDue['minimum_due'],
  unposted_installments: 0,
  unposted_postable: 0,
  period_start: close,
  usual_start: close,
  usual_close: close,
  close_overridden: false,
  start_overridden: false,
  ...over,
})
const cycle = (close: string): NonNullable<CardCreditDetail['open_cycle']> => {
  const { period_start, usual_start, usual_close, close_overridden, start_overridden, due_date, due_overridden, computed_due_date } = closed(close)
  return { close_date: close, period_start, usual_start, usual_close, close_overridden, start_overridden, due_date, due_overridden, computed_due_date }
}
const charges = (day: string, over: Partial<LimitedStatement> = {}): LimitedStatement => ({
  close_date: `${day}T00:00:00`, due_date: `${day}T00:00:00`, amount_due: 7, currency: 'PHP', status: 'open', lines: [], ...over,
})
const days = (lists: ReturnType<typeof cardStatementLists>) => ({
  current: lists.current?.close ?? null,
  later: lists.later.map((line) => line.close),
  closed: lists.closed.filter(({ older }) => !older).map(({ line }) => line.close),
  older: lists.closed.filter(({ older }) => older).map(({ line }) => line.close),
})
const month = (n: number): string => `2025-${String(n).padStart(2, '0')}-20`

describe('cardStatementLists', () => {
  it('puts the two replies for one day on one line, and the credit counts first', () => {
    const { closed: lines } = cardStatementLists(
      { statements: [closed('2026-02-20', { owed: 6261.75, status: 'overdue', due_date: '2026-03-05' })], open_cycle: null },
      { statements: [charges('2026-02-20', { amount_due: 1, status: 'paid' })] },
      TODAY,
    )
    expect(lines).toHaveLength(1)
    expect(lines[0]?.line).toMatchObject({ close: '2026-02-20', due: '2026-03-05', owed: 6261.75, status: 'overdue' })
    expect(lines[0]?.line.charges?.amount_due).toBe(1)
  })

  it('reads a line only the charges have as they say it, with no dates of its own', () => {
    const { closed: lines } = cardStatementLists({ statements: [], open_cycle: null }, { statements: [charges('2026-02-20')] }, TODAY)
    expect(lines[0]?.line).toMatchObject({ close: '2026-02-20', due: '2026-02-20', owed: 7, status: 'open', dates: null, statement: null })
  })

  it('takes the first cycle closing today or later as the current one, from either reply', () => {
    const later = { statements: [charges('2026-04-20'), charges('2026-05-20')] }
    expect(days(cardStatementLists({ statements: [], open_cycle: cycle('2026-03-20') }, later, TODAY))).toMatchObject({ current: '2026-03-20', later: ['2026-04-20', '2026-05-20'] })
    expect(days(cardStatementLists(null, later, TODAY))).toMatchObject({ current: '2026-04-20', later: ['2026-05-20'] })
    // A cycle that closes today is still open.
    expect(days(cardStatementLists(null, { statements: [charges(TODAY)] }, TODAY)).current).toBe(TODAY)
  })

  it('gives the open cycle its total from the charges, and none without them', () => {
    const open = { statements: [], open_cycle: cycle('2026-03-20') }
    expect(cardStatementLists(open, { statements: [charges('2026-03-20')] }, TODAY).current).toMatchObject({ owed: 7, status: 'open' })
    expect(cardStatementLists(open, undefined, TODAY).current).toMatchObject({ owed: null, status: null })
  })

  it('shows the six latest closed ones, and older ones still owed or with moved dates', () => {
    const statements = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => closed(month(n)))
    statements[0] = closed(month(1), { status: 'open' })
    statements[1] = closed(month(2), { start_overridden: true })
    statements[2] = closed(month(3), { dates_only: true, owed: 0 })
    const got = days(cardStatementLists({ statements, open_cycle: null }, undefined, TODAY))
    expect(got.closed).toEqual([12, 11, 10, 9, 8, 7, 3, 2, 1].map(month))
    expect(got.older).toEqual([6, 5, 4].map(month))
  })

  it('has no total, status or minimum for a statement listed for its dates alone', () => {
    const { closed: lines } = cardStatementLists({ statements: [closed('2025-08-20', { dates_only: true, owed: 0 })], open_cycle: null }, undefined, TODAY)
    expect(lines[0]?.line).toMatchObject({ datesOnly: true, owed: null, status: null })
  })

  it('has no line when neither reply has one', () => {
    expect(days(cardStatementLists(undefined, { statements: [] }, TODAY))).toEqual({ current: null, later: [], closed: [], older: [] })
  })
})

describe('identifyLines', () => {
  const own = (close: string, usual = close) => ({ close, dates: closed(close, { usual_close: usual }) })
  const only = (close: string) => ({ close, dates: null })
  const ids = (lines: ReturnType<typeof identifyLines>) => Object.fromEntries(lines.map(({ close, id }) => [close, id]))

  it('gives two lines two numbers while one reply is behind, and the moved one keeps its own', () => {
    const before = identifyLines([own('2026-02-20'), own('2026-01-20')], [])
    const moved = ids(before)['2026-02-20']
    // The charges still have the day it closed before.
    const between = identifyLines([only('2026-02-20'), own('2026-02-18', '2026-02-20'), own('2026-01-20')], before)
    expect(new Set(between.map(({ id }) => id)).size).toBe(3)
    expect(ids(between)['2026-02-18']).toBe(moved)
    const after = identifyLines([own('2026-02-18', '2026-02-20'), own('2026-01-20')], between)
    expect(ids(after)).toEqual({ '2026-02-18': moved, '2026-01-20': ids(before)['2026-01-20'] })
  })

  it('keeps the number of a line only the charges had when its dates come', () => {
    const before = identifyLines([only('2026-02-18'), only('2026-01-20')], [])
    expect(ids(identifyLines([own('2026-02-18', '2026-02-20'), own('2026-01-20')], before))).toEqual(ids(before))
  })

  it('returns what it was given when nothing changed', () => {
    const lines = [only('2026-03-20'), own('2026-02-18', '2026-02-20')]
    const known = identifyLines(lines, [])
    expect(identifyLines(lines, known)).toBe(known)
  })
})
