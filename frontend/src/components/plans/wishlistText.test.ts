// STU-993: whether an outlook is about the wishlist item on screen. Every figure is made up.
import { describe, expect, it } from 'vitest'
import type { WishlistOutlook } from '@tally-trace/shared'
import type { WishlistItem } from '../../store/api'
import { isOutlookOf } from './wishlistText'

const item: WishlistItem = {
  id: 7,
  user_id: 1,
  name: 'Phone',
  estimated_cost: 24000,
  currency: 'PHP',
  priority: 'high',
  is_purchased: false,
  payment_plan: 'installment',
  installment_months: 6,
  created_at: '2026-02-01T09:00:00Z',
}
const outlook: WishlistOutlook = {
  item_id: 7,
  currency: 'PHP',
  payment_plan: 'installment',
  estimated_cost: 24000,
  installment_months: 6,
  monthly_amount: 4000,
  final_amount: 4000,
  months: [],
  disposable_check: { status: 'fits', currency: 'PHP', amount: 4000, monthly_disposable: null, available: 18000, basis: 'free_flow' },
  credit_check: null,
}

describe('isOutlookOf', () => {
  it('knows the outlook of the item as it is, purchased or not', () => {
    expect(isOutlookOf(outlook, item)).toBe(true)
    expect(isOutlookOf(outlook, { ...item, is_purchased: true, installment_entry_id: 77 })).toBe(true)
  })

  it.each<[string, Partial<WishlistItem>]>([
    ['price', { estimated_cost: 24000.01 }],
    ['currency', { currency: 'USD' }],
    ['payment plan', { payment_plan: 'full' }],
    ['months', { installment_months: 12 }],
    ['urgency', { priority: 'critical' }],
    ['id', { id: 8 }],
  ])('turns away the outlook of another %s', (_what, change) => {
    expect(isOutlookOf(outlook, { ...item, ...change })).toBe(false)
  })

  it('takes a rounded price, a null for a field left out, and no basis as the same terms', () => {
    const full: WishlistItem = { ...item, payment_plan: 'full', estimated_cost: 0.1 + 0.2 }
    delete full.installment_months
    const said: WishlistOutlook = { ...outlook, payment_plan: 'full', installment_months: null, estimated_cost: 0.3 }
    expect(isOutlookOf(said, full)).toBe(true)
    expect(isOutlookOf({ ...said, disposable_check: { ...said.disposable_check, basis: undefined } }, { ...full, priority: 'critical' })).toBe(true)
  })

  it('takes another want level as the same terms', () => {
    expect(isOutlookOf(outlook, { ...item, priority: 'low' })).toBe(true)
  })
})
