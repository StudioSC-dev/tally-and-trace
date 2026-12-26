import type { Account } from '../store/api'

/** Allocations are private to their owner, so only the caller's own accounts can back one. */
export const ownAccountsOf = (accounts: readonly Account[]): Account[] => accounts.filter((a) => a.my_role === 'owner')

/** Whether the caller could save an allocation: it needs an account of their own. */
export const canAllocate = (accounts: readonly Account[]): boolean => ownAccountsOf(accounts).length > 0
