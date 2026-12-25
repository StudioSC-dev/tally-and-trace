import { useEffect, useId, useRef, useState } from 'react'
import { categoryOptionLabel } from '@tally-trace/shared'
import type { Allocation, Category } from '../../store/api'
import { useFold } from '../../hooks/useFold'
import { useSaving } from '../../hooks/useSaving'
import { amountClass, formatSigned } from '../../utils/amount'
import { budgetFigures, estimateLabel } from '../../utils/budgetFigures'
import type { BudgetFigures } from '../../utils/budgetFigures'
import { BudgetUsageBar } from '../BudgetUsageBar'
import { Button } from '../Button'
import { RefreshNotice } from '../Kept'
import { StatusText } from '../StatusText'
import { RowAccountMark } from '../bankLogo/BankMark'
import { configuredIds, formatBudgetCadenceLabel, formatBudgetPeriodEndLabel, formatDateLabel } from './allocationText'
import type { AllocationNames } from './allocationText'
import { Fact } from './Fact'

/** What can be done to a budget. */
export interface BudgetActions {
  /** Reads it again and puts the fresh copy in the list. Rejects when that fails. */
  refresh: (id: number) => Promise<unknown>
  onHistory: (budget: Allocation) => void
  /** Settles once it is saved or refused. */
  onToggleActive: (budget: Allocation) => Promise<unknown>
  onEdit: (budget: Allocation) => void
  onDelete: (id: number) => void
}

interface Props extends AllocationNames, BudgetActions {
  budget: Allocation
}

/** What the card says first: what is left, or by how much it is over. A budget without a limit says what is spent. */
function Left({ figures, money }: { figures: BudgetFigures; money: (amount: number) => string }) {
  if (figures.state === 'unlimited') return <><span data-testid="card-spent">{money(figures.spent)}</span> spent</>
  if (figures.state === 'over') return <span className="text-danger" data-testid="card-over">Over by {money(figures.over)}</span>
  if (figures.state === 'zero') return <span data-testid="card-zero">0 left</span>
  return <><span data-testid="card-remaining">{money(figures.remaining)}</span> left</>
}

/**
 * One budget as a card that opens in place (STU-993): pressed, it shows all of its facts and what can be done to it, and
 * pressed again it closes. Its figures are read again as it opens, with the last ones on screen meanwhile. The texts
 * that move keep the height of their line, so one that grows pushes nothing.
 */
