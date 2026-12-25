import { describe, expect, it } from 'vitest'
import type { AccountType } from '../types/api'
import { accountTotals } from './accountTotals'

const of = (account_type: AccountType, balance: number, currency: 'PHP' | 'USD' | 'EUR' = 'PHP') => ({ account_type, balance, currency })

describe('accountTotals', () => {
  it('has no rows for no accounts', () => {
    expect(accountTotals([], 'PHP')).toEqual([])
  })

  it('adds up what a person has and owes, to the centavo', () => {
    const accounts = [of('checking', 0.1), of('savings', 0.2), of('e_wallet', 1200.55), of('cash', -50.25), of('credit', -6261.75), of('loan', -1000.1)]
    expect(accountTotals(accounts, 'PHP')).toEqual([{ currency: 'PHP', have: 1150.6, owe: 7261.85, net: -6111.25 }])
  })

  it('takes a card paid ahead off what is owed, below zero when nothing else is', () => {
    expect(accountTotals([of('credit', 500), of('loan', -200)], 'PHP')).toEqual([{ currency: 'PHP', have: 0, owe: -300, net: 300 }])
  })

  it('never adds currencies together, the default one first and the rest by code', () => {
    const accounts = [of('checking', 5, 'USD'), of('checking', 7, 'EUR'), of('credit', -2, 'USD'), of('cash', 100)]
    expect(accountTotals(accounts, 'PHP')).toEqual([
      { currency: 'PHP', have: 100, owe: 0, net: 100 },
      { currency: 'EUR', have: 7, owe: 0, net: 7 },
      { currency: 'USD', have: 5, owe: 2, net: 3 },
    ])
  })

  it('writes nothing owed as 0 and not as -0', () => {
    const [row] = accountTotals([of('credit', 0)], 'PHP')
    expect(Object.values(row ?? {}).filter((value) => Object.is(value, -0))).toEqual([])
  })
})
