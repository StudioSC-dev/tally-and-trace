import { useId } from 'react'
import { categoryOptionLabel } from '@tally-trace/shared'
import type { Allocation, Category } from '../../store/api'
import { formatSigned } from '../../utils/amount'
import { BudgetFigures } from '../BudgetFigures'
import { Button } from '../Button'
import { Dialog } from '../Dialog'
import { Icon } from '../Icon'
import { SkeletonRows } from '../Loading'
import type { AllocationNames } from './AllocationCard'
import { budgetAccountLabel, excludedCurrenciesNote, formatBudgetCadenceLabel, formatBudgetPeriodEndLabel, formatDateLabel } from './allocationText'

interface AllocationActionsProps extends AllocationNames {
  allocation: Allocation
  /** How reading a budget again went, as its actions opened. */
  snapshotRead: 'loading' | 'ok' | 'error'
  onRetrySnapshot: () => void
  onClose: () => void
  onHistory: (allocation: Allocation) => void
  onToggleActive: (allocation: Allocation) => void
  onEdit: (allocation: Allocation) => void
  onDelete: (id: number) => void
}

/** An allocation's figures and everything that can be done to it. */
export function AllocationActions({
  allocation: actionAllocation, accountsById, categories, categoriesById, snapshotRead, onRetrySnapshot, onClose, onHistory, onToggleActive, onEdit, onDelete,
}: AllocationActionsProps) {
  const actionsTitleId = useId()
  const actionAllocationConfig = (actionAllocation.configuration ?? {}) as Record<string, unknown>
  const actionAllocationIsBudget = actionAllocation.allocation_type === 'budget'
  const actionBudgetCadenceLabel =
    actionAllocationIsBudget && actionAllocation.period_frequency
      ? formatBudgetCadenceLabel(actionAllocation.period_frequency)
      : undefined
  const actionBudgetPeriodStartLabel =
    actionAllocationIsBudget && actionAllocation.period_start
      ? formatDateLabel(actionAllocation.period_start)
      : undefined
  const actionBudgetPeriodEndLabel =
    actionAllocationIsBudget && actionAllocation.period_end
      ? formatBudgetPeriodEndLabel(actionAllocation.period_end)
      : undefined
  const actionAllocationTypeLabel = actionAllocationIsBudget
    ? 'Budget Envelope'
    : actionAllocation.allocation_type === 'savings'
    ? 'Savings'
    : actionAllocation.allocation_type === 'goal'
    ? 'Goal'
    : actionAllocation.allocation_type ?? ''
  const actionAllocationAccount = actionAllocation.account_id != null ? accountsById.get(actionAllocation.account_id) ?? null : null
  const actionAllocationCategories = Array.isArray(actionAllocationConfig['category_ids'])
    ? (actionAllocationConfig['category_ids'] as unknown[])
        .map((value) => {
          const id = Number(value)
          if (Number.isNaN(id)) {
            return null
          }
          return categoriesById.get(id) ?? null
        })
        .filter((category): category is Category => Boolean(category))
    : []

  return (
    <Dialog onClose={onClose} closesOutside aria-labelledby={actionsTitleId} width="max-w-2xl" className="dialog-pad">
        <div className="flex items-start justify-between gap-4">
            <div>
            <h2 id={actionsTitleId} className="text-xl font-semibold text-ink">{actionAllocation.name}</h2>
            <p className="text-sm text-muted">{actionAllocationTypeLabel}</p>
            {!actionAllocationIsBudget && actionAllocationAccount && (
              <p className="text-sm text-muted">{actionAllocationAccount.name}</p>
            )}
            {actionAllocationIsBudget && actionAllocationCategories.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2 text-xs">
                {actionAllocationCategories.map((category) => (
                  <span
                    key={category.id}
                    className="inline-flex items-center gap-1 rounded px-2 py-1 text-warn"
                  >
                    {categoryOptionLabel(category, categories)}
                  </span>
                ))}
            </div>
            )}
            {actionAllocationIsBudget && (
              <div className="mt-2 flex flex-wrap gap-2 text-xs text-body">
                {actionBudgetCadenceLabel && (
                  <span className="inline-flex items-center gap-1 rounded bg-sunken px-2 py-1">
                    Cadence: {actionBudgetCadenceLabel}
                  </span>
                )}
                {actionBudgetPeriodStartLabel && (
                  <span className="inline-flex items-center gap-1 rounded bg-sunken px-2 py-1">
                    Starts {actionBudgetPeriodStartLabel}
                  </span>
                )}
                {actionBudgetPeriodEndLabel && (
                  <span className="inline-flex items-center gap-1 rounded bg-sunken px-2 py-1">
                    Ends {actionBudgetPeriodEndLabel}
                  </span>
                )}
                <span className="inline-flex items-center gap-1 rounded bg-sunken px-2 py-1" data-testid="snapshot-accounts">
                  Accounts: {budgetAccountLabel(actionAllocation, accountsById)}
                </span>
                {actionAllocation.carry_over_from != null && (
                  <span className="inline-flex items-center gap-1 rounded bg-sunken px-2 py-1" data-testid="snapshot-carry-chip">
                    Carry over on
                  </span>
                )}
              </div>
            )}
          </div>
              <button
            onClick={onClose}
            className="tap-target text-muted hover:text-body transition-colors duration-200"
            aria-label="Close allocation actions modal"
              >
            <Icon name="close" />
              </button>
            </div>
            
        <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="rounded border border-line p-4">
            <h3 className="text-sm font-semibold text-body">
              {actionAllocationIsBudget ? 'Budget snapshot' : 'Current progress'}
            </h3>
            {actionAllocationIsBudget ? (
              snapshotRead === 'error' ? (
                <div className="mt-2 space-y-3" role="alert" data-testid="snapshot-error">
                  <p className="text-sm text-danger">Could not refresh this envelope. Its figures are hidden until it loads.</p>
                  <Button variant="secondary" onClick={() => onRetrySnapshot()}>Retry</Button>
                </div>
              ) : snapshotRead === 'loading' ? (
                <div className="mt-2" data-testid="snapshot-loading">
                  <SkeletonRows rows={3} />
                </div>
              ) : (
                <div className="mt-2">
                  <BudgetFigures allocation={actionAllocation} prefix="snapshot" spentLabel="Spent" />
                </div>
              )
            ) : (
              <>
                <p className="mt-2 text-lg font-bold text-ink">{formatSigned(actionAllocation.current_amount, actionAllocation.currency)}</p>
                {excludedCurrenciesNote(actionAllocation) && (
                  <p className="text-xs text-warn">{excludedCurrenciesNote(actionAllocation)}</p>
                )}
                {actionAllocation.target_amount && (
                  <>
                    <p className="text-sm text-muted">Target {formatSigned(actionAllocation.target_amount, actionAllocation.currency)}</p>
                    <div className="mt-2 w-full bg-sunken rounded-full h-2">
                      <div
                        className="bg-ink h-2 rounded-full transition-all duration-300"
                        style={{
                          width: `${Math.min(
                            (actionAllocation.current_amount / actionAllocation.target_amount) * 100,
                            100
                          )}%`,
                        }}
                      />
                    </div>
                    <p className="mt-1 text-xs text-muted text-right">
                      {Math.min((actionAllocation.current_amount / actionAllocation.target_amount) * 100, 999).toFixed(1)}% funded
                    </p>
                  </>
                )}
              </>
            )}
          </div>

          <div className="rounded border border-line p-4">
            <h3 className="text-sm font-semibold text-body">Details</h3>
            {actionAllocation.monthly_target != null && !actionAllocationIsBudget && (
              <p className="mt-2 text-sm text-muted">Monthly target {formatSigned(actionAllocation.monthly_target, actionAllocation.currency)}</p>
            )}
            {actionAllocation.target_date && !actionAllocationIsBudget && (
              <p className="mt-1 text-sm text-muted">Target date {new Date(actionAllocation.target_date).toLocaleDateString()}</p>
            )}
            <p
              className={`mt-2 inline-flex items-center gap-2 rounded px-3 py-1 text-sm font-medium ${ actionAllocation.is_active ? 'text-ink' : 'bg-sunken text-body' }`}
            >
              {actionAllocation.is_active ? 'Active' : 'Paused'}
            </p>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {actionAllocationIsBudget && (
            <Button
              variant="secondary"
              onClick={() => {
                onHistory(actionAllocation)
                onClose()
              }}
              className="flex min-h-11 py-2.5 sm:col-span-2"
              data-testid="open-budget-history"
            >
              <Icon name="forecast" />
              View period history
            </Button>
          )}
              <Button
            variant="secondary"
            onClick={() => onToggleActive(actionAllocation)}
            className="flex min-h-11 py-2.5"
          >
            <Icon name={actionAllocation.is_active ? 'pause' : 'play'} />
            <span>{actionAllocation.is_active ? 'Pause allocation' : 'Resume allocation'}</span>
              </Button>
              <Button
            variant="primary"
            onClick={() => onEdit(actionAllocation)}
            className="flex min-h-11 py-2.5"
          >
            <Icon name="edit" />
            Edit allocation
          </Button>
          <Button
            variant="danger"
            onClick={() => onDelete(actionAllocation.id)}
            className="flex min-h-11 py-2.5 sm:col-span-2"
          >
            <Icon name="delete" />
            Delete allocation
              </Button>
            </div>
    </Dialog>
  )
}
