import type { Account } from '../types/api'
import type { CurrencyCode } from './currency'
import { ACCOUNT_TYPE_GROUP } from './accountGroups'

/** One currency's accounts added up. */
export interface AccountTotals {
  currency: CurrencyCode
  /** Every account but cards and loans. */
  have: number
  /** Cards and loans, as what is owed: below zero when more is paid ahead than owed. */
  owe: number
  /** `have` less `owe`: the sum of every balance, as Home's net worth is. */
  net: number
}

/**
 * Adds accounts up, each currency on its own and to the centavo: `defaultCurrency` first, then by code. A currency no
 * account is in has no row. Which accounts count (the active ones) is the caller's to choose.
 */
export function accountTotals(
  accounts: ReadonlyArray<Pick<Account, 'account_type' | 'balance' | 'currency'>>,
  defaultCurrency: CurrencyCode,
): AccountTotals[] {
  const cents = new Map<CurrencyCode, { have: number; owe: number }>()
  for (const { account_type: type, balance, currency } of accounts) {
    const row = cents.get(currency) ?? { have: 0, owe: 0 }
    const group = ACCOUNT_TYPE_GROUP[type]
    if (group === 'credit' || group === 'loan') row.owe -= Math.round(balance * 100)
    else row.have += Math.round(balance * 100)
    cents.set(currency, row)
  }
  return [...cents]
    .sort(([a], [b]) => Number(b === defaultCurrency) - Number(a === defaultCurrency) || a.localeCompare(b))
    // `|| 0`: a sum of nothing owed is 0, never -0.
    .map(([currency, { have, owe }]) => ({ currency, have: have / 100 || 0, owe: owe / 100 || 0, net: (have - owe) / 100 || 0 }))
}
