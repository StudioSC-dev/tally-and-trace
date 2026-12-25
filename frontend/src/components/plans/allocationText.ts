import type { Account, Allocation, Category } from '../../store/api'

/** What names an allocation's accounts and categories. */
export interface AllocationNames {
  accountsById: ReadonlyMap<number, Account>
  categories: Category[]
  categoriesById: ReadonlyMap<number, Category>
}

export type AllocationGoalMode = 'target_balance' | 'multi_account' | 'transaction_total'

export const formatBudgetCadenceLabel = (value?: string) => {
  switch (value) {
    case 'daily':
      return 'Daily'
    case 'weekly':
      return 'Weekly'
    case 'monthly':
      return 'Monthly'
    case 'quarterly':
      return 'Quarterly'
    default:
      return undefined
  }
}

export const formatDateLabel = (value?: string) => {
  if (!value) {
    return undefined
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return value
  }
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

export const formatBudgetPeriodEndLabel = (value?: string) => {
  if (!value) {
    return undefined
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return value
  }
  date.setDate(date.getDate() - 1)
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

/** Which currencies a savings figure leaves out, e.g. "Excludes USD: no exchange rate yet"; null when complete. */
export function excludedCurrenciesNote(allocation: Allocation): string | null {
  if (allocation.allocation_type !== 'savings' || allocation.current_amount_complete !== false) return null
  const missing = allocation.current_amount_missing ?? []
  return missing.length > 0 ? `Excludes ${missing.join(', ')}: no exchange rate yet` : null
}

/** The ids a budget or goal is set up with, such as its `account_ids`. */
export function configuredIds(allocation: Allocation, key: 'account_ids' | 'category_ids'): number[] {
  const ids = (allocation.configuration ?? {})[key]
  return Array.isArray(ids) ? ids.map(Number).filter(Number.isFinite) : []
}

/** How much of a goal's target is saved, from 0 up; null for one with no target. */
export const savedPercent = (goal: Allocation): number | null =>
  goal.target_amount ? Math.min(Math.max((goal.current_amount / goal.target_amount) * 100, 0), 999) : null

/** Which accounts a budget counts: its `configuration.account_ids`, or every account when there are none. */
export const budgetAccountLabel = (allocation: Allocation, accountsById: ReadonlyMap<number, Account>): string => {
  const raw = (allocation.configuration ?? {})['account_ids']
  const ids = Array.isArray(raw) ? raw.map((id) => Number(id)).filter((id) => Number.isFinite(id)) : []
  if (ids.length === 0) return 'All accounts'
  return ids.map((id) => accountsById.get(id)?.name ?? `Account ${id}`).join(', ')
}
