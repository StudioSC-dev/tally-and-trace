import { Spinner } from './Loading'
import { useId, useMemo, useRef } from 'react'
import {
  buildHouseholdPrivateBreakdown, buildSpendingBreakdown, summaryCurrencies, summaryRange,
} from '@tally-trace/shared'
import type { SpendingDrill } from '@tally-trace/shared'
import { useGetCategoriesQuery, useGetTransactionSummaryQuery } from '../store/api'
import { useSelectedCurrency } from '../hooks/useSelectedCurrency'
import { apiErrorMessage } from '../utils/apiError'
import { formatSigned } from '../utils/amount'
import type { CurrencyCode } from '../utils/currency'
import { CurrencyControl } from './CurrencyControl'
import { chartColor, tokenColor } from '../utils/palette'
import { Button } from './Button'
import { Dialog } from './Dialog'
import { DialogHead } from './DialogHead'

// Rows the list can't be filtered by, and the "Other" slice, are drawn neutral.
const NEUTRAL_COLOR = tokenColor('muted')

const DONUT_RADIUS = 48
const DONUT_CIRCUMFERENCE = 2 * Math.PI * DONUT_RADIUS

interface Props {
  /** The page's date filter as `YYYY-MM-DD`, or '' for an open end. */
  startDate: string
  endDate: string
  tag: number | undefined
  /** Shown under the title, e.g. "October 1st to October 31st"; an open side reads "Any date". */
  rangeLabel: string
  defaultCurrency: CurrencyCode
  /** Called with the list filters the picked row sets: category names and the uncategorized flag. */
  onSelectCategory: (target: SpendingDrill) => void
  onClose: () => void
}

interface SpendRowProps {
  name: string
  color: string
  amount: string
  /** Its part of the total. */
  share?: string
  /** Why it can't be picked. */
  note?: string | undefined
  /** Filters the list by it. Undefined for one the list can't be filtered by. */
  onPick: (() => void) | undefined
}

/** One category and what was spent on it. The whole row picks it. */
function SpendRow({ name, color, amount, share, note, onPick }: SpendRowProps) {
  const className = 'grid min-h-12 w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-4 px-2 py-2 text-left'
  const cells = (
    <>
      <span className="flex min-w-0 items-center gap-3">
        <span className="size-3 shrink-0 rounded-full" style={{ backgroundColor: color }} />
        <span className="min-w-0">
          <span className="block truncate text-base font-semibold text-ink">{name}</span>
          {note && <span className="block text-sm text-muted">{note}</span>}
        </span>
      </span>
      <span className="flex items-baseline gap-3">
        {share && <span className="tnum text-sm text-muted">{share}</span>}
        <span className="tnum min-w-24 text-right text-base font-semibold text-ink">{amount}</span>
      </span>
    </>
  )
  return (
    <li data-testid="spend-row">
      {onPick === undefined ? <div className={className}>{cells}</div> : <button type="button" onClick={onPick} className={`${className} focus-ring rounded hover:bg-sunken`}>{cells}</button>}
    </li>
  )
}

/**
 * Spending by category for the Transactions page's dates and tag, as a donut and a
 * table. A category can be picked to filter the list by its name.
 */
