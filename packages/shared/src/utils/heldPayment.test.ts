import { describe, expect, it } from 'vitest'
import type { AutopayBlockingPayment, AutopayDueRow } from '../types/api'
import { heldPaymentLink, heldPaymentNotice } from './settlement'

const row = (over: Partial<AutopayDueRow> = {}): AutopayDueRow => ({
  source: 'budget_entry',
  source_id: 1,
  name: 'Rent',
  account_name: 'BPI Checking',
  due_count: 1,
  postable_count: 0,
  oldest: '2026-11-01',
  state: 'held',
  block_reason: 'insufficient_funds',
  ...over,
})

// STU-828: a loan held by a planned payment names it and links to it.
describe('the planned payment that holds a loan', () => {
  const payment = (over: Partial<AutopayBlockingPayment> = {}): AutopayBlockingPayment => ({
    id: 4321,
    description: 'Car Insurance',
    amount: 36803.29,
    currency: 'PHP',
    date: '2026-12-19',
    source_account_name: 'All Access',
    others: 0,
    ...over,
  })
  const loan = (over: Partial<AutopayDueRow> = {}): AutopayDueRow =>
    row({
      source: 'loan',
      source_id: 9,
      name: 'Auto Loan - Sealion 6',
      oldest: '2026-12-04',
      block_reason: 'planned_payment',
      blocking_payment: payment(),
      ...over,
    })
  const TODAY_WORDING = 'Auto Loan - Sealion 6 could not post: a planned payment for it is waiting; record or remove that first'

  it('names the payment, its amount, day and source, and links to it (AC6)', () => {
    expect(heldPaymentNotice(loan())).toBe(
      'Auto Loan - Sealion 6 could not post: Car Insurance (₱36,803.29 on Dec 19, from All Access) is planned as a payment ' +
        "into this loan. Record it, or delete it if it isn't one.",
    )
    // A future-dated payment is listed in the Scheduled view.
    expect(heldPaymentLink(loan(), '2026-12-05')).toEqual({ label: 'Open Car Insurance', edit: 4321, view: 'scheduled' })
    // One dated today or before is in the month's list.
    expect(heldPaymentLink(loan(), '2026-12-19')).toEqual({ label: 'Open Car Insurance', edit: 4321 })
    expect(heldPaymentLink(loan({ blocking_payment: payment({ date: '2026-12-01' }) }), '2026-12-05')).toEqual({
      label: 'Open Car Insurance',
      edit: 4321,
    })
  })

  it('says how many more hold the same due date (AC4 d)', () => {
    expect(heldPaymentNotice(loan({ blocking_payment: payment({ others: 2 }) }))).toBe(
      'Auto Loan - Sealion 6 could not post: Car Insurance (₱36,803.29 on Dec 19, from All Access) (and 2 more) is ' +
        "planned as a payment into this loan. Record it, or delete it if it isn't one.",
    )
    expect(heldPaymentNotice(loan({ blocking_payment: payment({ others: 1 }) }))).toContain('from All Access) (and 1 more) is planned')
  })

  it("keeps today's wording, with no link, when the payment is not named (AC3)", () => {
    expect(heldPaymentNotice(loan({ blocking_payment: null }))).toBe(TODAY_WORDING)
    expect(heldPaymentLink(loan({ blocking_payment: null }), '2026-12-05')).toBeNull()
    expect(heldPaymentNotice(loan({ blocking_payment: undefined }))).toBe(TODAY_WORDING)
    expect(heldPaymentLink(loan({ blocking_payment: undefined }), '2026-12-05')).toBeNull()
  })

  it('leaves every other reason worded as before, with no link (AC5)', () => {
    const before: Record<string, string> = {
      not_cash: 'only a cash expense can be paid by autopay',
      no_account: 'choose an account to pay from first',
      inactive: 'this is paused or finished, so it cannot be paid by autopay',
      spending_wallet: 'spending from a wallet cannot be paid by autopay',
      foreign_currency: 'this is in a different currency than the account it is paid from',
      no_funding_account: 'choose an account to pay this loan from first',
      no_access: 'you cannot pay this from its payment account',
      no_schedule: 'set the first payment date and the payment amount first',
      no_rate: 'set the interest rate first',
      recurring_entry: 'a recurring transfer already pays this loan. End it first, or it would be paid twice',
      insufficient_funds: 'not enough in BPI Checking',
      possible_duplicate: 'a payment that looks the same was already entered by hand',
      needs_amount: 'the last payment is a different amount; record it by hand',
      ambiguous: 'more than one payment is linked to the same day; sort that out first',
      pending_not_editable: 'a pending payment for it cannot be changed by you',
    }
    for (const [reason, text] of Object.entries(before)) {
      // Whether the row carries null or (by mistake) a payment, another reason never names one.
      for (const blocking of [null, payment()]) {
        const held = loan({ block_reason: reason, blocking_payment: blocking })
        expect(heldPaymentNotice(held)).toBe(`Auto Loan - Sealion 6 could not post: ${text}`)
        expect(heldPaymentLink(held, '2026-12-05')).toBeNull()
      }
    }
    // Nothing held, nothing to say or open.
    expect(heldPaymentNotice(loan({ state: 'on', block_reason: null }))).toBeNull()
    expect(heldPaymentLink(loan({ state: 'on', block_reason: null }), '2026-12-05')).toBeNull()
  })
})