export function BudgetCard({ budget, accountsById, categories, categoriesById, refresh, onHistory, onToggleActive, onEdit, onDelete }: Props) {
  const { box, open, moving, shown, toggle } = useFold()
  const moreId = useId()
  const pause = useSaving()
  const [read, setRead] = useState<'done' | 'reading' | 'failed' | 'retrying'>('done')
  // Only the last read says how it went.
  const lastRead = useRef(0)

  const readAgain = async () => {
    const own = ++lastRead.current
    setRead((before) => (before === 'failed' ? 'retrying' : 'reading'))
    const how = await refresh(budget.id).then(() => 'done' as const, () => 'failed' as const)
    if (own === lastRead.current) setRead(how)
  }
  const press = () => {
    toggle()
    if (!open) void readAgain()
  }

  // Paused ones come last, so pausing takes the open card along the list: the page goes with it.
  const wasActive = useRef(budget.is_active)
  useEffect(() => {
    if (wasActive.current === budget.is_active) return
    wasActive.current = budget.is_active
    if (open) box.current?.scrollIntoView({ block: 'nearest' })
  }, [budget.is_active, open, box])

  const figures = budgetFigures(budget)
  const money = (amount: number) => formatSigned(amount, budget.currency)
  const { limit, available, spent, carryIn, state } = figures
  const estimate = estimateLabel(figures)
  const cadence = formatBudgetCadenceLabel(budget.period_frequency)
  const starts = formatDateLabel(budget.period_start)
  const ends = formatBudgetPeriodEndLabel(budget.period_end)
  const accountIds = configuredIds(budget, 'account_ids')
  const counted = configuredIds(budget, 'category_ids').flatMap((id): Category[] => {
    const category = categoriesById.get(id)
    return category ? [category] : []
  })

  return (
    <article ref={box} className={`card min-w-0 ${moving ? 'overflow-hidden' : ''}`} data-testid="budget-card" data-allocation-id={budget.id} data-state={state}>
      <div className={`row-opener relative grid gap-x-3 px-4 py-3 ${open ? 'grid-cols-1' : 'grid-cols-[minmax(0,1fr)_auto]'}`}>
        <h3 className="min-h-6 min-w-0 text-sm leading-6 font-medium text-ink">
          <button type="button" className="row-open max-w-full text-left" aria-expanded={open} aria-controls={open ? moreId : undefined} onClick={press}>
            <span data-part="name" className="block w-fit max-w-full break-words">{budget.name}</span>
          </button>
        </h3>
        <p className={`pointer-events-none font-semibold text-ink ${open ? 'h-9' : 'h-6'}`}>
          <span data-part="left" className={`block w-fit whitespace-nowrap ${open ? 'text-xl leading-9' : 'text-sm leading-6'}`}>
            <Left figures={figures} money={money} />
          </span>
        </p>
        <div className="pointer-events-none col-span-full min-h-6 text-sm leading-6 text-muted">
          <p data-part="spent" className="flex w-fit flex-wrap gap-x-3">
            {available === null ? <span>No limit</span> : (
              <span><span data-testid="card-spent">{money(spent)}</span> of {money(available)}{carryIn !== 0 && ' available'}</span>
            )}
            {!budget.is_active && <StatusText tone="muted" data-testid="card-paused">Paused</StatusText>}
          </p>
        </div>
        {available !== null && available > 0 && (
          <div data-part="bar" className="pointer-events-none col-span-full pt-1">
            <BudgetUsageBar spent={spent} limit={available} />
          </div>
        )}
        {estimate && (
          <p data-part="estimate" className="pointer-events-none col-span-full pt-1 text-xs text-warn" data-testid="card-estimate">{estimate}</p>
        )}
      </div>

      {shown && (
        <div id={moreId} role="group" aria-label={budget.name} data-part="more" data-testid="budget-more" inert={!open} className="space-y-3 px-4 pb-4">
          <RefreshNotice of={[{ data: budget, failed: read === 'failed' || read === 'retrying', retrying: read === 'retrying', retry: () => void readAgain() }]} />
          {budget.description && <p className="text-sm break-words text-body" data-testid="card-description">{budget.description}</p>}
          <dl className="divide-y divide-line border-y border-line text-sm">
            <Fact label="Limit">{limit === null ? 'None' : <span data-testid="card-limit">{money(limit)}</span>}</Fact>
            {limit !== null && carryIn !== 0 && (
              <>
                <Fact label={carryIn > 0 ? 'Carried in from last period' : 'Overspending taken from last period'}>
                  <span data-testid="card-carry">{money(carryIn)}</span>
                </Fact>
                {available !== null && <Fact label="Available"><span data-testid="card-available">{money(available)}</span></Fact>}
              </>
            )}
            <Fact label="Spent this period">
              <span className={amountClass('out')} data-testid="card-period-spent">{money(spent)}</span>
              {state === 'within' && (
                <span className="text-xs text-muted" data-testid="card-usage">
                  {Math.min(Math.max(figures.usedPercent ?? 0, 0), 100).toFixed(1)}% of {carryIn !== 0 ? 'available' : 'limit'} used
                </span>
              )}
            </Fact>
            {cadence && <Fact label="Repeats">{cadence}</Fact>}
            {starts && <Fact label="This period">{ends ? `${starts} to ${ends}` : `From ${starts}`}</Fact>}
            {budget.period_end && <Fact label="Starts again"><span data-testid="card-starts-again">{formatDateLabel(budget.period_end)}</span></Fact>}
            <Fact label="Accounts">
              {accountIds.length === 0 ? 'All accounts' : accountIds.map((id) => (
                <span key={id} className="flex max-w-full items-center gap-1.5">
                  <RowAccountMark account={accountsById.get(id)} className="shrink-0" />
                  <span className="min-w-0 break-words">{accountsById.get(id)?.name ?? `Account ${id}`}</span>
                </span>
              ))}
            </Fact>
            {counted.length > 0 && <Fact label="Categories">{counted.map((category) => <span key={category.id}>{categoryOptionLabel(category, categories)}</span>)}</Fact>}
            <Fact label="Carry over"><span data-testid="card-carry-over">{budget.carry_over_from != null ? 'On' : 'Off'}</span></Fact>
          </dl>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="secondary" aria-label={`Past periods of ${budget.name}`} data-testid="open-budget-history" onClick={() => onHistory(budget)}>Past periods</Button>
            <Button
              variant="secondary"
              aria-label={`${budget.is_active ? 'Pause' : 'Resume'} ${budget.name}`}
              data-testid="budget-toggle"
              pending={pause.saving}
              onClick={() => void pause.save(() => onToggleActive(budget))}
            >
              {budget.is_active ? 'Pause' : 'Resume'}
            </Button>
            <Button variant="secondary" aria-label={`Edit ${budget.name}`} data-testid="budget-edit" onClick={() => onEdit(budget)}>Edit</Button>
            <Button variant="danger" aria-label={`Delete ${budget.name}`} data-testid="budget-delete" onClick={() => onDelete(budget.id)}>Delete</Button>
          </div>
        </div>
      )}
    </article>
  )
}
