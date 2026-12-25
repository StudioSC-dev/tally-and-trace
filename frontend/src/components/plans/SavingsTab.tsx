import type { Allocation } from '../../store/api'
import { RankedGoals } from '../RankedGoals'
import { SectionIntro } from '../SectionIntro'
import { AllocationCard } from './AllocationCard'
import type { AllocationNames } from './AllocationCard'
import { AllocationSection } from './AllocationSection'
import type { AllocationList } from './AllocationSection'

interface SavingsTabProps extends AllocationNames {
  /** The goals with no place in the order. */
  goals: Allocation[]
  hasRankedGoals: boolean
  list: AllocationList
  accountsSettled: boolean
  /** Left out for someone who can't add one. */
  onCreate: (() => void) | undefined
  onOpen: (allocation: Allocation) => void
}

/** The Savings tab of Plans. */
export function SavingsTab({ goals, hasRankedGoals, list, accountsSettled, onCreate, onOpen, ...names }: SavingsTabProps) {
  const card = (allocation: Allocation) => <AllocationCard key={allocation.id} allocation={allocation} {...names} onOpen={onOpen} />
  return (
    <>
      <SectionIntro title="Savings & investment targets" description="Long-term goals and rainy-day funds." />
      <RankedGoals renderCard={card} />
      <AllocationSection
        allocations={goals}
        emptyMessage={
          hasRankedGoals
            ? 'No paused or other savings goals. Your active goals are in the ranked list above.'
            : 'No savings or goal envelopes yet. Create one to start building your future plans.'
        }
        emptyAction="Create a savings target"
        list={list}
        accountsSettled={accountsSettled}
        onCreate={onCreate}
        renderCard={card}
      />
    </>
  )
}
