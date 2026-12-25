import type { Allocation } from '@tally-trace/shared'
import { budgetFigures, estimateLabel, estimateOf } from './budgetFigures'
import type { CurrencyCode } from './currency'

/** What a tab of Plans leads with, in one currency: `part` of `whole`. */
export interface PlanTotal {
  currency: CurrencyCode
  part: number
  whole: number
  /** What a missing exchange rate leaves out of it. */
  note: string | null
}

/** One line for each currency, never one sum: the main currency first, and the others as they come. */
function byCurrency<T extends { currency: CurrencyCode }>(items: readonly T[], main: CurrencyCode, total: (items: T[]) => Omit<PlanTotal, 'currency'>): PlanTotal[] {
  const currencies = [...new Set(items.map((item) => item.currency))].sort((a, b) => Number(b === main) - Number(a === main))
  return currencies.map((currency) => ({ currency, ...total(items.filter((item) => item.currency === currency)) }))
}

// To the centavo: a sum of centavos can be a hair off.
const sum = (amounts: readonly number[]): number => Math.round(amounts.reduce((all, amount) => all + amount, 0) * 100) / 100

/** What is left of the active budgets that have a limit, in their current periods. An overspent one counts below zero. */
export function budgetTotals(allocations: readonly Allocation[], main: CurrencyCode): PlanTotal[] {
  const limited = allocations
    .filter((allocation) => allocation.allocation_type === 'budget' && allocation.is_active)
    .flatMap((allocation) => {
      const { available, spent, ...estimate } = budgetFigures(allocation)
      return available === null ? [] : [{ currency: allocation.currency, available, spent, ...estimate }]
    })
  return byCurrency(limited, main, (budgets) => ({
    part: sum(budgets.map(({ available, spent }) => available - spent)),
    whole: sum(budgets.map(({ available }) => available)),
    note: estimateLabel(estimateOf({
      complete: !budgets.some((budget) => budget.isEstimate),
      missing: budgets.flatMap((budget) => budget.estimateCurrencies),
    })),
  }))
}

/** What is saved of the active goals' targets. A goal with no target isn't in it. */
export function goalTotals(goals: readonly Allocation[], main: CurrencyCode): PlanTotal[] {
  const aimed = goals.filter((goal) => goal.is_active && goal.allocation_type !== 'budget' && (goal.target_amount ?? 0) > 0)
  return byCurrency(aimed, main, (own) => {
    const missing = new Set(own.flatMap((goal) => (goal.current_amount_complete === false ? goal.current_amount_missing ?? [] : [])))
    return {
      part: sum(own.map((goal) => goal.current_amount)),
      whole: sum(own.map((goal) => goal.target_amount ?? 0)),
      note: missing.size > 0 ? `Excludes ${[...missing].join(', ')}: no exchange rate yet` : null,
    }
  })
}
