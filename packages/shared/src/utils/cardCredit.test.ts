import { describe, it, expect } from 'vitest'
import type { CardCredit, CreditCheck, CreditStatus } from '../types/api'
import { hasCreditLimit, sharedLimitText, sharedLimitTargets, joinNames, availableCreditText, creditCheckKey, occurrenceCreditCheck, creditStatusText, entryCreditWarning, entryCreditWarnings, plannedChargesText, usedPercent } from './cardCredit'

function check(over: Partial<CreditCheck> = {}): CreditCheck {
  return {
    source: 'budget_entry',
    source_id: 7,
    date: '2027-04-12',
    occurrence_date: '2027-04-12',
    kind: 'bill',
    amount: 1799,
    available_after: 100,
    available_after_without_planned: 100,
    status: 'ok',
    relies_on_planned: null,
    ...over,
  }
}

const credit: Pick<CardCredit, 'currency' | 'available_now' | 'available_with_planned' | 'planned_by' | 'complete'> = {
  currency: 'PHP',
  available_now: 1851.1,
  available_with_planned: 11851.1,
  planned_by: '2027-04-01',
  complete: true,
}

describe('creditCheckKey', () => {
  it('uses the occurrence date for an entry', () => {
    expect(creditCheckKey(check({ date: '2027-04-13', occurrence_date: '2027-04-12' }))).toBe('budget_entry:7:2027-04-12')
  })

  it('uses the date for a transaction', () => {
    expect(creditCheckKey(check({ source: 'transaction', source_id: 9, date: '2027-03-22', occurrence_date: null })))
      .toBe('transaction:9:2027-03-22')
  })
})

describe('occurrenceCreditCheck', () => {
  const visa = { credit: { checks: [check({ source_id: 7, date: '2026-11-08', occurrence_date: '2026-11-08', status: 'at_risk' })] } }
  const amex = {
    credit: {
      checks: [
        check({ source_id: 8, date: '2026-11-10', occurrence_date: '2026-11-10', status: 'ok_with_planned' }),
        check({ source: 'transaction', source_id: 7, date: '2026-11-12', occurrence_date: null, status: 'at_risk' }),
      ],
    },
  }
  const noCredit = {}

  it('finds an entry occurrence on whichever card lists it', () => {
    expect(occurrenceCreditCheck([noCredit, visa, amex], 8, '2026-11-10')?.status).toBe('ok_with_planned')
    expect(occurrenceCreditCheck([noCredit, visa, amex], 7, '2026-11-08')?.status).toBe('at_risk')
  })

  it('is undefined on another day, for a transaction check, or with no credit', () => {
    expect(occurrenceCreditCheck([visa, amex], 7, '2026-11-09')).toBeUndefined()
    // A transaction check with the same id and day is not an entry's.
    expect(occurrenceCreditCheck([visa, amex], 7, '2026-11-12')).toBeUndefined()
    expect(occurrenceCreditCheck([noCredit], 7, '2026-11-08')).toBeUndefined()
    expect(occurrenceCreditCheck([], 7, '2026-11-08')).toBeUndefined()
  })

  it('matches the occurrence date, not the date, when the two differ', () => {
    // date T+2, occurrence_date T+5 (T = 2026-11-03). The walk sets both alike today, so
    // only this fixture tells a lookup by `date` apart.
    const card = { credit: { checks: [check({ source_id: 7, date: '2026-11-05', occurrence_date: '2026-11-08', status: 'at_risk' })] } }
    expect(occurrenceCreditCheck([card], 7, '2026-11-08')?.status).toBe('at_risk')
    expect(occurrenceCreditCheck([card], 7, '2026-11-05')).toBeUndefined()
  })
})

