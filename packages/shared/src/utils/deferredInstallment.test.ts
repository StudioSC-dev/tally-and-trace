import { describe, expect, it } from 'vitest'
import { DEFERRED_CLOSE_COUNT, deferredCloses, firstChargeLabel } from './deferredInstallment'

const card5 = { billing_cycle_start: 5 }
const card31 = { billing_cycle_start: 31 }

describe('deferredCloses', () => {
  it('offers the three closes after the purchase\'s own', () => {
    // Bought Nov 20: its own close is Dec 5.
    expect(deferredCloses(card5, '2026-11-20', '2026-11-20')).toEqual(['2027-01-05', '2027-02-05', '2027-03-05'])
    expect(DEFERRED_CLOSE_COUNT).toBe(3)
  })

  it('counts from the close day itself as the purchase\'s own close', () => {
    expect(deferredCloses(card5, '2026-12-05', '2026-12-01')).toEqual(['2027-01-05', '2027-02-05', '2027-03-05'])
    expect(deferredCloses(card5, '2026-12-06', '2026-12-01')).toEqual(['2027-02-05', '2027-03-05', '2027-04-05'])
  })

  it('takes a count', () => {
    expect(deferredCloses(card5, '2026-11-20', '2026-11-20', 1)).toEqual(['2027-01-05'])
    expect(deferredCloses(card5, '2026-11-20', '2026-11-20', 0)).toEqual([])
  })

  it('leaves out closes on or before today for a backdated purchase', () => {
    // Bought Sep 10 (own close Oct 5): Nov 5 is past, Dec 5 is today, Jan 5 is left.
    expect(deferredCloses(card5, '2026-09-10', '2026-12-05')).toEqual(['2027-01-05'])
    expect(deferredCloses(card5, '2026-09-10', '2026-12-04')).toEqual(['2026-12-05', '2027-01-05'])
  })

  it('is empty when every candidate close has passed', () => {
    expect(deferredCloses(card5, '2026-08-01', '2026-11-20')).toEqual([])
  })

  it('crosses a year end', () => {
    expect(deferredCloses({ billing_cycle_start: 24 }, '2026-10-30', '2026-10-30')).toEqual(['2026-12-24', '2027-01-24', '2027-02-24'])
  })

  it('lands a close day past a short month\'s end on its last day', () => {
    expect(deferredCloses(card31, '2026-12-15', '2026-12-15')).toEqual(['2027-01-31', '2027-02-28', '2027-03-31'])
    expect(deferredCloses(card31, '2027-12-15', '2027-12-15')).toEqual(['2028-01-31', '2028-02-29', '2028-03-31'])
    expect(deferredCloses({ billing_cycle_start: 30 }, '2027-03-31', '2027-03-31')).toEqual(['2027-05-30', '2027-06-30', '2027-07-30'])
  })

  it('reads a legacy card\'s close from its due day', () => {
    // Due on the 26th, 21 days after the close: the close is the 5th.
    expect(deferredCloses({ due_date: 26, days_until_due_date: 21 }, '2026-11-20', '2026-11-20')).toEqual([
      '2027-01-05',
      '2027-02-05',
      '2027-03-05',
    ])
  })

  it('leaves out closes past the five-year limit, keeping the limit day itself', () => {
    // The limit from 2026-11-20 is 2031-11-20.
    expect(deferredCloses(card5, '2031-09-01', '2026-11-20')).toEqual(['2031-10-05', '2031-11-05'])
    expect(deferredCloses({ billing_cycle_start: 20 }, '2031-09-21', '2026-11-20')).toEqual(['2031-11-20'])
    expect(deferredCloses(card5, '2031-11-01', '2026-11-20')).toEqual([])
  })

  it('is empty for a card with no statement cycle or an unreadable day', () => {
    expect(deferredCloses({}, '2026-11-20', '2026-11-20')).toEqual([])
    expect(deferredCloses(card5, '', '2026-11-20')).toEqual([])
    expect(deferredCloses(card5, '2026-11-20', 'today')).toEqual([])
  })
})

describe('firstChargeLabel', () => {
  it('is the month and day in today\'s year', () => {
    expect(firstChargeLabel('2026-12-05', '2026-11-20')).toBe('Dec 5')
  })

  it('adds the year when it is not today\'s', () => {
    expect(firstChargeLabel('2027-01-05', '2026-11-20')).toBe('Jan 5, 2027')
  })

  it('returns an unreadable day as it is', () => {
    expect(firstChargeLabel('soon', '2026-11-20')).toBe('soon')
  })
})

describe('deferredCloses with printed closes', () => {
  it('deferredCloses lists actual closes', () => {
    const card = {
      billing_cycle_start: 2,
      statement_closes: [
        { month: '2026-07', close: '2026-07-01' },
        { month: '2026-10', close: '2026-10-03' },
      ],
    }
    // Bought Jun 20: its own close is Jul 1; the next three are Aug 2, Sep 2 and Oct 3.
    expect(deferredCloses(card, '2026-06-20', '2026-06-20')).toEqual(['2026-08-02', '2026-09-02', '2026-10-03'])
    // Bought Jul 1 (on the printed close): still its own close.
    expect(deferredCloses(card, '2026-07-01', '2026-06-20')).toEqual(['2026-08-02', '2026-09-02', '2026-10-03'])
  })
})
