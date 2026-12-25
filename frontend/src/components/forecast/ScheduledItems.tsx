// What is scheduled in a forecast (STU-991): the full reading of the chart, as a table that follows it. On a phone each
// row is two lines. A row's date is the button that chooses its day.
import { useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { timelineEventAccountLabel, timelineEventAmount, timelineEventName } from '@tally-trace/shared'
import type { CashflowTimelineCurrencyRow } from '@tally-trace/shared'
import { Button } from '../Button'
import { Segment } from '../SegmentedControl'
import type { ChosenBy } from './BalanceChart'

type Event = CashflowTimelineCurrencyRow['events'][number]

/** How a day was chosen: in the chart, or by pressing one of its items. */
export type ReadBy = ChosenBy | 'item'

interface Props {
  events: readonly Event[]
  /** The day being read, and how it was chosen. */
  reading: { day: string; by: ReadBy } | null
  /** Null clears it. */
  onDay: (day: string | null) => void
  date: (iso: string) => string
  /** An item's amount as written, and what it says when pointed at. */
  amount: (event: Event) => { text: string; title?: string }
  balance: (amount: number) => string
  note: (event: Event) => string | undefined
  /** What the balances count, said by the title when the page shows others too. */
  counts?: string
  /** Stands between the title and the items. */
  children?: ReactNode
}

const FIRST = 8
const MORE = 12
const dayOf = (event: Event): string => event.date.slice(0, 10)

/** Below 640px a row is a wrapping line: name and amount, a break, then date, account and balance. */
const ROW = 'max-sm:flex max-sm:flex-wrap max-sm:items-baseline max-sm:gap-x-3 max-sm:px-4 max-sm:pt-3 max-sm:pb-1 max-sm:before:order-3 max-sm:before:basis-full max-sm:before:content-[""]'
const CELL = 'sm:px-4 sm:py-1.5'

/** Give it a `key` of the figures it shows: other ones start with the first items again. */
export function ScheduledItems({ events, reading, onDay, date, amount, balance, note, counts, children }: Props) {
  const [shown, setShown] = useState(FIRST)
  // A day that is chosen shows all its items. A mouse passing over adds none.
  const last = reading && reading.by !== 'mouse' ? events.map(dayOf).lastIndexOf(reading.day) : -1
  if (last >= shown) setShown(shown + Math.ceil((last + 1 - shown) / MORE) * MORE)

  // The button goes with the last items, and its focus passes to the first of them.
  const list = useRef<HTMLTableSectionElement>(null)
  const focusOn = useRef<number | null>(null)
  useLayoutEffect(() => {
    if (focusOn.current === null) return
    list.current?.rows[focusOn.current]?.querySelector('button')?.focus({ preventScroll: true })
    focusOn.current = null
  }, [shown])
  const left = events.length - shown
  const showMore = (): void => {
    if (left <= MORE) focusOn.current = shown
    setShown(shown + MORE)
  }

  return (
    <div className="card" data-testid="scheduled-items">
      <div className="border-b border-line p-4 sm:p-6">
        <h2 className="flex items-center justify-between text-lg font-semibold text-ink">
          Scheduled items <span className="badge badge-info">{events.length}</span>
        </h2>
        {counts !== undefined && <p className="mt-1 text-sm text-muted" data-testid="scheduled-items-counts">{counts}</p>}
      </div>
      {children}
      {events.length === 0 ? (
        <p className="p-4 text-sm text-muted sm:p-6">No income or payables scheduled in this window.</p>
      ) : (
        <div
          onKeyDown={(e) => {
            if (e.key === 'Escape' && reading) onDay(null)
          }}
        >
          <table role="table" className="w-full text-sm max-sm:block">
            <thead role="rowgroup" className="max-sm:sr-only">
              <tr role="row" className="border-b border-line text-left text-xs font-semibold text-muted">
                <th role="columnheader" className="px-4 py-3 sm:pl-6">Date</th>
                <th role="columnheader" className="px-4 py-3">Item</th>
                <th role="columnheader" className="px-4 py-3">Account</th>
                <th role="columnheader" className="px-4 py-3 text-right">Amount</th>
                <th role="columnheader" className="px-4 py-3 text-right sm:pr-6">Running balance</th>
              </tr>
            </thead>
            <tbody ref={list} role="rowgroup" className="divide-y divide-line/50 max-sm:block">
              {events.slice(0, shown).map((e, i) => {
                const chosen = reading?.day === dayOf(e)
                const { text, title } = amount(e)
                const covered = note(e)
                return (
                  <tr
                    key={e.view === 'limited' ? e.public_id : `${e.source}-${e.source_id}-${i}`}
                    role="row"
                    className={`cursor-pointer transition-colors duration-150 ${ROW} ${chosen ? 'bg-sunken' : 'hover:bg-sunken/50'}`}
                    data-testid="timeline-row"
                    data-chosen={chosen ? '' : undefined}
                    onClick={() => onDay(dayOf(e))}
                  >
                    <td role="cell" className={`${CELL} whitespace-nowrap max-sm:order-4 sm:pl-4`}>
                      <Segment selected={chosen} className="w-26 px-2 text-left py-1.5 text-sm transition-colors max-sm:-ml-2" onClick={() => onDay(dayOf(e))} data-testid="timeline-date">{date(e.date)}</Segment>
                    </td>
                    <td role="cell" className={`${CELL} min-w-0 text-ink max-sm:order-1 max-sm:flex-1`}>
                      <span className="wrap-anywhere" data-testid="timeline-name">{timelineEventName(e)}</span>
                      {covered !== undefined && <span className="block text-xs text-muted" data-testid="timeline-overflow-note">{covered}</span>}
                    </td>
                    <td role="cell" className={`${CELL} min-w-0 text-muted wrap-anywhere max-sm:order-5 max-sm:flex-1`} data-testid="timeline-account">{timelineEventAccountLabel(e)}</td>
                    <td role="cell" className={`${CELL} text-right font-medium max-sm:order-2 max-sm:max-w-3/5 ${timelineEventAmount(e) >= 0 ? 'text-ok' : 'text-danger'}`}>
                      <span title={title} data-testid="timeline-amount">{text}</span>
                    </td>
                    <td role="cell" className={`${CELL} text-right font-semibold max-sm:order-6 sm:pr-6 ${e.running_balance < 0 ? 'text-danger' : 'text-ink'}`} data-testid="timeline-balance">
                      {balance(e.running_balance)}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {left > 0 && (
            <div className="border-t border-line/50 p-4 sm:px-6">
              <Button variant="secondary" onClick={showMore} data-testid="timeline-more">Show {Math.min(MORE, left)} more</Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