describe('creditStatusText', () => {
  const cases: Array<[CreditStatus, string | null, string]> = [
    ['ok', null, 'OK'],
    ['ok_with_planned', '2027-04-01', 'OK with planned payment by Apr 1st, 2027'],
    ['at_risk', null, 'Would exceed available credit'],
    ['installment', null, 'Installment: already held'],
    ['unchecked', null, 'No exchange rate: not checked'],
    ['incomplete', null, 'Credit check incomplete'],
  ]
  it.each(cases)('%s', (status, relies, text) => {
    expect(creditStatusText({ status, relies_on_planned: relies })).toBe(text)
  })
})

describe('availableCreditText', () => {
  it('reads the figure and the planned line', () => {
    expect(availableCreditText(credit)).toEqual({
      available: '₱1,851.10',
      withPlanned: '₱11,851.10 with planned payment by Apr 1st, 2027',
    })
  })

  it('says "at most" when the figure is incomplete', () => {
    expect(availableCreditText({ ...credit, complete: false }).available).toBe('at most ₱1,851.10')
  })

  it('has no planned line without a planned payment', () => {
    expect(availableCreditText({ ...credit, available_with_planned: 1851.1, planned_by: null }).withPlanned).toBeNull()
  })
})

describe('plannedChargesText', () => {
  it('reads the amount in the card currency', () => {
    expect(plannedChargesText({ currency: 'PHP', planned_charges_total: 4000 })).toBe(
      '₱4,000.00 in charges dated later in the next 30 days, taken off on their dates',
    )
    expect(plannedChargesText({ currency: 'USD', planned_charges_total: 4000 })).toBe(
      '$4,000.00 in charges dated later in the next 30 days, taken off on their dates',
    )
  })

  it('is null for zero', () => {
    expect(plannedChargesText({ currency: 'PHP', planned_charges_total: 0 })).toBeNull()
  })

  it('is null when the field is missing', () => {
    const missing = { currency: 'PHP' } as Pick<CardCredit, 'currency' | 'planned_charges_total'>
    expect(plannedChargesText(missing)).toBeNull()
  })
})

describe('entryCreditWarnings', () => {
  it('keeps the non-ok checks of one entry in date order', () => {
    const checks = [
      check({ occurrence_date: '2027-05-12', date: '2027-05-12', status: 'at_risk' }),
      check({ occurrence_date: '2027-04-12', date: '2027-04-12', status: 'ok_with_planned', relies_on_planned: '2027-04-01' }),
      check({ occurrence_date: '2027-03-12', date: '2027-03-12', status: 'ok' }),
      check({ source_id: 8, status: 'at_risk' }),
      check({ source: 'transaction', source_id: 7, occurrence_date: null, status: 'at_risk' }),
    ]
    expect(entryCreditWarnings(checks, 7).map((c) => c.occurrence_date)).toEqual(['2027-04-12', '2027-05-12'])
  })
})

