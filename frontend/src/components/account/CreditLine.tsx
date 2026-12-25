import { availableCreditText, usedPercent } from '@tally-trace/shared'
import type { CardCredit } from '@tally-trace/shared'
import { formatCurrency } from '../../utils/currency'
import type { CurrencyCode } from '../../utils/currency'
import { formatSigned } from '../../utils/amount'
import { Skeleton } from '../Loading'

/** `value` when the API sent a finite number, else null: an older or partial snapshot may leave a figure out. */
const finite = (value: number | null | undefined): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

/** What stands in for the credit figures when they are not shown. */
export type CreditFallback = 'pending' | 'error' | 'unavailable' | null

const SAID: Readonly<Record<'error' | 'unavailable', string>> = {
  error: 'Available credit could not be loaded',
  unavailable: 'Credit details unavailable',
}

interface CreditLineProps {
  /** Keys the test ids: the card, or a shared limit's holder. */
  id: number
  credit: CardCredit | undefined
  /** The limit to name, or null to leave it out. */
  limit: number | null
  currency: CurrencyCode
  /** Takes the figures' place while they load, when they failed, or when the API serves none for a group. */
  fallback: CreditFallback
  /** Everything on a phone too, where a row has only what is available. */
  whole?: boolean
}

/**
 * A card's credit: "₱43,738.25 available of ₱50,000.00" over a bar of how much is used, then the planned payment the
 * credit counts, if any. Its place is as tall before the figures arrive as after, so the row doesn't move.
 */
export function CreditLine({ id, credit, limit, currency, fallback, whole = false }: CreditLineProps) {
  const shown = fallback === null ? credit : undefined
  // A snapshot without an available figure says nothing about it (a real zero still shows).
  const availableNow = finite(shown?.available_now)
  const figure = shown && availableNow !== null ? formatSigned(availableNow, shown.currency) : null
  const used = shown ? usedPercent({ limit: shown.limit, available: availableNow, complete: shown.complete }) : null
  // The planned payment needs its own amount and date, not Available: a partial snapshot may lack any of them.
  // Only the helper's planned line is read, so Available is given the planned amount to keep it from a missing figure.
  const plannedAmount = finite(shown?.available_with_planned)
  const plannedBy = typeof shown?.planned_by === 'string' ? shown.planned_by : null
  const planned =
    shown && plannedAmount !== null && plannedBy !== null
      ? availableCreditText({ ...shown, available_now: plannedAmount, available_with_planned: plannedAmount, planned_by: plannedBy }).withPlanned
      : null
  const rest = whole ? '' : 'max-md:hidden'
  return (
    <div className={`tnum text-sm text-muted md:flex md:min-h-12 md:flex-col md:justify-center ${whole ? 'max-md:min-h-7' : ''}`} data-testid="credit-section">
      <div data-testid={shown ? `account-credit-${id}` : undefined}>
        <div className="flex flex-wrap justify-between gap-x-3">
          {fallback === 'pending' && (
            <span className="flex h-5 items-center" data-testid={`account-credit-pending-${id}`}>
              <Skeleton className="h-4 w-32" />
            </span>
          )}
          {(fallback === 'error' || fallback === 'unavailable') && <span data-testid={`account-credit-${fallback}-${id}`}>{SAID[fallback]}</span>}
          {figure !== null && (
            <span data-testid="credit-available" data-cell="available">
              {shown?.complete ? figure : `at most ${figure}`} available
            </span>
          )}
          {limit !== null && (
            <span className={rest} data-testid="credit-limit" data-cell="limit">
              {figure !== null ? 'of' : 'Limit'} {formatCurrency(limit, currency)}
            </span>
          )}
        </div>
        {used && (
          // It repeats the figures above it. Never red: it shows usage, not a state.
          <div className={`mt-1 h-1 w-full overflow-hidden rounded-full bg-line ${rest}`} aria-hidden="true" data-cell="used" data-testid="credit-used-bar" data-fill={used.fill}>
            <div className="h-full bg-accent" style={{ width: `${used.fill}%` }} data-testid="credit-used-fill" />
          </div>
        )}
        {planned && <p className={`mt-0.5 text-xs text-info ${rest}`} data-testid="credit-with-planned">{planned}</p>}
      </div>
    </div>
  )
}
