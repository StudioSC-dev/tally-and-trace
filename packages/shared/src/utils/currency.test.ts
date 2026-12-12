import { describe, expect, it } from 'vitest'
import {
  CURRENCY_CONFIGS,
  SUPPORTED_CURRENCIES,
  formatCurrency,
  getCurrencyLogoSymbol,
} from './currency'

describe('TWD (New Taiwan Dollar)', () => {
  it('has the NT$ config', () => {
    expect(CURRENCY_CONFIGS.TWD).toEqual({
      symbol: 'NT$',
      position: 'before',
      decimalPlaces: 2,
      thousandsSeparator: ',',
      decimalSeparator: '.',
    })
  })

  it('formats with the symbol before and two decimals', () => {
    expect(formatCurrency(1234.5, 'TWD')).toBe('NT$1,234.50')
  })

  it('has a logo symbol', () => {
    expect(getCurrencyLogoSymbol('TWD')).toBe('NT$')
  })

  it('is supported, after SGD', () => {
    expect(SUPPORTED_CURRENCIES).toContain('TWD')
    expect(SUPPORTED_CURRENCIES.indexOf('TWD')).toBe(SUPPORTED_CURRENCIES.indexOf('SGD') + 1)
    expect(Object.keys(CURRENCY_CONFIGS).sort()).toEqual([...SUPPORTED_CURRENCIES].sort())
  })
})
