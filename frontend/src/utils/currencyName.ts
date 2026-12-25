import type { CurrencyCode } from './currency'

/** Money in `currency`, as it reads within a sentence: `US dollars`, `Philippine pesos`, `euros`. */
export const manyOf = (currency: CurrencyCode): string =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency, currencyDisplay: 'name' }).formatToParts(2).find(({ type }) => type === 'currency')?.value ?? currency
