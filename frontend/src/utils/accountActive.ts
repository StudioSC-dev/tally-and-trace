import type { Account } from '../store/api'

/**
 * Whether the account is active. An account reached only through someone's Household
 * share (`tag_viewer`) doesn't say, and the Household view lists active accounts only.
 */
export const isAccountActive = (account: Pick<Account, 'is_active'>): boolean => account.is_active !== false
