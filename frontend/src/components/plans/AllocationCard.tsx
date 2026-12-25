import { categoryOptionLabel } from '@tally-trace/shared'
import type { Account, Allocation, Category } from '../../store/api'
import { formatSigned } from '../../utils/amount'
import { BudgetFigures } from '../BudgetFigures'
import { budgetAccountLabel, excludedCurrenciesNote, formatBudgetCadenceLabel, formatBudgetPeriodEndLabel, formatDateLabel } from './allocationText'
import type { AllocationGoalMode } from './allocationText'

/** What names an allocation's accounts and categories. */
export interface AllocationNames {
  accountsById: ReadonlyMap<number, Account>
  categories: Category[]
  categoriesById: ReadonlyMap<number, Category>
}

interface AllocationCardProps extends AllocationNames {
  allocation: Allocation
  onOpen: (allocation: Allocation) => void
}

/** One budget or savings goal as a card that opens its actions. */
export function AllocationCard({ allocation, accountsById, categories, categoriesById, onOpen }: AllocationCardProps) {
  const account = allocation.account_id != null ? accountsById.get(allocation.account_id) : undefined
  const isBudget = allocation.allocation_type === 'budget'
  const configuration = (allocation.configuration ?? {}) as Record<string, unknown>
  const budgetCadenceLabel = formatBudgetCadenceLabel(allocation.period_frequency)
  const budgetPeriodStartLabel = allocation.period_start ? formatDateLabel(allocation.period_start) : undefined
  const budgetPeriodEndLabel = allocation.period_end ? formatBudgetPeriodEndLabel(allocation.period_end) : undefined
  const budgetScope = isBudget ? budgetAccountLabel(allocation, accountsById) : null
  const savingsProgressPercentage =
    !isBudget && allocation.target_amount
      ? Math.min((allocation.current_amount / allocation.target_amount) * 100, 999)
      : 0
  const budgetCategories = Array.isArray(configuration['category_ids'])
    ? (configuration['category_ids'] as Array<number | string>)
        .map((id) => {
          const parsed = Number(id)
          return Number.isFinite(parsed) ? categoriesById.get(parsed) : undefined
        })
        .filter((category): category is Category => Boolean(category))
    : []
  const goalMode = configuration['goal_mode'] as AllocationGoalMode | undefined
  const linkedAccounts = Array.isArray(configuration['account_ids'])
    ? (configuration['account_ids'] as Array<number | string>)
        .map((id) => {
          const parsed = Number(id)
          return Number.isFinite(parsed) ? accountsById.get(parsed)?.name : undefined
        })
        .filter((name): name is string => Boolean(name))
    : []
  const savingsCategoryId =
    (configuration['savings_category_id'] as number | undefined) ??
    (configuration['category_id'] as number | undefined)
  const savingsCategoryName = savingsCategoryId
    ? categoriesById.get(savingsCategoryId)?.name
    : undefined

  return (
    <article
      data-allocation-id={allocation.id}
      className={`card p-4 sm:p-5 cursor-pointer ${ allocation.is_active ? '' : 'opacity-60' }`}
      onClick={() => onOpen(allocation)}
      role="button"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onOpen(allocation)
        }
      }}
    >
      <div className="flex flex-col gap-4 md:grid md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_160px] md:items-center md:gap-4">
        <div className="space-y-3">
          <div className="flex items-start justify-between gap-3 md:block">
              <div>
              <p className="text-base font-semibold text-ink">{allocation.name}</p>
              <p className="text-sm text-muted capitalize">
                {allocation.allocation_type === 'budget' ? 'Budget Envelope' : allocation.allocation_type}
              </p>
              {!isBudget && account && <p className="text-sm text-body">{account.name}</p>}
                {allocation.description && (
                  <p className="text-sm text-body mt-1">{allocation.description}</p>
                )}
              {allocation.allocation_type === 'budget' && budgetCategories.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2 text-xs">
                  {budgetCategories.map((category) => (
                    <span
                      key={category.id}
                      className="inline-flex items-center gap-1 rounded px-2 py-1 text-warn"
                    >
                      {categoryOptionLabel(category, categories)}
                    </span>
                  ))}
              </div>
              )}
              {isBudget && (
                <div className="mt-2 flex flex-wrap gap-2 text-xs text-body">
                  {budgetCadenceLabel && (
                    <span className="inline-flex items-center gap-1 rounded bg-sunken px-2 py-1">
                      Cadence: {budgetCadenceLabel}
                    </span>
                  )}
                  {budgetPeriodStartLabel && (
                    <span className="inline-flex items-center gap-1 rounded bg-sunken px-2 py-1">
                      Starts {budgetPeriodStartLabel}
                    </span>
                  )}
                  {budgetPeriodEndLabel && (
                    <span className="inline-flex items-center gap-1 rounded bg-sunken px-2 py-1">
                      Ends {budgetPeriodEndLabel}
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1 rounded bg-sunken px-2 py-1" data-testid="card-accounts">
                    Accounts: {budgetScope}
                  </span>
                  {allocation.carry_over_from != null && (
                    <span className="inline-flex items-center gap-1 rounded bg-sunken px-2 py-1" data-testid="card-carry-chip">
                      Carry over on
                    </span>
                  )}
                </div>
              )}
              {allocation.allocation_type === 'savings' && goalMode && (
                <div className="mt-2 flex flex-wrap gap-2 text-xs text-ink">
                  <span className="inline-flex items-center gap-1 rounded px-2 py-1">
                    Goal Mode: {goalMode === 'target_balance'
                      ? 'Target Balance'
                      : goalMode === 'multi_account'
                      ? 'Combined Accounts'
                      : 'Savings Transactions'}
                  </span>
                  {goalMode === 'multi_account' && linkedAccounts.length > 0 && (
                    <span className="inline-flex items-center gap-1 rounded px-2 py-1 text-ink">
                      {linkedAccounts.join(', ')}
                    </span>
                  )}
                  {goalMode === 'transaction_total' && savingsCategoryName && (
                    <span className="inline-flex items-center gap-1 rounded px-2 py-1 text-ink">
                      Savings category: {savingsCategoryName}
                    </span>
                  )}
                </div>
              )}
            </div>
            <span
              className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium ${ allocation.is_active ? 'text-ink' : 'bg-sunken text-body' } md:hidden`}
            >
              {allocation.is_active ? 'Active' : 'Paused'}
            </span>
            </div>
            
          <div className="flex flex-wrap gap-2 text-xs text-body">
            {allocation.target_date && !isBudget && (
              <span className="inline-flex items-center gap-1 px-2 py-1 text-ink">
                Target {new Date(allocation.target_date).toLocaleDateString()}
              </span>
            )}
            {allocation.monthly_target != null && !isBudget && (
              <span className="inline-flex items-center gap-1 px-2 py-1 text-ink">
                Monthly {formatSigned(allocation.monthly_target, allocation.currency)}
              </span>
            )}
          </div>
              </div>
              
        <div className="space-y-2">
          {isBudget ? (
            <BudgetFigures allocation={allocation} prefix="card" spentLabel="Spent this period" />
          ) : (
            <>
              <div className="flex items-center justify-between text-sm text-body">
                <span>Current</span>
                <span className="font-semibold text-ink">{formatSigned(allocation.current_amount, allocation.currency)}</span>
              </div>
              {excludedCurrenciesNote(allocation) && (
                <p className="text-xs text-warn" data-testid="allocation-card-excluded-note">
                  {excludedCurrenciesNote(allocation)}
                </p>
              )}
              {allocation.target_amount && (
                <>
                  <div className="flex items-center justify-between text-sm text-body">
                    <span>Target</span>
                    <span className="font-medium">{formatSigned(allocation.target_amount, allocation.currency)}</span>
                  </div>
                  <div className="w-full bg-sunken rounded-full h-2">
                    <div
                      className="bg-ink h-2 rounded-full transition-all duration-300"
                      style={{ width: `${Math.min(savingsProgressPercentage, 100)}%` }}
                    />
                  </div>
                  <p className="text-right text-xs font-medium text-muted">
                    {savingsProgressPercentage.toFixed(1)}% funded
                  </p>
                </>
              )}
            </>
          )}
        </div>
                  
        <div className="flex flex-wrap justify-end gap-2">
          <span
            className={`hidden md:inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium ${ allocation.is_active ? 'text-ink' : 'bg-sunken text-body' }`}
          >
            {allocation.is_active ? 'Active' : 'Paused'}
          </span>
                  </div>
      </div>
    </article>
  )
}