describe('entryCreditWarning', () => {
  it('returns null for no checks, and for only ok and installment checks', () => {
    expect(entryCreditWarning([], 7)).toBeNull()
    expect(entryCreditWarning([check({ status: 'ok' }), check({ status: 'installment' })], 7)).toBeNull()
  })

  // The more severe check is dated later, so date order cannot give the right answer.
  const severity: Array<[CreditStatus, CreditStatus, number]> = [
    ['at_risk', 'unchecked', 1],
    ['unchecked', 'incomplete', 1],
    ['incomplete', 'ok_with_planned', 0],
  ]
  it.each(severity)('%s beats %s in either input order', (severe, mild, more) => {
    const a = check({ status: severe, date: '2027-04-20', occurrence_date: '2027-04-20' })
    const b = check({ status: mild, date: '2027-04-05', occurrence_date: '2027-04-05' })
    for (const input of [[a, b], [b, a]]) {
      const got = entryCreditWarning(input, 7)
      expect(got?.check).toBe(a)
      expect(got?.more).toBe(more)
    }
  })

  it('picks the earliest of two checks with the same status', () => {
    const may = check({ status: 'at_risk', date: '2027-05-12', occurrence_date: '2027-05-12' })
    const apr = check({ status: 'at_risk', date: '2027-04-12', occurrence_date: '2027-04-12' })
    const got = entryCreditWarning([may, apr], 7)
    expect(got?.check).toBe(apr)
    expect(got?.more).toBe(1)
  })

  it('counts warnings only in more', () => {
    const got = entryCreditWarning([
      check({ status: 'at_risk', occurrence_date: '2027-04-01', date: '2027-04-01' }),
      check({ status: 'incomplete', occurrence_date: '2027-04-08', date: '2027-04-08' }),
      check({ status: 'ok_with_planned', occurrence_date: '2027-04-15', date: '2027-04-15' }),
      check({ status: 'ok_with_planned', occurrence_date: '2027-04-22', date: '2027-04-22' }),
    ], 7)
    expect(got?.check.status).toBe('at_risk')
    expect(got?.more).toBe(1)
  })

  it('ignores other entries and transaction checks with the same id', () => {
    expect(entryCreditWarning([
      check({ source_id: 8, status: 'at_risk' }),
      check({ source: 'transaction', source_id: 7, status: 'at_risk', occurrence_date: null }),
    ], 7)).toBeNull()
  })

  it('falls back to date when occurrence_date is null', () => {
    const late = check({ status: 'at_risk', date: '2027-04-20', occurrence_date: null })
    const early = check({ status: 'at_risk', date: '2027-04-05', occurrence_date: null })
    expect(entryCreditWarning([late, early], 7)?.check).toBe(early)
  })

  it('does not change its input', () => {
    const input = [
      check({ status: 'incomplete', date: '2027-04-20', occurrence_date: '2027-04-20' }),
      check({ status: 'at_risk', date: '2027-04-05', occurrence_date: '2027-04-05' }),
    ]
    const copy = structuredClone(input)
    entryCreditWarning(input, 7)
    expect(input).toEqual(copy)
  })
})

describe('hasCreditLimit', () => {
  it('is true for a limit or a link, false for neither', () => {
    expect(hasCreditLimit({ credit_limit: 480000, shares_limit_with_account_id: null })).toBe(true)
    expect(hasCreditLimit({ credit_limit: null, shares_limit_with_account_id: 64 })).toBe(true)
    expect(hasCreditLimit({ credit_limit: null, shares_limit_with_account_id: null })).toBe(false)
    expect(hasCreditLimit({})).toBe(false)
  })
})

describe('sharedLimitText', () => {
  const base = { currency: 'PHP' as const, limit: 480000 }

  it('is null when the card shares its limit with none', () => {
    expect(sharedLimitText({ ...base, shared_with: [] })).toBeNull()
  })

  it('is null when an older API sends no shared_with', () => {
    expect(sharedLimitText(base)).toBeNull()
  })

  it('names the other card with the shared limit', () => {
    expect(sharedLimitText({ ...base, shared_with: [{ account_id: 64, name: 'BDO Amex' }] }))
      .toBe('Shared ₱480,000.00 limit with BDO Amex')
  })

  it('joins several names', () => {
    expect(joinNames(['A', 'B', 'C'])).toBe('A, B and C')
    expect(joinNames(['A', 'B'])).toBe('A and B')
  })
})

