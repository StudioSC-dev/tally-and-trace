import { describe, expect, it } from 'vitest'
import type { PayableOrEvent } from '@tally-trace/shared'
import { billCountText, billCounts } from './billCounts'

const full = (due_date: string, overdue?: boolean) => ({ due_date, name: 'Bill', amount: 1, ...(overdue === undefined ? {} : { overdue }) }) as unknown as PayableOrEvent
const limited = (date: string, overdue: boolean) => ({ view: 'limited', date, overdue }) as unknown as PayableOrEvent

describe('billCounts', () => {
  it('counts today and the three days after it as due soon', () => {
    const rows = ['2026-03-11', '2026-03-12', '2026-03-15', '2026-03-16'].map((day) => full(day))
    expect(billCounts(rows, '2026-03-12')).toEqual({ overdue: 0, soon: 2 })
  })

  it('counts an overdue row once, whatever day it is listed on', () => {
    expect(billCounts([full('2026-03-12', true), full('2026-02-01', true), full('2026-03-13', false)], '2026-03-12')).toEqual({ overdue: 2, soon: 1 })
  })

  it('reads a limited row by its own date', () => {
    expect(billCounts([limited('2026-03-14', false), limited('2026-03-20', false), limited('2026-03-12', true)], '2026-03-12')).toEqual({ overdue: 1, soon: 1 })
  })

  it('goes over the end of a month', () => {
    expect(billCounts([full('2026-04-02'), full('2026-04-03')], '2026-03-30')).toEqual({ overdue: 0, soon: 1 })
  })
})

describe('billCountText', () => {
  it('names only the kinds there are', () => {
    expect(billCountText({ soon: 3, overdue: 2 })).toBe('3 due soon, 2 overdue')
    expect(billCountText({ soon: 3, overdue: 0 })).toBe('3 due soon')
    expect(billCountText({ soon: 0, overdue: 2 })).toBe('2 overdue')
    expect(billCountText({ soon: 0, overdue: 0 })).toBeNull()
  })
})
