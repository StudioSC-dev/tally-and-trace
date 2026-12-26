import { describe, expect, it } from 'vitest'
import { amountField, amountsOncePosted, amountsOnAccount, plannedAbroad } from './entryAmount'

describe('the amount box', () => {
  it('is the actual amount once posted, and the planned one before', () => {
    expect(amountField(true)).toBe('amount')
    expect(amountField(false)).toBe('projected_amount')
  })

  describe('when Posted changes in one currency', () => {
    it('keeps its number, in place of any the other field had', () => {
      expect(amountsOncePosted({ is_posted: true, amount: 195, projected_amount: 150 }, false, true)).toEqual({ is_posted: false, amount: 195, projected_amount: 195 })
      expect(amountsOncePosted({ is_posted: false, amount: 195, projected_amount: 150 }, true, true)).toEqual({ is_posted: true, amount: 150, projected_amount: 150 })
    })

    it('stays empty when it is', () => {
      expect(amountsOncePosted({ is_posted: false, amount: 195, projected_amount: undefined }, true, true)).toEqual({ is_posted: true, amount: undefined, projected_amount: undefined })
    })
  })

  describe('when Posted changes between two currencies', () => {
    it('shows the number the other field had, or nothing', () => {
      const planned = amountsOncePosted({ is_posted: true, amount: 560, projected_amount: 10 }, false, false)
      expect(planned[amountField(planned.is_posted)]).toBe(10)
      const posted = amountsOncePosted(planned, true, false)
      expect(posted[amountField(posted.is_posted)]).toBe(560)
      const never = amountsOncePosted({ is_posted: false, amount: undefined, projected_amount: 10 }, true, false)
      expect(never).toEqual({ is_posted: true, amount: undefined, projected_amount: 10 })
    })
  })

  it('changes nothing when Posted is what it was', () => {
    expect(amountsOncePosted({ is_posted: true, amount: 195, projected_amount: 150 }, true, true)).toEqual({ is_posted: true, amount: 195, projected_amount: 150 })
  })

  describe('when the account changes', () => {
    const toDollars = { from: 'PHP', to: 'USD' }

    it('takes the currency along in a new entry, and leaves one picked by hand or stored', () => {
      expect(amountsOnAccount({ is_posted: false, projected_amount: 100, projected_currency: 'PHP' }, { ...toDollars, follows: true }).projected_currency).toBe('USD')
      expect(amountsOnAccount({ is_posted: false, projected_amount: 100, projected_currency: 'JPY' }, { ...toDollars, follows: false }).projected_currency).toBe('JPY')
    })

    it('keeps the number in the box, and drops one out of sight that was in the old currency', () => {
      expect(amountsOnAccount({ is_posted: false, amount: 560, projected_amount: 10, projected_currency: 'JPY' }, { ...toDollars, follows: false })).toEqual({ amount: undefined, projected_amount: 10, projected_currency: 'JPY' })
      expect(amountsOnAccount({ is_posted: true, amount: 560, projected_amount: 560, projected_currency: 'PHP' }, { ...toDollars, follows: true })).toEqual({ amount: 560, projected_amount: undefined, projected_currency: 'USD' })
      expect(amountsOnAccount({ is_posted: true, amount: 560, projected_amount: 10, projected_currency: 'JPY' }, { ...toDollars, follows: false })).toEqual({ amount: 560, projected_amount: 10, projected_currency: 'JPY' })
    })

    it('drops nothing between two accounts in one currency', () => {
      expect(amountsOnAccount({ is_posted: false, amount: 560, projected_amount: 10, projected_currency: 'USD' }, { from: 'PHP', to: 'PHP', follows: false })).toEqual({ amount: 560, projected_amount: 10, projected_currency: 'USD' })
    })
  })

  it('sends a planned amount with a new posted entry only when it was typed in another currency', () => {
    expect(plannedAbroad(10, 'USD', 'PHP')).toBe(10)
    expect(plannedAbroad(100, 'PHP', 'PHP')).toBeUndefined()
    expect(plannedAbroad(0, 'USD', 'PHP')).toBeUndefined()
    expect(plannedAbroad(undefined, 'USD', 'PHP')).toBeUndefined()
  })
})
