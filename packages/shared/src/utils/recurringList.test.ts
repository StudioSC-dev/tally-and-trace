import { describe, it, expect } from 'vitest'
import type { BudgetEntry, FullBudgetEntry, LimitedBudgetEntry, RecordPermissions, SharedFullBudgetEntry } from '../index'
import {
  DEFAULT_RECURRING_VIEW, canArchive, canUnarchive, clampRecurringPage, entryAccountIds, filterRecurringEntries,
  hasRecurringFilter, isArchivedEntry, isFinishedInstallment, recurringAccountOptions, splitArchived, recurringPageSlice, sortRecurringEntries, viewRecurringEntries,
} from './recurringList'

const perms: RecordPermissions = { can_edit: true, can_delete: true, can_post: true, can_revert: true, can_tag: true }

function full(id: number, over: Partial<FullBudgetEntry> = {}): FullBudgetEntry {
  return {
    view: 'full',
    id,
    entry_type: 'expense',
    name: `Entry ${id}`,
    amount: 100,
    currency: 'PHP',
    cadence: 'monthly',
    next_occurrence: '2026-10-20T00:00:00',
    lead_time_days: 0,
    end_mode: 'indefinite',
    is_active: true,
    kind: 'subscription',
    tags: [],
    created_at: '2026-01-01T00:00:00Z',
    permissions: perms,
    created_by: null,
    ...over,
  }
}

function limited(id: number, over: Partial<LimitedBudgetEntry> = {}): LimitedBudgetEntry {
  return {
    view: 'limited',
    id,
    permissions: perms,
    created_by: null,
    display_name: `Shared ${id}`,
    amount: 50,
    currency: 'PHP',
    entry_type: 'expense',
    cadence: 'monthly',
    next_occurrence: '2026-10-20T00:00:00',
    end_date: null,
    category_name: null,
    account: null,
    counterpart: null,
    tags: [],
    ...over,
  }
}

const ids = (entries: readonly BudgetEntry[]) => entries.map((e) => e.id)

