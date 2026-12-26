import { owedWords } from '@tally-trace/shared'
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
  const money = (amount: number) => formatBalance(amount, currency as CurrencyCode)
  if (type === 'credit' || type === 'loan') return { ...owedWords(balance, money), negative: false }
  const text = money(balance)
  return { label: 'Balance', text, negative: text.startsWith('−') }
}