// STU-1025: autopay of a shared bill waits for a payment its maker holds on another account.
describe('the planned payment that holds a bill', () => {
  const payment = (over: Partial<AutopayBlockingPayment> = {}): AutopayBlockingPayment => ({
    id: 4321,
    description: 'Water from savings',
    amount: 1000,
    currency: 'PHP',
    date: '2026-10-05',
    source_account_name: 'Private',
    others: 0,
    ...over,
  })
  const bill = (over: Partial<AutopayDueRow> = {}): AutopayDueRow =>
    row({ name: 'Water', oldest: '2026-10-05', block_reason: 'planned_payment', blocking_payment: payment(), ...over })

  it('names the one payment and links to it', () => {
    expect(heldPaymentNotice(bill())).toBe(
      "Water could not post: Water from savings (₱1,000.00 on Oct 5, from Private) is planned as its payment. Record it, or delete it if it isn't one.",
    )
    expect(heldPaymentLink(bill(), '2026-10-18')).toEqual({ label: 'Open Water from savings', edit: 4321 })
  })

  it('says how many more there are for the same date, and opens the one it names', () => {
    const two = bill({ blocking_payment: payment({ others: 1 }) })
    expect(heldPaymentNotice(two)).toBe(
      'Water could not post: Water from savings (₱1,000.00 on Oct 5, from Private) (and 1 more) is planned as its payment. ' +
        "Record it, or delete it if it isn't one.",
    )
    expect(heldPaymentLink(two, '2026-10-18')).toEqual({ label: 'Open Water from savings', edit: 4321 })
  })

  it('opens one dated after today in the Scheduled view', () => {
    const later = bill({ blocking_payment: payment({ date: '2026-10-20' }) })
    expect(heldPaymentNotice(later)).toContain('(₱1,000.00 on Oct 20, from Private) is planned as its payment.')
    expect(heldPaymentLink(later, '2026-10-18')).toEqual({ label: 'Open Water from savings', edit: 4321, view: 'scheduled' })
  })

  it("keeps the general words, with no link, when the payment isn't named", () => {
    const unnamed = bill({ blocking_payment: undefined })
    expect(heldPaymentNotice(unnamed)).toBe('Water could not post: a planned payment for it is waiting; record or remove that first')
    expect(heldPaymentLink(unnamed, '2026-10-18')).toBeNull()
  })
})
