import { Link, useNavigate } from '@tanstack/react-router'
import type { Allocation } from '../../store/api'
import type { Kept } from '../../hooks/useKept'
import { useListedAccounts } from '../../hooks/useListedAccount'
import { formatSigned } from '../../utils/amount'
import { budgetFigures, budgetLimit, estimateLabel } from '../../utils/budgetFigures'
import { canAllocate } from '../../utils/ownAccounts'
import { BudgetBar, BudgetLeft, BudgetSpent } from '../BudgetFacts'
import { buttonClass } from '../Button'
import { Icon } from '../Icon'
import { Skeleton } from '../Loading'
import { PanelMessage } from '../PanelMessage'
import { HomePanel } from './HomePanel'

/** How many budgets show. The rest are in Plans. */
const MOST = 5
const BUDGETS = { to: '/allocations', search: { tab: 'budgets' } } as const

function BudgetLine({ budget }: { budget: Allocation }) {
  const figures = budgetFigures(budget)
  const estimate = estimateLabel(figures)
  const money = (amount: number) => formatSigned(amount, budget.currency)
  return (
    <li data-testid="envelope-row" data-allocation-id={budget.id} data-state={figures.state}>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="min-w-0 font-medium wrap-anywhere text-ink" data-testid="envelope-name">{budget.name}</span>
        <span className="tnum shrink-0 font-semibold whitespace-nowrap text-ink" data-testid="envelope-left">
          <BudgetLeft figures={figures} money={money} none={`${money(0)} left`} />
        </span>
      </div>
      <p className="tnum pb-1.5 text-xs text-muted" data-testid="envelope-spent"><BudgetSpent figures={figures} money={money} /></p>
      <BudgetBar figures={figures} />
      {estimate && <p className="pt-1 text-xs text-warn" data-testid="envelope-estimate">{estimate}</p>}
    </li>
  )
}

/** As high as five budgets. */
const OUTLINE = (
  <div className="space-y-4 p-3 md:p-4" data-testid="envelopes-pending" data-outline aria-busy="true">
    <span role="status" className="sr-only">Loading budgets</span>
    {Array.from({ length: MOST }, (_, i) => (
      <div key={i} className="flex h-12.5 flex-col justify-between">
        <Skeleton className="h-4 w-2/5 rounded" />
        <Skeleton className="h-3 w-1/3 rounded" />
        <Skeleton className="h-2 w-full rounded" />
      </div>
    ))}
  </div>
)

/** The budgets with a limit (STU-997), those that are over first, with the figures Plans has for them. */
export function Budgets({ view }: { view: Kept<{ items: Allocation[] }> }) {
  const navigate = useNavigate()
  const accounts = useListedAccounts()
  // Plans lets only someone with an account of their own set one. It isn't offered before that is known, so that nobody sees it go.
  const maySet = accounts !== undefined && canAllocate(accounts)
  const budgets = (view.data?.items ?? []).filter((a) => a.allocation_type === 'budget' && a.is_active && budgetLimit(a) !== null)
  const isOver = (budget: Allocation) => budgetFigures(budget).state === 'over'
  const shown = [...budgets.filter(isOver), ...budgets.filter((budget) => !isOver(budget))].slice(0, MOST)
  return (
    <HomePanel
      part="envelopes"
      title="Budgets"
      tour="budget-envelopes"
      view={view}
      failed="Couldn't load budgets"
      outline={OUTLINE}
      action={budgets.length > 0 && (
        <Link {...BUDGETS} className={buttonClass('quiet', 'min-h-11 shrink-0')} data-variant="quiet" data-testid="envelopes-all">
          {budgets.length} {budgets.length === 1 ? 'budget' : 'budgets'}
          <Icon name="caret-right" />
        </Link>
      )}
    >
      {() => shown.length === 0 ? (
        // As high without the button, which may come later than the budgets.
        <div className="min-h-54 max-sm:min-h-60">
          <PanelMessage
            icon="budget"
            title="No budgets yet"
            note="Set one for groceries or eating out to see what's left."
            action={maySet ? { label: 'Set a budget', onClick: () => void navigate(BUDGETS), testId: 'envelopes-add' } : undefined}
            testId="envelopes-none"
          />
        </div>
      ) : (
        <ul className="space-y-4 p-3 md:p-4">{shown.map((budget) => <BudgetLine key={budget.id} budget={budget} />)}</ul>
      )}
    </HomePanel>
  )
}
