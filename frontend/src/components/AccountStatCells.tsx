import type { ReactNode } from 'react'
import { availableCreditText, usedPercent } from '@tally-trace/shared'
import type { CardCredit } from '@tally-trace/shared'
import { formatCurrency } from '../utils/currency'
import type { CurrencyCode } from '../utils/currency'
import { formatSigned } from '../utils/amount'
import { Skeleton } from './Loading'

/** A lightly tinted, rounded section of an account card that holds its stat cells. */
export function StatSection({ children, className = '', testId }: { children: ReactNode; className?: string; testId?: string }) {
  return (
    <div className={`rounded-sm bg-sunken p-3 ${className}`} data-testid={testId}>
      {children}
    </div>
  )
}

/**
 * One labelled figure inside a `<dl>`: the label (`dt`, quiet) over the figure (`dd`, 600, tabular). The figure is
 * ink unless `figureClass` gives its amount class (a negative balance) or `text-danger` (a loan's Owed).
 */
export function StatCell({
  label,
  children,
  figureClass = 'text-ink',
  testId,
  cell,
  after,
}: {
  label: string
  children: ReactNode
  figureClass?: string
  /** The figure's test id. */
  testId?: string
  /** The cell's name, as `data-cell` on the cell. */
  cell?: string
  /** Shown under the figure, inside the cell (the Used bar). */
  after?: ReactNode
}) {
  return (
    <div className="min-w-0" data-cell={cell}>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className={`mt-0.5 text-sm font-semibold tnum break-words sm:text-base ${figureClass}`} data-testid={testId}>
        {children}
      </dd>
      {after}
    </div>
  )
}

/**
 * The Used cell's bar: a thin track filled to `fill` (0–100). It repeats the cell's figure, so it is hidden from
 * assistive technology. Never red: the bar shows usage, not a state.
 */
function UsedBar({ fill }: { fill: number }) {
  return (
    <dd className="mt-1 h-1 w-full overflow-hidden rounded-full bg-line" aria-hidden="true" data-testid="credit-used-bar" data-fill={fill}>
      <div className="h-full bg-accent" style={{ width: `${fill}%` }} data-testid="credit-used-fill" />
    </dd>
  )
}

/** `value` when the API sent a finite number, else null: an older or partial snapshot may leave a figure out. */
const finite = (value: number | null | undefined): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

/** What stands in for Available and Used when the credit figures are not shown. */
export type CreditFallback = 'pending' | 'error' | 'unavailable' | null

/**
 * A credit card's Credit section: Available, Limit and Used (with its bar), then the planned-payment line when the
 * credit counts one. `id` keys the test ids: the card, or a shared-limit group's holder. `limit` is the Limit cell's
 * figure, null to leave the cell out. Used compares the credit's own limit with its available figure. While the
 * credit loads, when it failed, or when the API serves none for a group, `fallback` takes Available's and Used's place
 * beside the Limit cell; the loading placeholder is as tall as a row of cells, so the card does not move when the
 * figures land. Renders nothing when there is nothing to show.
 */
export function CreditCells({
  id,
  credit,
  limit,
  currency,
  fallback,
}: {
  id: number
  credit: CardCredit | undefined
  limit: number | null
  currency: CurrencyCode
  fallback: CreditFallback
}) {
  const shown = fallback === null ? credit : undefined
  if (!shown && limit === null && fallback === null) return null
  // A snapshot without an available figure shows neither Available nor Used (a real zero still shows).
  const availableNow = finite(shown?.available_now)
  const figure = shown && availableNow !== null ? formatSigned(availableNow, shown.currency) : null
  const available = shown && figure !== null ? (shown.complete ? figure : `at most ${figure}`) : null
  const used = shown ? usedPercent({ limit: shown.limit, available: availableNow, complete: shown.complete }) : null
  // The planned-payment line needs its own amount and date, not Available: a partial snapshot may lack any of them.
  // Only the helper's planned line is read, so Available is given the planned amount to keep it from a missing figure.
  const withPlannedAmount = finite(shown?.available_with_planned)
  const plannedBy = typeof shown?.planned_by === 'string' ? shown.planned_by : null
  const withPlanned =
    shown && withPlannedAmount !== null && plannedBy !== null
      ? availableCreditText({ ...shown, available_now: withPlannedAmount, available_with_planned: withPlannedAmount, planned_by: plannedBy }).withPlanned
      : null
  const hasCells = available !== null || limit !== null || used !== null

  return (
    <StatSection className="space-y-2" testId="credit-section">
      <div className="grid grid-cols-3 items-start gap-x-3 gap-y-2">
        {fallback === 'pending' && (
          // The label line, a figure-high skeleton and the bar's line: a cell's height, with no label.
          <div className="col-span-2" data-testid={`account-credit-pending-${id}`}>
            <div className="h-4" />
            <Skeleton className="mt-0.5 h-5 w-32 sm:h-6" />
            <div className="mt-1 h-1" />
          </div>
        )}
        {fallback === 'error' && (
          <p className="col-span-2 text-xs text-muted" data-testid={`account-credit-error-${id}`}>
            Available credit could not be loaded
          </p>
        )}
        {fallback === 'unavailable' && (
          <p className="col-span-2 text-xs text-muted" data-testid={`account-credit-unavailable-${id}`}>
            Credit details unavailable
          </p>
        )}
        {hasCells && (
          <dl
            className={fallback === null ? 'col-span-3 grid grid-cols-3 gap-x-3 gap-y-2' : 'col-span-1'}
            data-testid={shown ? `account-credit-${id}` : undefined}
          >
            {available !== null && (
              <StatCell label="Available" cell="available" testId="credit-available">
                {available}
              </StatCell>
            )}
            {limit !== null && (
              <StatCell label="Limit" cell="limit" testId="credit-limit">
                {formatCurrency(limit, currency)}
              </StatCell>
            )}
            {used !== null && (
              <StatCell label="Used" cell="used" testId="credit-used" after={<UsedBar fill={used.fill} />}>
                {used.text}
              </StatCell>
            )}
          </dl>
        )}
      </div>
      {withPlanned && (
        <p className="text-xs text-info" data-testid="credit-with-planned">
          {withPlanned}
        </p>
      )}
    </StatSection>
  )
}
