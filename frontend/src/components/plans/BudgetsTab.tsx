import type { Allocation } from '../../store/api'
import { SectionIntro } from '../SectionIntro'
import { AllocationCard } from './AllocationCard'
import type { AllocationNames } from './AllocationCard'
import { AllocationSection } from './AllocationSection'
import type { AllocationList } from './AllocationSection'

interface BudgetsTabProps extends AllocationNames {
  budgets: Allocation[]
  list: AllocationList
  accountsSettled: boolean
  /** Left out for someone who can't add one. */
  onCreate: (() => void) | undefined
  onOpen: (allocation: Allocation) => void
}

/** The Budgets tab of Plans. */
export function BudgetsTab({ budgets, list, accountsSettled, onCreate, onOpen, ...names }: BudgetsTabProps) {
  return (
    <>
      <SectionIntro title="Budget envelopes" description="Monthly spending limits by category." />
      <AllocationSection
        allocations={budgets}
        emptyMessage="No budget envelopes yet. Create one to keep monthly spending in check."
        emptyAction="Create a budget envelope"
        list={list}
        accountsSettled={accountsSettled}
        onCreate={onCreate}
        renderCard={(allocation) => <AllocationCard key={allocation.id} allocation={allocation} {...names} onOpen={onOpen} />}
      />
    </>
  )
}