describe('sorts and filters recurring entries through recurringList', () => {
  const rent = full(1, { name: 'Rent', amount: 900, next_occurrence: '2026-10-25T00:00:00', account_id: 10 })
  const gym = full(2, { name: 'gym', amount: 40, next_occurrence: '2026-10-05T00:00:00', account_id: 11, is_active: false })
  const cloud = full(3, { name: 'Cloud', amount: 40, next_occurrence: '2026-10-05T00:00:00', account_id: 10 })
  const move = full(4, { name: 'Move', amount: 300, next_occurrence: '2026-11-01T00:00:00', account_id: 10, transfer_to_account_id: 12, entry_type: 'expense' })
  const shared = limited(5, { display_name: 'Aircon', amount: 70, next_occurrence: '2026-10-10T00:00:00', account: { id: 11, name: 'Joint' }, counterpart: { id: null, name: 'Card payment' } })
  const all = [rent, gym, cloud, move, shared]

  it('sorts by the next due, the largest amount and the name, ties by id', () => {
    expect(ids(sortRecurringEntries(all, 'due'))).toEqual([2, 3, 5, 1, 4])
    expect(ids(sortRecurringEntries(all, 'amount'))).toEqual([1, 4, 5, 2, 3])
    expect(ids(sortRecurringEntries(all, 'name'))).toEqual([5, 3, 2, 4, 1])
  })

  it('sorts by the date the list shows: the first of an entry\'s own days, and last with none left', () => {
    // Days 1 and 15, stored on the 6th: its next is the 15th.
    const twice = full(6, { name: 'Allowance', next_occurrence: '2026-10-06T00:00:00', cadence: 'semi_monthly', semi_monthly_day_1: 1, semi_monthly_day_2: 15 })
    const over = { ...twice, id: 7, end_mode: 'on_date' as const, end_date: '2026-10-12T00:00:00' }
    const paid = full(8, { next_occurrence: '2026-10-01T00:00:00', end_mode: 'after_occurrences', max_occurrences: 0 })
    expect(ids(sortRecurringEntries([...all, paid, over, twice], 'due'))).toEqual([2, 3, 5, 6, 1, 4, 7, 8])
  })

  it('does not change the list it is given', () => {
    const copy = [...all]
    sortRecurringEntries(all, 'name')
    expect(all).toEqual(copy)
  })

  it('filters by status, and a limited entry shows only under all', () => {
    expect(ids(filterRecurringEntries(all, { status: 'all', accountId: null }))).toEqual([1, 2, 3, 4, 5])
    expect(ids(filterRecurringEntries(all, { status: 'active', accountId: null }))).toEqual([1, 3, 4])
    expect(ids(filterRecurringEntries(all, { status: 'paused', accountId: null }))).toEqual([2])
  })

  it('filters by account, a transfer matching on either end and a limited entry on its refs', () => {
    expect(ids(filterRecurringEntries(all, { status: 'all', accountId: 12 }))).toEqual([4])
    expect(ids(filterRecurringEntries(all, { status: 'all', accountId: 10 }))).toEqual([1, 3, 4])
    expect(ids(filterRecurringEntries(all, { status: 'all', accountId: 11 }))).toEqual([2, 5])
    expect(ids(filterRecurringEntries(all, { status: 'active', accountId: 11 }))).toEqual([])
  })

  it('lists the exposed accounts once, by name', () => {
    expect(entryAccountIds(move)).toEqual([10, 12])
    expect(entryAccountIds(shared)).toEqual([11])
    expect(entryAccountIds(full(9))).toEqual([])
    const names = new Map([[10, 'Payroll'], [12, 'Savings']])
    expect(recurringAccountOptions(all, names)).toEqual([
      { id: 11, name: 'Joint' },
      { id: 10, name: 'Payroll' },
      { id: 12, name: 'Savings' },
    ])
    expect(recurringAccountOptions([gym])).toEqual([{ id: 11, name: 'Account 11' }])
  })

  it('views filter then sort', () => {
    expect(ids(viewRecurringEntries(all, { ...DEFAULT_RECURRING_VIEW, status: 'active', sort: 'amount' }))).toEqual([1, 4, 3])
    expect(hasRecurringFilter(DEFAULT_RECURRING_VIEW)).toBe(false)
    expect(hasRecurringFilter({ status: 'paused', accountId: null })).toBe(true)
    expect(hasRecurringFilter({ status: 'all', accountId: 3 })).toBe(true)
  })

  it('clamps a page to the last that exists and slices ten at a time', () => {
    expect(clampRecurringPage(3, 21)).toBe(3)
    expect(clampRecurringPage(4, 21)).toBe(3)
    expect(clampRecurringPage(2, 20)).toBe(2)
    expect(clampRecurringPage(3, 20)).toBe(2)
    expect(clampRecurringPage(5, 0)).toBe(1)
    expect(clampRecurringPage(0, 17)).toBe(1)
    const twelve = Array.from({ length: 12 }, (_, i) => i + 1)
    expect(recurringPageSlice(twelve, 1)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(recurringPageSlice(twelve, 2)).toEqual([11, 12])
    expect(recurringPageSlice(twelve, 9)).toEqual([11, 12])
  })

  it('offers and matches an account used only as an overflow source', () => {
    const topUp = full(6, { name: 'Top-up', account_id: 10, overflow_account_id: 13 })
    expect(entryAccountIds(topUp)).toEqual([10, 13])
    expect(recurringAccountOptions([topUp], new Map([[10, 'Main'], [13, 'Reserve']]))).toEqual([
      { id: 10, name: 'Main' },
      { id: 13, name: 'Reserve' },
    ])
    expect(ids(filterRecurringEntries([rent, topUp], { status: 'all', accountId: 13 }))).toEqual([6])
    expect(ids(filterRecurringEntries([rent, topUp], { status: 'all', accountId: 10 }))).toEqual([1, 6])
  })

  it('orders stored wall times by their own parts, whatever the browser zone', () => {
    // 02:30 and 03:00 on the spring-forward day in Los Angeles (02:30 does not exist there locally).
    const early = full(7, { next_occurrence: '2026-03-08T02:30:00Z' })
    const late = full(8, { next_occurrence: '2026-03-08T03:00:00Z' })
    const naive = full(9, { next_occurrence: '2026-03-08T02:45:00' })
    expect(ids(sortRecurringEntries([late, naive, early], 'due'))).toEqual([7, 9, 8])
    expect(ids(sortRecurringEntries([late, early], 'due'))).toEqual([7, 8])
  })
})

describe('archives finished installments through recurringList', () => {
  const finished = (id: number, over: Partial<FullBudgetEntry> = {}) =>
    full(id, { kind: 'installment', end_mode: 'after_occurrences', max_occurrences: 0, is_active: false, ...over })
  const noEdit: RecordPermissions = { ...perms, can_edit: false }

  it('canArchive only for finished editable entries', () => {
    expect(canArchive(full(1))).toBe(false)
    expect(canArchive(full(2, { is_active: false }))).toBe(false)
    expect(canArchive(finished(3))).toBe(true)
    expect(canArchive(finished(4, { kind: 'bill' }))).toBe(false)
    expect(canArchive(finished(5, { kind: 'cash' }))).toBe(false)
    expect(canArchive(limited(6))).toBe(false)
    expect(canArchive(finished(7, { permissions: noEdit }))).toBe(false)
    expect(canArchive(finished(8, { archived: true, archive_state: 'archived' }))).toBe(false)
    expect(canArchive(finished(9, { max_occurrences: 2 }))).toBe(false)
  })

  it('canUnarchive only for archived editable entries', () => {
    expect(canUnarchive(finished(1, { archived: true }))).toBe(true)
    expect(canUnarchive(finished(2))).toBe(false)
    expect(canUnarchive(finished(3, { archived: true, permissions: noEdit }))).toBe(false)
    expect(canUnarchive(limited(4))).toBe(false)
  })

  it('reads finished and archived flags', () => {
    expect(isFinishedInstallment(finished(1))).toBe(true)
    expect(isFinishedInstallment(limited(2))).toBe(false)
    expect(isArchivedEntry(finished(3, { archived: true }))).toBe(true)
    expect(isArchivedEntry(limited(4))).toBe(false)
  })

  it('never treats an archived flag on a non-installment or unfinished entry as archived', () => {
    const cash = full(1, { kind: 'cash', archived: true })
    const bill = finished(2, { kind: 'bill', archived: true })
    const running = finished(3, { max_occurrences: 2, is_active: true, archived: true })
    for (const e of [cash, bill, running]) {
      expect(isArchivedEntry(e)).toBe(false)
      expect(canUnarchive(e)).toBe(false)
    }
    const split = splitArchived([cash, bill, running, finished(4, { archived: true })])
    expect(ids(split.live)).toEqual([1, 2, 3])
    expect(ids(split.archived)).toEqual([4])
  })

  it('splitArchived keeps view order', () => {
    const a = finished(1, { archived: true })
    const b = full(2)
    const c = finished(3, { archived: true })
    const d = limited(4)
    const split = splitArchived([a, b, c, d])
    expect(ids(split.live)).toEqual([2, 4])
    expect(ids(split.archived)).toEqual([1, 3])
  })

  it('status filter puts archived entries under paused', () => {
    const a = finished(1, { archived: true })
    const view = { ...DEFAULT_RECURRING_VIEW, status: 'paused' as const }
    expect(ids(filterRecurringEntries([a], view))).toEqual([1])
    expect(ids(filterRecurringEntries([a], { ...view, status: 'active' }))).toEqual([])
  })
})
