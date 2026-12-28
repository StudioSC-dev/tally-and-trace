import { useId } from 'react'
import type { WishlistFreeFlowGoal } from '@tally-trace/shared'
import type { Allocation } from '../../store/api'
import { useSaving } from '../../hooks/useSaving'
import { formatSigned } from '../../utils/amount'
import { Button } from '../Button'
import { Dialog } from '../Dialog'
import { DialogHead } from '../DialogHead'
import { Icon } from '../Icon'
import { StatusText } from '../StatusText'
import { RowAccountMark } from '../bankLogo/BankMark'
import { configuredIds, excludedCurrenciesNote, formatDateLabel, savedPercent } from './allocationText'
import type { AllocationGoalMode, AllocationNames } from './allocationText'
import { Fact } from './Fact'
import { GoalBar } from './GoalBar'

const MODES: Record<AllocationGoalMode, string> = {
  target_balance: 'One account\'s balance',
  multi_account: 'Several accounts together',
  transaction_total: 'Savings transactions',
}

interface Props extends AllocationNames {
  goal: Allocation
  flow: WishlistFreeFlowGoal | undefined
  onClose: () => void
  /** Settles once it is saved or refused. */
  onToggleActive: () => Promise<unknown>
  onEdit: () => void
  onDelete: () => void
}

/** A savings goal in full, with everything that can be done to it. */
export function GoalActions({ goal, flow, accountsById, categoriesById, onClose, onToggleActive, onEdit, onDelete }: Props) {
  const titleId = useId()
  const pause = useSaving()
  const money = (amount: number) => formatSigned(amount, goal.currency)
  const percent = savedPercent(goal)
  const excluded = excludedCurrenciesNote(goal)
  const configuration = (goal.configuration ?? {}) as Record<string, unknown>
  const mode = configuration['goal_mode'] as AllocationGoalMode | undefined
  const linked = mode === 'multi_account' ? configuredIds(goal, 'account_ids') : goal.account_id != null ? [goal.account_id] : []
  const categoryId = (configuration['savings_category_id'] ?? configuration['category_id']) as number | undefined
  const category = mode === 'transaction_total' && categoryId ? categoriesById.get(categoryId) : undefined

  return (
    <Dialog values={null} onClose={onClose} closesOutside aria-labelledby={titleId} width="max-w-2xl" className="dialog-pad" data-testid="goal-actions">
      <DialogHead>
        <div className="min-w-0">
          <h2 id={titleId} className="text-xl font-semibold break-words text-ink">{goal.name}</h2>
          <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted">
            {goal.allocation_type === 'goal' ? 'Goal' : 'Savings'}
            {!goal.is_active && <StatusText tone="muted">Paused</StatusText>}
          </p>
        </div>
        <button onClick={onClose} className="tap-target text-muted transition-colors duration-fast hover:text-body" aria-label="Close savings goal actions">
          <Icon name="close" />
        </button>
      </DialogHead>

      <div className="mt-4 space-y-2">
        <p className="text-sm text-muted">
          <span className="text-lg font-semibold text-ink" data-testid="goal-actions-saved">{money(goal.current_amount)}</span>
          {goal.target_amount ? ` of ${money(goal.target_amount)}` : ' saved'}
        </p>
        {percent !== null && (
          <>
            <GoalBar percent={percent} />
            <p className="text-right text-xs font-medium text-muted">{percent.toFixed(1)}% funded</p>
          </>
        )}
        {excluded && <p className="text-xs text-warn">{excluded}</p>}
        {goal.description && <p className="text-sm break-words text-body">{goal.description}</p>}
      </div>

      <dl className="mt-4 divide-y divide-line border-y border-line text-sm">
        {goal.target_date && <Fact label="Target date">{formatDateLabel(goal.target_date)}</Fact>}
        {goal.monthly_target != null && <Fact label="Monthly target">{money(goal.monthly_target)}</Fact>}
        {flow && flow.pace !== null && <Fact label="Needed a month">{money(flow.pace)}</Fact>}
        {flow && flow.underfunded !== null && flow.underfunded > 0 && <Fact label="Short a month"><span className="text-warn">{money(flow.underfunded)}</span></Fact>}
        {mode && <Fact label="Counts">{MODES[mode]}</Fact>}
        {linked.length > 0 && (
          <Fact label={linked.length > 1 ? 'Accounts' : 'Account'}>
            {linked.map((id) => (
              <span key={id} className="flex max-w-full items-center gap-1.5">
                <RowAccountMark account={accountsById.get(id)} className="shrink-0" />
                <span className="min-w-0 break-words">{accountsById.get(id)?.name ?? `Account ${id}`}</span>
              </span>
            ))}
          </Fact>
        )}
        {category && <Fact label="Savings category">{category.name}</Fact>}
      </dl>

      <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Button variant="secondary" pending={pause.saving} onClick={() => void pause.save(onToggleActive)} data-testid="goal-toggle" className="flex min-h-11 py-2.5">
          <Icon name={goal.is_active ? 'pause' : 'play'} />
          <span>{goal.is_active ? 'Pause savings goal' : 'Resume savings goal'}</span>
        </Button>
        <Button variant="primary" onClick={onEdit} className="flex min-h-11 py-2.5">
          <Icon name="edit" />
          Edit savings goal
        </Button>
        <Button variant="danger" onClick={onDelete} className="flex min-h-11 py-2.5 sm:col-span-2">
          <Icon name="delete" />
          Delete savings goal
        </Button>
      </div>
    </Dialog>
  )
}
