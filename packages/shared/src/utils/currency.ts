/**
 * Get the currency symbol for logo or branding use (single character or short string)
 */
export function getCurrencyLogoSymbol(currencyCode?: string): string {
  switch (currencyCode) {
    case 'USD': return '$'
    case 'PHP': return '₱'
    case 'EUR': return '€'
    case 'GBP': return '£'
    case 'JPY': return '¥'
    case 'AUD': return 'A$'
    case 'CAD': return 'C$'
    case 'CHF': return 'CHF'
    case 'CNY': return '¥'
    case 'SGD': return 'S$'
    case 'TWD': return 'NT$'
    default: return '₱'
  }
}

export type CurrencyCode =
  | 'PHP'
  | 'USD'
  | 'EUR'
  | 'GBP'
  | 'JPY'
  | 'AUD'
  | 'CAD'
  | 'CHF'
  | 'CNY'
  | 'SGD'
  | 'TWD'

export interface CurrencyConfig {
  symbol: string
  position: 'before' | 'after'
  decimalPlaces: number
  thousandsSeparator: string
  decimalSeparator: string
}

export const CURRENCY_CONFIGS: Record<CurrencyCode, CurrencyConfig> = {
  PHP: {
    symbol: '₱',
    position: 'before',
    decimalPlaces: 2,
    thousandsSeparator: ',',
    decimalSeparator: '.',
  },
  USD: {
    symbol: '$',
    position: 'before',
    decimalPlaces: 2,
    thousandsSeparator: ',',
    decimalSeparator: '.',
  },
  EUR: {
    symbol: '€',
    position: 'after',
    decimalPlaces: 2,
    thousandsSeparator: ' ',
    decimalSeparator: ',',
  },
  GBP: {
    symbol: '£',
    position: 'before',
    decimalPlaces: 2,
    thousandsSeparator: ',',
    decimalSeparator: '.',
  },
  JPY: {
    symbol: '¥',
    position: 'before',
    decimalPlaces: 0,
    thousandsSeparator: ',',
    decimalSeparator: '.',
  },
  AUD: {
    symbol: 'A$',
    position: 'before',
    decimalPlaces: 2,
    thousandsSeparator: ',',
    decimalSeparator: '.',
  },
  CAD: {
    symbol: 'C$',
    position: 'before',
    decimalPlaces: 2,
    thousandsSeparator: ',',
    decimalSeparator: '.',
  },
  CHF: {
    symbol: 'CHF',
    position: 'after',
    decimalPlaces: 2,
    thousandsSeparator: "'",
    decimalSeparator: '.',
  },
  CNY: {
    symbol: '¥',
    position: 'before',
    decimalPlaces: 2,
    thousandsSeparator: ',',
    decimalSeparator: '.',
  },
  SGD: {
    symbol: 'S$',
    position: 'before',
    decimalPlaces: 2,
    thousandsSeparator: ',',
    decimalSeparator: '.',
  },
  TWD: {
    symbol: 'NT$',
    position: 'before',
    decimalPlaces: 2,
    thousandsSeparator: ',',
    decimalSeparator: '.',
  },
}

/**
 * Format a number as currency using the specified currency code
 */
export function formatCurrency(amount: number, currencyCode: CurrencyCode): string {
  const config = CURRENCY_CONFIGS[currencyCode]

  const formattedNumber = amount.toLocaleString('en-US', {
    minimumFractionDigits: config.decimalPlaces,
    maximumFractionDigits: config.decimalPlaces,
    useGrouping: true,
  })

  let formatted = formattedNumber

  if (config.thousandsSeparator !== ',') {
    formatted = formatted.replace(/,/g, config.thousandsSeparator)
  }
  if (config.decimalSeparator !== '.') {
    formatted = formatted.replace(/\./g, config.decimalSeparator)
  }

  if (config.position === 'before') {
    return `${config.symbol}${formatted}`
  } else {
    return `${formatted} ${config.symbol}`
  }
}

/**
 * Format a fixed-point decimal string (`"-1234.50"`, always two places) as currency without
 * going through a number, so every cent survives (`"80000000000000.01"` stays exact). Rounds
 * half up for a currency with no decimal places. Throws on any other input.
 */
export function formatCurrencyExact(value: string, currencyCode: CurrencyCode): string {
  const config = CURRENCY_CONFIGS[currencyCode]
  const match = /^(-?)(\d+)\.(\d{2})$/.exec(value)
  if (!match) throw new Error(`Not a fixed-point amount: ${value}`)
  const sign = match[1]
  let whole = match[2]
  const cents = match[3]

  let digits: string
  if (config.decimalPlaces === 0) {
    whole = (BigInt(whole) + (Number(cents) >= 50 ? 1n : 0n)).toString()
    digits = whole.replace(/\B(?=(\d{3})+(?!\d))/g, config.thousandsSeparator)
  } else {
    digits =
      whole.replace(/\B(?=(\d{3})+(?!\d))/g, config.thousandsSeparator) +
      config.decimalSeparator +
      cents
  }

  return config.position === 'before'
    ? `${config.symbol}${sign}${digits}`
    : `${sign}${digits} ${config.symbol}`
}

/**
 * Get currency symbol for a given currency code
 */
export function getCurrencySymbol(currencyCode: CurrencyCode): string {
  return CURRENCY_CONFIGS[currencyCode].symbol
}

/**
 * Get currency configuration for a given currency code
 */
export function getCurrencyConfig(currencyCode: CurrencyCode): CurrencyConfig {
  return CURRENCY_CONFIGS[currencyCode]
}

export const SUPPORTED_CURRENCIES: CurrencyCode[] = [
  'PHP',
  'USD',
  'EUR',
  'GBP',
  'JPY',
  'AUD',
  'CAD',
  'CHF',
  'CNY',
  'SGD',
  'TWD',
]
