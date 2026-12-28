import type { PaginatedResponse } from '@tally-trace/shared'
import type { Allocation } from '../../store/api'
import { useGetAllocationsQuery } from '../../store/api'
import { useCurrency } from '../../hooks/useCurrency'
import { useFirstRead } from '../../hooks/useFirstRead'
import { useKept } from '../../hooks/useKept'
import type { Kept } from '../../hooks/useKept'
import { viewKey } from '../../store/visitCache'
import { budgetTotals } from '../../utils/planTotals'
import type { PlanTotal } from '../../utils/planTotals'
import { LoadFailed, Outline, RefreshNotice } from '../Kept'
import { FAILED_NOTE, PanelMessage } from '../PanelMessage'
import { SectionIntro } from '../SectionIntro'
import { AllocationsFooter } from './AllocationsFooter'
import type { AllocationList } from './AllocationsFooter'
import type { AllocationNames } from './allocationText'
import { BudgetCard } from './BudgetCard'
import type { BudgetActions } from './BudgetCard'
import { PlanFigure } from './PlanFigure'

interface BudgetsTabProps extends AllocationNames, BudgetActions {
  budgets: Allocation[]
  list: AllocationList
  accountsSettled: boolean
  /** Left out for someone who can't add one. */
  onCreate: (() => void) | undefined
}

const ALL_ACTIVE = { allocation_type: 'budget', is_active: true, limit: 1000 } as const

/**
 * What is left of all the active budgets. The cards come a page at a time, so while more are to come the rest are read
 * for it on their own (`rest`); a budget on screen counts as its card shows it. Null while that can't be said.
 */
function useBudgetTotals(budgets: Allocation[], list: AllocationList): { totals: PlanTotal[] | null; rest: Kept<PaginatedResponse<Allocation>> | null } {
  const { currencyCode } = useCurrency()
  const partial = list.hasLoaded && list.shown < list.total
  const first = useFirstRead('allocations/budgets')
  const rest = useKept(viewKey('allocations/budgets'), useGetAllocationsQuery(ALL_ACTIVE, { skip: !partial, refetchOnMountOrArgChange: first }))
  if (!list.hasLoaded) return { totals: null, rest: null }
  if (!partial) return { totals: budgetTotals(budgets, currencyCode), rest: null }
  if (rest.data === undefined || rest.data.has_more) return { totals: null, rest }
  const shown = new Map(budgets.map((budget) => [budget.id, budget]))
  return { totals: budgetTotals(rest.data.items.map((budget) => shown.get(budget.id) ?? budget), currencyCode), rest }
}

/** The Budgets tab of Plans: what is left of them all, then each as a card that opens in place. */
export function BudgetsTab({ budgets, list, accountsSettled, onCreate, ...card }: BudgetsTabProps) {
  const { totals, rest } = useBudgetTotals(budgets, list)
  const none = budgets.length === 0
  const restFailed = rest !== null && rest.data === undefined && (rest.failed || rest.refused)
  return (
    <>
      <SectionIntro title="Budgets" description="What is left to spend in each period." />
      <RefreshNotice of={[{ data: none ? undefined : budgets, failed: list.loadError, retrying: list.isReloading, retry: list.reload }, ...(rest ? [rest] : [])]} />
      {none && list.loadError ? (
        <div className="card">
          <PanelMessage
            failed
            icon="warning"
            title="Couldn't load your budgets"
            note={FAILED_NOTE}
            action={{ label: 'Try again', variant: 'secondary', onClick: list.reload, pending: list.isReloading, testId: 'allocations-retry' }}
            testId="allocations-load-error"
          />
        </div>
      ) : restFailed ? (
        <LoadFailed message="Couldn't add up your budgets" onRetry={rest.retry} retrying={rest.retrying} stays testId="budgets-total-failed" />
      ) : (
        <PlanFigure totals={totals} word="left" failed={rest?.data?.has_more} />
      )}
      {!list.hasLoaded ? (
        <Outline label="Loading your budgets" testId="allocations-outline" />
      ) : none ? (
        !list.loadError && accountsSettled && !list.hasMore && (
          <div className="card">
            <PanelMessage icon="budget" title="No budgets yet" note="Set one to see what's left before you spend it." action={onCreate && { label: 'Set a budget', onClick: onCreate }} testId="budgets-empty" />
          </div>
        )
      ) : (
        <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-2" data-testid="budget-cards">
          {budgets.map((budget) => <BudgetCard key={budget.id} budget={budget} {...card} />)}
        </div>
      )}
      <AllocationsFooter list={list} count={budgets.length} noun="budget" />
    </>
  )
}