describe('sharedLimitTargets', () => {
  const card = (id: number, over: Record<string, unknown> = {}) => ({
    id,
    account_type: 'credit' as const,
    currency: 'PHP' as const,
    is_active: true,
    credit_limit: 480000 as number | null,
    shares_limit_with_account_id: null as number | null,
    my_role: 'owner' as const,
    owner_name: 'Seth P.',
    owner_id: 1,
    permissions: { can_edit_settings: true },
    ...over,
  })
  const ids = (list: { id: number }[]) => list.map((a) => a.id)

  it('keeps an eligible card and drops the card itself', () => {
    expect(ids(sharedLimitTargets([card(1), card(2)], { id: 2, currency: 'PHP', ownerId: null }))).toEqual([1])
  })

  it('drops other currencies, inactive, non-credit, no-limit, linked and unmanaged cards', () => {
    const all = [
      card(1, { currency: 'USD' }),
      card(2, { is_active: false }),
      card(3, { account_type: 'checking' }),
      card(4, { credit_limit: null }),
      card(5, { shares_limit_with_account_id: 1, credit_limit: null }),
      card(6, { permissions: { can_edit_settings: false } }),
      card(7),
    ]
    expect(ids(sharedLimitTargets(all, { id: null, currency: 'PHP', ownerId: null }))).toEqual([7])
  })

  it('on create only the caller\'s own cards qualify; on edit only the card\'s owner\'s', () => {
    const mine = card(1)
    const theirs = card(2, { my_role: 'admin', owner_name: 'Ana R.', owner_id: 2 })
    expect(ids(sharedLimitTargets([mine, theirs], { id: null, currency: 'PHP', ownerId: null }))).toEqual([1])
    expect(ids(sharedLimitTargets([mine, theirs], { id: 9, currency: 'PHP', ownerId: 2 }))).toEqual([2])
  })

  it('shared_limit_targets_same_display_name', () => {
    const ana = card(1, { my_role: 'admin', owner_name: 'Ana R.', owner_id: 2 })
    const otherAna = card(2, { my_role: 'admin', owner_name: 'Ana R.', owner_id: 3 })
    const all = [ana, otherAna]
    expect(ids(sharedLimitTargets(all, { id: 9, currency: 'PHP', ownerId: 2 }))).toEqual([1])
    expect(ids(sharedLimitTargets(all, { id: 9, currency: 'PHP', ownerId: 3 }))).toEqual([2])
    // an unknown owner id (or an account without one) matches nothing
    expect(ids(sharedLimitTargets(all, { id: 9, currency: 'PHP', ownerId: undefined }))).toEqual([])
    expect(ids(sharedLimitTargets([card(4, { owner_id: undefined })], { id: 9, currency: 'PHP', ownerId: undefined }))).toEqual([])
  })

  // Expected values captured by running the name-matching version on main (0a9d9c7).
  it('shared_limit_targets_distinct_names_unchanged', () => {
    const all = [
      card(1),
      card(2, { my_role: 'admin', owner_name: 'Ana R.', owner_id: 2 }),
      card(3, { my_role: 'admin', owner_name: 'Ana R.', owner_id: 2 }),
      card(4),
      card(5, { currency: 'USD' }),
    ]
    expect(ids(sharedLimitTargets(all, { id: null, currency: 'PHP', ownerId: null }))).toEqual([1, 4])
    expect(ids(sharedLimitTargets(all, { id: 9, currency: 'PHP', ownerId: 1 }))).toEqual([1, 4])
    expect(ids(sharedLimitTargets(all, { id: 3, currency: 'PHP', ownerId: 2 }))).toEqual([2])
    expect(ids(sharedLimitTargets(all, { id: 9, currency: 'PHP', ownerId: 99 }))).toEqual([])
  })
})

