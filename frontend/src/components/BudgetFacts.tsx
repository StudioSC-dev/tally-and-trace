// What a budget's row says of its limit, on Plans and on Home: the same words for the same figures (`budgetFigures`).
import type { BudgetFigures } from '../utils/budgetFigures'
import { BudgetUsageBar } from './BudgetUsageBar'

interface FactProps {
  figures: BudgetFigures
  /** Writes an amount in the budget's own currency. */
  money: (amount: number) => string
}

/** What it says first: what is left, or by how much it is over. A budget without a limit says what is spent. `none`: the words for nothing left of nothing. */
export function BudgetLeft({ figures, money, none = '0 left' }: FactProps & { none?: string }) {
  if (figures.state === 'unlimited') return <><span data-testid="card-spent">{money(figures.spent)}</span> spent</>
  if (figures.state === 'over') return <span className="text-danger" data-testid="card-over">Over by {money(figures.over)}</span>
  if (figures.state === 'zero') return <span data-testid="card-zero">{none}</span>
  return <><span data-testid="card-remaining">{money(figures.remaining)}</span> left</>
}

/** What is spent of what there is: the limit with what it carried in. */
export function BudgetSpent({ figures: { available, spent, carryIn }, money }: FactProps) {
  if (available === null) return <span>No limit</span>
  return <span><span data-testid="card-spent">{money(spent)}</span> of {money(available)}{carryIn !== 0 && ' available'}</span>
}

/** The same as a bar, for a budget with anything to spend. */
export function BudgetBar({ figures: { available, spent } }: Pick<FactProps, 'figures'>) {
  return available !== null && available > 0 ? <BudgetUsageBar spent={spent} limit={available} /> : null
}
