import { describe, expect, it } from 'vitest'
import { CURRENCY_CONFIGS } from '@tally-trace/shared'
import { CURRENCIES } from './signupCurrencies'

describe('signup currency list', () => {
  it('offers the New Taiwan Dollar after the Singapore Dollar', () => {
    const values = CURRENCIES.map((c) => c.value)
    expect(values[values.length - 1]).toBe('TWD')
    expect(values.indexOf('TWD')).toBe(values.indexOf('SGD') + 1)
    expect(CURRENCIES.find((c) => c.value === 'TWD')?.label).toBe('New Taiwan Dollar (TWD)')
  })

  it('offers exactly the currencies the shared config knows', () => {
    expect(CURRENCIES.map((c) => c.value).sort()).toEqual(Object.keys(CURRENCY_CONFIGS).sort())
  })
})
