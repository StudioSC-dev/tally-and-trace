import { useState } from 'react'
import type { CurrencyCode } from '../utils/currency'

/** The currency to read in, of those on offer: the one chosen, else the first, else `fallback`. */
export const currencyIn = (choice: CurrencyCode | null, offered: readonly CurrencyCode[] | undefined, fallback: CurrencyCode): CurrencyCode =>
  choice !== null && offered?.includes(choice) ? choice : offered?.[0] ?? fallback

/**
 * The currency a projection is read in. Defaults to `currencies[0]` (the user's default
 * currency, or the first one they hold when it holds nothing); a choice that stops being
 * on offer falls back to it.
 */
export function useSelectedCurrency(
  currencies: CurrencyCode[] | undefined,
  fallback: CurrencyCode,
): [CurrencyCode, (currency: CurrencyCode) => void] {
  const [choice, setChoice] = useState<CurrencyCode | null>(null)
  return [currencyIn(choice, currencies, fallback), setChoice]
}
