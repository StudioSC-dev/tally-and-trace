import { useLayoutEffect, useRef, useState } from 'react'
import type { WishlistFreeFlow } from '@tally-trace/shared'
import { useReorderRankedAllocationsMutation } from '../../store/api'
import type { Allocation } from '../../store/api'
import { moved, useDragOrder } from '../../hooks/useDragOrder'
import { useToast } from '../../hooks/useToast'
import { apiErrorMessage } from '../../utils/apiError'
import { GoalRow } from './GoalRow'

/**
 * One shared mutation entry for every reorder, so the "saving" state outlives the component: a tab switch unmounts
 * the section while a reorder is in flight, and the section that comes back still sees it and sends no second one.
 */
const REORDER_KEY = 'ranked-allocations-reorder'

/** Why no pace shows, by the free-flow rows' status: the caller-wide statuses `not_estimated` and `incomplete` (STU-788). */
const NOT_ESTIMATED_NOTE = 'Monthly pace shows once you have one full month of history.'
const INCOMPLETE_NOTE = 'Money in more than one currency is involved, so this cannot be estimated yet.'
const unreservedNote = (currency: string): string =>
  `A goal needs saving in ${currency}, but there is no ${currency} income to reserve it from, so this cannot be estimated yet.`

/**
 * The note for the whole section, or null when the rows hold figures. Both statuses are set for every row at once.
 * `incomplete` has more than one cause (STU-788): money or goals in two currencies, or a top-up in a currency with no
 * income, which marks the goal `unreserved`. With a single currency row and an unreserved goal the second is the only
 * cause the response states, so the note says that rather than naming a second currency.
 */
function noteFor(flow: WishlistFreeFlow | undefined): string | null {
  if (!flow) return null
  if (flow.rows.some((row) => row.status === 'incomplete')) {
    const only = flow.rows.length === 1 ? flow.rows[0] : undefined
    if (only && flow.goals.some((goal) => goal.unreserved)) return unreservedNote(only.currency)
    return INCOMPLETE_NOTE
  }
  if (flow.rows.some((row) => row.status === 'not_estimated')) return NOT_ESTIMATED_NOTE
  return null
}

interface Props {
  /** The active goals, top first. */
  goals: Allocation[]
  flow: WishlistFreeFlow | undefined
  onOpen: (goal: Allocation) => void
}

/**
 * The goals in their order (STU-787, STU-993), which decides the one that gives way first when money is short. A goal
 * moves by its handle or by its move-up and move-down buttons, which a keyboard reaches. Every move sends the complete
 * list at once. A refused one puts the old order back and shows the reason in the toast.
 */
export function RankedGoals({ goals, flow, onOpen }: Props) {
  const [reorder, { isLoading: isSaving }] = useReorderRankedAllocationsMutation({ fixedCacheKey: REORDER_KEY })
  const showToast = useToast()
  const [said, say] = useState('')
  const flowNote = noteFor(flow)
  const list = useRef<HTMLUListElement>(null)
  // The button to give focus back to once the list has re-sorted, so a keyboard user can press it again.
  const refocus = useRef<{ id: number; direction: 'up' | 'down' } | null>(null)

  /** Sends a new order. Answers whether it was sent. */
  const send = (ids: number[], id: number, place: number, direction?: 'up' | 'down'): boolean => {
    if (isSaving) return false
    if (direction) refocus.current = { id, direction }
    say(`${goals.find((goal) => goal.id === id)?.name} is now ${place + 1} of ${ids.length}`)
    reorder(ids)
      .unwrap()
      .catch((error: unknown) => {
        showToast(apiErrorMessage(error) || 'Could not save the new order. Please try again.')
        say('')
        if (direction) refocus.current = { id, direction }
      })
      .finally(settle)
    return true
  }
  // Before the rows start to move, so that the page can tell where the button will be.
  useLayoutEffect(() => {
    const target = refocus.current
    if (!target) return
    refocus.current = null
    const buttons = [...(list.current?.querySelectorAll<HTMLElement>(`[data-goal-id="${target.id}"] [data-move]`) ?? [])]
    const at = goals.findIndex((goal) => goal.id === target.id)
    // At the end of the list only the other one can be pressed again.
    const direction = at === 0 ? 'down' : at === goals.length - 1 ? 'up' : target.direction
    buttons.find((button) => button.dataset.move === direction)?.focus()
  }, [goals])

  const { heldId, handleProps, look, settle } = useDragOrder({ list, ids: goals.map((goal) => goal.id), enabled: !isSaving, onMove: send })

  const step = (goal: Allocation, from: number, to: number, direction: 'up' | 'down') => {
    if (isSaving || heldId !== null || to < 0 || to >= goals.length) return
    look(null)
    send(moved(goals.map(({ id }) => id), from, to), goal.id, to, direction)
  }

  return (
    <div data-testid="ranked-goals">
      {flowNote && <p className="border-b border-line px-4 py-3 text-sm text-muted" data-testid="ranked-goals-flow-note">{flowNote}</p>}
      <ul ref={list} data-testid="ranked-goals-list" aria-label="Savings goals, top first">
        {goals.map((goal, index) => (
          <GoalRow
            key={goal.id}
            goal={goal}
            flow={flow?.goals.find((entry) => entry.allocation_id === goal.id)}
            onOpen={() => onOpen(goal)}
            rank={{
              index,
              count: goals.length,
              held: heldId === goal.id,
              saving: isSaving,
              handle: handleProps(goal.id),
              onStep: (to, direction) => step(goal, index, to, direction),
            }}
          />
        ))}
      </ul>
      <p role="status" className="sr-only" data-testid="ranked-goals-said">{said}</p>
    </div>
  )
}