describe('usedPercent', () => {
  it('usedPercent calculates usage', () => {
    expect(usedPercent({ limit: 10000, available: 7500 })).toEqual({ percent: 25, fill: 25, qualifier: null, text: '25%' })
    expect(usedPercent({ limit: 10000, available: 10000 })).toEqual({ percent: 0, fill: 0, qualifier: null, text: '0%' })
    // A supplied available of zero is the whole limit used.
    expect(usedPercent({ limit: 10000, available: 0 })).toEqual({ percent: 100, fill: 100, qualifier: null, text: '100%' })
    // The figure rounds to a whole percent; the fill keeps the exact share.
    const used = usedPercent({ limit: 480000, available: 330000 })
    expect(used?.text).toBe('31%')
    expect(used?.fill).toBeCloseTo(31.25, 10)
    expect(usedPercent({ limit: 30000, available: 10000, complete: true })?.text).toBe('67%')
    // Just inside an edge, the figure never reads as the edge itself.
    expect(usedPercent({ limit: 10000, available: 9970 })?.text).toBe('1%')
    expect(usedPercent({ limit: 10000, available: 40 })?.text).toBe('99%')
  })

  it('usedPercent omits missing and zero limits', () => {
    expect(usedPercent({ limit: null, available: 500 })).toBeNull()
    expect(usedPercent({ limit: undefined, available: 500 })).toBeNull()
    expect(usedPercent({ limit: 0, available: 0 })).toBeNull()
    expect(usedPercent({ limit: 0, available: -500 })).toBeNull()
    expect(usedPercent({ limit: -100, available: 0 })).toBeNull()
    // No available figure: nothing to compare the limit with.
    expect(usedPercent({ limit: 10000, available: null })).toBeNull()
    expect(usedPercent({ limit: 10000, available: undefined })).toBeNull()
  })

  it('usedPercent keeps out-of-range usage', () => {
    // Over the limit: the real percentage, with the bar full.
    expect(usedPercent({ limit: 10000, available: -2000 })).toEqual({ percent: 120, fill: 100, qualifier: null, text: '120%' })
    // Available above the limit: the calculated negative percentage, with an empty bar.
    expect(usedPercent({ limit: 10000, available: 12000 })).toEqual({ percent: -20, fill: 0, qualifier: null, text: '−20%' })
    // Just past an edge, the figure rounds away from it rather than onto it.
    expect(usedPercent({ limit: 10000, available: 10025 })?.text).toBe('−1%')
    expect(usedPercent({ limit: 10000, available: 10001 })?.text).toBe('−1%')
    expect(usedPercent({ limit: 10000, available: -25 })?.text).toBe('101%')
    expect(usedPercent({ limit: 10000, available: -25 })?.fill).toBe(100)
    // One centavo past an edge on a large limit still reads past it, though the share is within float noise of it.
    expect(usedPercent({ limit: 10000000, available: 10000000.01 })?.text).toBe('−1%')
    expect(usedPercent({ limit: 10000000, available: 10000000.01 })?.fill).toBe(0)
    expect(usedPercent({ limit: 10000000, available: -0.01 })?.text).toBe('101%')
    expect(usedPercent({ limit: 10000000, available: -0.01 })?.fill).toBe(100)
    // One centavo inside each edge reads inside it.
    expect(usedPercent({ limit: 10000000, available: 9999999.99 })?.text).toBe('1%')
    expect(usedPercent({ limit: 10000000, available: 0.01 })?.text).toBe('99%')
  })

  it('usedPercent qualifies incomplete usage', () => {
    expect(usedPercent({ limit: 10000, available: 7500, complete: false })).toEqual({
      percent: 25,
      fill: 25,
      qualifier: 'at least',
      text: 'at least 25%',
    })
    expect(usedPercent({ limit: 10000, available: -2000, complete: false })?.text).toBe('at least 120%')
    // A lower bound rounds down, never up.
    expect(usedPercent({ limit: 30000, available: 10000, complete: false })?.text).toBe('at least 66%')
    expect(usedPercent({ limit: 10000, available: 40, complete: false })?.text).toBe('at least 99%')
    expect(usedPercent({ limit: 10000, available: 10025, complete: false })?.text).toBe('at least −1%')
    // One centavo past or inside an edge on a large limit: still rounded down from the real share.
    expect(usedPercent({ limit: 10000000, available: 10000000.01, complete: false })?.text).toBe('at least −1%')
    expect(usedPercent({ limit: 10000000, available: 9999999.99, complete: false })?.text).toBe('at least 0%')
    expect(usedPercent({ limit: 10000000, available: 0.01, complete: false })?.text).toBe('at least 99%')
    expect(usedPercent({ limit: 10000000, available: -0.01, complete: false })?.text).toBe('at least 100%')
    expect(usedPercent({ limit: 0, available: 0, complete: false })).toBeNull()
  })
})
