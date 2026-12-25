import type { HTMLAttributes, ReactNode } from 'react'
import type { WishlistFreeFlowGoal } from '@tally-trace/shared'
import type { Allocation } from '../../store/api'
import { formatSigned } from '../../utils/amount'
import { Button } from '../Button'
import { Icon } from '../Icon'
import { StatusText } from '../StatusText'
import { DueRowTitle } from '../transactions/DueRowTitle'
import { excludedCurrenciesNote, formatDateLabel, savedPercent } from './allocationText'
import { GoalBar } from './GoalBar'

/** A goal's place in the order, and what moves it. */
interface Rank {
  index: number
  count: number
  held: boolean
  /** An order is being saved: no other can be sent. */
  saving: boolean
  handle: Pick<HTMLAttributes<HTMLElement>, 'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel' | 'onLostPointerCapture'>
  onStep: (to: number, direction: 'up' | 'down') => void
}

interface Props {
  goal: Allocation
  onOpen: () => void
  /** What it needs a month, as the server worked it out. */
  flow?: WishlistFreeFlowGoal | undefined
  /** Left out for a goal with no place in the order. */
  rank?: Rank
}

/**
 * What a goal needs a month, whether today's pace falls short of it, and its overdue and unreserved labels, as the API
 * decided them. The pace and the shortfall are null for a caller with no estimate, and then only the labels can show.
 */
function GoalFlow({ goal, currency }: { goal: WishlistFreeFlowGoal; currency: Allocation['currency'] }) {
  const money = (amount: number) => formatSigned(amount, currency)
  if (goal.pace === null && !goal.overdue && !goal.unreserved) return null
  return (
    <span className="contents" data-testid="ranked-goal-flow">
      {goal.pace !== null && <span data-testid="ranked-goal-pace">{goal.pace > 0 ? `Needs ${money(goal.pace)} a month` : 'No monthly saving needed'}</span>}
      {goal.underfunded !== null && goal.underfunded > 0 && (
        <StatusText tone="warn" data-testid="ranked-goal-underfunded">Short by {money(goal.underfunded)} a month</StatusText>
      )}
      {goal.overdue && <StatusText tone="danger" data-testid="ranked-goal-overdue">Overdue</StatusText>}
      {goal.unreserved && <StatusText tone="warn" data-testid="ranked-goal-unreserved">Unreserved</StatusText>}
    </span>
  )
}

/** One savings goal. Pressing it opens its actions. One with a place in the order has a handle to drag it by, and buttons that do the same. */
export function GoalRow({ goal, onOpen, flow, rank }: Props) {
  const percent = savedPercent(goal)
  const excluded = excludedCurrenciesNote(goal)
  const step = (direction: 'up' | 'down', atEnd: boolean): ReactNode => rank && (
    <Button
      variant="quiet"
      aria-label={`Move ${goal.name} ${direction}`}
      aria-disabled={atEnd || rank.saving || undefined}
      data-move={direction}
      data-testid={`ranked-goal-${direction}`}
      className="min-h-11 min-w-11 px-2"
      onClick={() => rank.onStep(rank.index + (direction === 'up' ? -1 : 1), direction)}
    >
      <Icon name={direction === 'up' ? 'caret-up' : 'caret-down'} />
    </Button>
  )
  // With animations off the stylesheet leaves every transition one frame to run, which a held row must not have.
  return (
    <li
      data-testid={rank ? 'ranked-goal' : 'other-goal'}
      data-row-id={goal.id}
      data-goal-id={goal.id}
      data-rank={rank && rank.index + 1}
      data-dragging={rank?.held ? 'true' : undefined}
      className={`row-opener relative flex items-stretch border-t bg-surface transition-none first:rounded-t last:rounded-b ${rank?.held ? 'z-10 rounded border-transparent shadow-overlay' : 'border-line first:border-transparent'}`}
    >
      {rank && (
        <span
          aria-hidden="true"
          aria-disabled={rank.saving || undefined}
          data-testid="ranked-goal-handle"
          title="Drag to reorder"
          className={`relative z-1 inline-flex min-h-11 w-11 shrink-0 touch-none items-center justify-center text-muted select-none [-webkit-touch-callout:none] ${rank.saving ? 'cursor-not-allowed' : 'cursor-grab active:cursor-grabbing'}`}
          {...rank.handle}
        >
          <Icon name="drag-handle" />
        </span>
      )}
      <div className={`min-w-0 flex-1 space-y-1.5 py-3 ${rank ? '' : 'px-4'}`}>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <div className="flex min-w-0 gap-1 text-sm font-semibold text-ink">
            {rank && <span data-testid="ranked-goal-position">{rank.index + 1}.</span>}
            <DueRowTitle onOpen={onOpen} className="min-w-0 break-words" data-testid="goal-name">{goal.name}</DueRowTitle>
          </div>
          <p className="text-sm text-muted">
            <span className="font-semibold text-ink" data-testid="goal-saved">{formatSigned(goal.current_amount, goal.currency)}</span>
            {goal.target_amount ? ` of ${formatSigned(goal.target_amount, goal.currency)}` : ' saved'}
          </p>
        </div>
        {percent !== null && <GoalBar percent={percent} />}
        <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted">
          {!goal.is_active && <StatusText tone="muted" data-testid="goal-paused">Paused</StatusText>}
          {percent !== null && <span data-testid="goal-percent">{Math.floor(percent)}%</span>}
          {goal.target_date && <span data-testid="goal-date">By {formatDateLabel(goal.target_date)}</span>}
          {flow && <GoalFlow goal={flow} currency={goal.currency} />}
        </p>
        {excluded && <p className="text-xs text-warn" data-testid="allocation-card-excluded-note">{excluded}</p>}
      </div>
      {rank && (
        <div className="flex shrink-0 flex-col justify-center">
          {step('up', rank.index === 0)}
          {step('down', rank.index === rank.count - 1)}
        </div>
      )}
    </li>
  )
}