export function SpendingBreakdownDialog({
  startDate, endDate, tag, rangeLabel, defaultCurrency, onSelectCategory, onClose,
}: Props) {
  const titleId = useId()
  const closeRef = useRef<HTMLButtonElement>(null)

  const range = useMemo(() => summaryRange(startDate, endDate), [startDate, endDate])
  const {
    data: summary, isLoading, isFetching, error, refetch,
  } = useGetTransactionSummaryQuery({ ...range, ...(tag !== undefined ? { tag } : {}) })
  // Colours only: a failure here leaves the breakdown readable with palette colours.
  const { data: categoriesData } = useGetCategoriesQuery({})
  const currencies = useMemo(() => summaryCurrencies(summary), [summary])
  const [currency, setCurrency] = useSelectedCurrency(currencies, defaultCurrency)

  const breakdown = useMemo(() => {
    const row = summary?.by_currency.find((r) => r.currency === currency)
    return buildSpendingBreakdown(row?.category_breakdown ?? {}, categoriesData ?? [])
  }, [summary, currency, categoriesData])
  const household = useMemo(
    () => buildHouseholdPrivateBreakdown(summary?.household_private ?? [], currency, categoriesData ?? []),
    [summary, currency, categoriesData],
  )

  const format = (amount: number) => formatSigned(amount, currency)
  const pick = (drill: SpendingDrill | null) => (drill === null ? undefined : () => onSelectCategory(drill))
  // Drillable slices and rows cycle through the chart tokens; a saved category colour is not used here.
  const colorFor = (index: number, drillable: boolean) =>
    !drillable ? NEUTRAL_COLOR : chartColor(index)

  let body
  if (isLoading) {
    body = (
      <div className="flex justify-center py-12" role="status" aria-label="Loading spending breakdown">
        <Spinner size="md" />
      </div>
    )
  } else if (error) {
    body = (
      <div className="py-8 text-center" role="alert">
        <p className="text-sm text-body">
          {apiErrorMessage(error) || "Couldn't load the spending breakdown."}
        </p>
        <Button variant="secondary" onClick={() => void refetch()} className="mt-4">
          Retry
        </Button>
      </div>
    )
  } else if (breakdown.rows.length === 0 && household.rows.length === 0) {
    body = <p className="py-8 text-center text-sm text-muted">No posted spending in this range.</p>
  } else {
    const main = breakdown.rows.length === 0 ? (
      <p className="py-8 text-center text-sm text-muted">
        No posted spending from your accounts in this range.
      </p>
    ) : (
      <div className="grid gap-6 lg:grid-cols-[minmax(0,220px)_minmax(0,1fr)] lg:items-start">
        <div className="flex justify-center">
          <div className="relative size-48">
            <svg viewBox="0 0 120 120" className="h-full w-full -rotate-90" role="img" aria-label="Spending by category">
              {breakdown.slices.map((slice, index) => {
                const sliceDrill = slice.drill
                const drillable = sliceDrill !== null
                const length = slice.share * DONUT_CIRCUMFERENCE
                return (
                  <circle
                    key={slice.key}
                    cx="60"
                    cy="60"
                    r={DONUT_RADIUS}
                    fill="none"
                    strokeWidth="18"
                    strokeDasharray={`${length} ${DONUT_CIRCUMFERENCE - length}`}
                    strokeDashoffset={-slice.offset * DONUT_CIRCUMFERENCE}
                    className={drillable ? 'cursor-pointer' : undefined}
                    style={{ stroke: colorFor(index, drillable) }}
                    onClick={sliceDrill ? () => onSelectCategory(sliceDrill) : undefined}
                  >
                    <title>{`${slice.name}: ${format(slice.amount)}${drillable ? ' (click to filter the list)' : ''}`}</title>
                  </circle>
                )
              })}
            </svg>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 px-6 text-center">
              <span className="max-w-24 text-xs text-muted">Total of the categories shown</span>
              <span className="tnum text-lg font-semibold text-ink">{format(breakdown.total)}</span>
            </div>
          </div>
        </div>
        <ul className="divide-y divide-line">
          {breakdown.rows.map((row, index) => (
            <SpendRow
              key={row.key}
              name={row.name}
              color={colorFor(index, row.drill !== null)}
              amount={format(row.amount)}
              share={`${(row.share * 100).toFixed(1)}%`}
              note={row.drill === null ? "Can't filter the list by this." : undefined}
              onPick={pick(row.drill)}
            />
          ))}
        </ul>
      </div>
    )
    body = (
      <>
        {main}
        {household.rows.length > 0 && (
          <section className="mt-6 border-t border-line pt-4">
            <h3 className="text-sm font-semibold text-ink">Household: paid from other accounts</h3>
            <p className="mt-1 text-xs text-muted">
              Household-tagged spending a household member paid from their own accounts. Not included in
              the total or chart above; some of it may have been paid with money moved from accounts you see.
            </p>
            <ul className="mt-2 divide-y divide-line">
              {household.rows.map((row, index) => (
                <SpendRow key={row.key} name={row.name} color={colorFor(index, row.drill !== null)} amount={format(row.amount)} onPick={pick(row.drill)} />
              ))}
            </ul>
            <div className="grid min-h-12 grid-cols-[minmax(0,1fr)_auto] items-center gap-4 border-t border-line px-2 py-2 font-semibold text-ink">
              <span className="text-sm">Total paid from other accounts</span>
              <span className="tnum text-right text-base">{format(household.total)}</span>
            </div>
          </section>
        )}
      </>
    )
  }

  return (
    <Dialog
      values={null}
      onClose={onClose}
      closesOutside
      initialFocus={closeRef}
      aria-labelledby={titleId}
      width="max-w-2xl"
      className="p-4 sm:p-6"
      overlayTestId="spending-breakdown-dialog"
    >
      <DialogHead>
        <div>
          <h2 id={titleId} className="text-lg font-semibold text-ink">Spending breakdown</h2>
          <p className="text-sm text-muted">{rangeLabel}</p>
          {/* Its line is kept, so that the figures stay in place as they are read again. */}
          <p className="h-5 text-sm text-muted" role="status">{isFetching && !isLoading && 'Updating...'}</p>
        </div>
        <Button
          variant="secondary"
          ref={closeRef}
          onClick={onClose}
        >
          Close
        </Button>
      </DialogHead>
      <div className="mt-2">
        <CurrencyControl
          currencies={currencies}
          value={currency}
          onChange={setCurrency}
        />
      </div>
      <div className="mt-4">{body}</div>
      <div className="mt-4 space-y-1 text-xs text-muted">
        <p>Uses only the date range and tag on this page; other filters don't apply.</p>
        <p>
          Posted spending in {currency} only. The filtered list also shows unposted rows, income,
          transfers and other currencies for that category; set Type to Expense to narrow it.
        </p>
        <p>Includes spending from wallets.</p>
        <p>The filtered list also includes Household rows paid from other accounts.</p>
      </div>
    </Dialog>
  )
}
