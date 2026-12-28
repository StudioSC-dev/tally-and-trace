import { useState } from 'react'
import type { Allocation } from '../../store/api'
import { useGetRankedAllocationsQuery, useGetWishlistFreeFlowQuery } from '../../store/api'
import { useCurrency } from '../../hooks/useCurrency'
import { useFirstRead } from '../../hooks/useFirstRead'
import { useKept } from '../../hooks/useKept'
import { viewKey } from '../../store/visitCache'
import { goalTotals } from '../../utils/planTotals'
import { LoadFailed, Outline, RefreshNotice } from '../Kept'
import { FAILED_NOTE, PanelMessage } from '../PanelMessage'
import { SectionIntro } from '../SectionIntro'
import { AllocationsFooter } from './AllocationsFooter'
import type { AllocationList } from './AllocationsFooter'
import type { AllocationNames } from './allocationText'
import { GoalActions } from './GoalActions'
import { GoalRow } from './GoalRow'
import { PlanFigure } from './PlanFigure'
import { RankedGoals } from './RankedGoals'

interface SavingsTabProps extends AllocationNames {
  /** The goals with no place in the order: the paused ones. */
  goals: Allocation[]
  list: AllocationList
  accountsSettled: boolean
  /** Left out for someone who can't add one. */
  onCreate: (() => void) | undefined
  /** Settles with the goal as it is then, or nothing when that was refused. */
  onToggleActive: (goal: Allocation) => Promise<Allocation | null>
  onEdit: (goal: Allocation) => void
  /** Settles with whether it was deleted. */
  onDelete: (goal: Allocation) => Promise<boolean>
}

/** The Savings tab of Plans: what is saved of all targets, the goals in their order, and the paused ones below. */
export function SavingsTab({ goals: others, list, accountsSettled, onCreate, onToggleActive, onEdit, onDelete, ...names }: SavingsTabProps) {
  const { currencyCode } = useCurrency()
  // Read again on a return to the page, not on a switch of tabs within it (STU-970).
  const firstRanked = useFirstRead('allocations/ranked')
  const firstFlow = useFirstRead('wishlist/free-flow')
  const view = useKept(viewKey('allocations/ranked'), useGetRankedAllocationsQuery(undefined, { refetchOnMountOrArgChange: firstRanked }))
  const flowView = useKept(viewKey('wishlist/free-flow'), useGetWishlistFreeFlowQuery(undefined, { refetchOnMountOrArgChange: firstFlow }))
  const goals = view.data?.items
  const flow = flowView.data
  // The goal whose actions are open, as last known: paused or resumed, it leaves one list before it is in the other.
  const [opened, setOpened] = useState<Allocation | null>(null)
  const shown = opened && (others.find((goal) => goal.id === opened.id) ?? goals?.find((goal) => goal.id === opened.id) ?? opened)
  const listFailed = list.loadError && others.length === 0
  const noneAtAll = goals?.length === 0 && others.length === 0 && list.hasLoaded && !list.hasMore && !list.loadError
  // Without an active goal, what the page says depends on whether there are others.
  const undecided = goals?.length === 0 && !list.hasLoaded && !list.loadError

  return (
    <>
      <SectionIntro title="Savings goals" description="When money is short, the goal at the bottom gives way first." />
      <RefreshNotice of={[view, flowView, { data: others.length > 0 ? others : undefined, failed: list.loadError, retrying: list.isReloading, retry: list.reload }]} />
      {view.phase !== 'error' && <PlanFigure totals={goals ? goalTotals(goals, currencyCode) : null} word="saved" />}
      {goals && goals.length > 0 && flowView.phase === 'error' && (
        <LoadFailed message="Couldn't work out what each goal needs a month" onRetry={flowView.retry} retrying={flowView.retrying} stays testId="goals-flow-failed" />
      )}
      {view.phase === 'error' ? (
        <div className="card">
          <PanelMessage
            failed
            icon="warning"
            title="Couldn't load your savings goals"
            note={FAILED_NOTE}
            action={{ label: 'Try again', variant: 'secondary', onClick: view.retry, pending: view.retrying, testId: 'ranked-goals-retry' }}
            testId="ranked-goals-error"
          />
        </div>
      ) : !goals || undecided ? (
        <div className="card"><Outline label="Loading savings goals" className="p-4" /></div>
      ) : noneAtAll ? (
        accountsSettled && (
          <div className="card">
            <PanelMessage icon="savings" title="No savings goals yet" note="Name it, set a date, and see what it takes each month." action={onCreate && { label: 'Add a goal', onClick: onCreate }} testId="ranked-goals-empty" />
          </div>
        )
      ) : goals.length === 0 ? (
        <p className="text-sm text-muted" data-testid="ranked-goals-empty">No active savings goals. A new one joins here, at the bottom.</p>
      ) : (
        <div className="card">
          <RankedGoals goals={goals} flow={flow} onOpen={setOpened} />
        </div>
      )}

      {listFailed ? (
        <LoadFailed message="Couldn't load your other savings goals" onRetry={list.reload} retrying={list.isReloading} stays testId="allocations-load-error" />
      ) : !list.hasLoaded ? (
        <Outline label="Loading your other savings goals" testId="allocations-outline" />
      ) : others.length > 0 ? (
        <section className="space-y-3" aria-label="Other savings goals">
          <ul className="card" data-testid="other-goals">
            {others.map((goal) => <GoalRow key={goal.id} goal={goal} onOpen={() => setOpened(goal)} />)}
          </ul>
        </section>
      ) : (
        !noneAtAll && <p className="text-sm text-muted">No paused or other savings goals. Your active goals are in the ranked list above.</p>
      )}
      <AllocationsFooter list={list} count={others.length} noun="savings goal" />

      {shown && (
        <GoalActions
          key={shown.id}
          goal={shown}
          flow={flow?.goals.find((entry) => entry.allocation_id === shown.id)}
          {...names}
          onClose={() => setOpened(null)}
          onToggleActive={() => onToggleActive(shown).then((now) => now && setOpened((last) => (last?.id === now.id ? now : last)))}
          onEdit={() => {
            setOpened(null)
            onEdit(shown)
          }}
          onDelete={() => void onDelete(shown).then((deleted) => deleted && setOpened(null))}
        />
      )}
    </>
  )
}
