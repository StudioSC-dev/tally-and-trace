import type { Account } from '../store/api'
import { formatBalance } from './amount'
import type { CurrencyCode } from './currency'

/** An account's balance as a person reads it: a word for what it is, and the amount. */
export interface BalanceWords {
  label: 'Balance' | 'Owed' | 'Paid ahead'
  text: string
  /** Below zero on an account that shouldn't be: the one time it is red. */
  negative: boolean
}

/**
 * A card or a loan says what is owed, or paid ahead, with no minus sign: owing on one isn't a fault. Every other account
 * shows its balance with its sign.
 */
export function balanceWords({ account_type: type, balance, currency }: Pick<Account, 'account_type' | 'balance' | 'currency'>): BalanceWords {
  const signed = formatBalance(balance, currency as CurrencyCode)
  const below = signed.startsWith('−')
  if (type !== 'credit' && type !== 'loan') return { label: 'Balance', text: signed, negative: below }
  const text = formatBalance(Math.abs(balance), currency as CurrencyCode)
  // An amount that rounds to zero is written as zero, so it is owed like zero.
  const ahead = balance > 0 && text !== formatBalance(0, currency as CurrencyCode)
  return { label: ahead ? 'Paid ahead' : 'Owed', text, negative: false }
}
