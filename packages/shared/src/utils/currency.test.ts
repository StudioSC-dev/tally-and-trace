import { describe, expect, it } from 'vitest'
import {
  CURRENCY_CONFIGS,
  SUPPORTED_CURRENCIES,
  formatCurrency,
  formatCurrencyExact,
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

describe('formatCurrencyExact', () => {
  it('keeps every cent of a very large amount', () => {
    expect(formatCurrencyExact('80000000000000.01', 'PHP')).toBe('₱80,000,000,000,000.01')
  })

  it('formats a small amount like formatCurrency', () => {
    expect(formatCurrencyExact('105.00', 'PHP')).toBe(formatCurrency(105, 'PHP'))
    expect(formatCurrencyExact('1234.50', 'TWD')).toBe('NT$1,234.50')
  })

  it('puts the sign after the symbol', () => {
    expect(formatCurrencyExact('-1.00', 'PHP')).toBe('₱-1.00')
  })

  it('rounds half up for a currency with no decimal places', () => {
    expect(formatCurrencyExact('1234.49', 'JPY')).toBe('¥1,234')
    expect(formatCurrencyExact('1234.50', 'JPY')).toBe('¥1,235')
    expect(formatCurrencyExact('999.50', 'JPY')).toBe('¥1,000')
  })

  it('throws on a value that is not a two-place decimal string', () => {
    expect(() => formatCurrencyExact('12', 'PHP')).toThrow()
    expect(() => formatCurrencyExact('1.5', 'PHP')).toThrow()
    expect(() => formatCurrencyExact('abc', 'PHP')).toThrow()
  })
})
