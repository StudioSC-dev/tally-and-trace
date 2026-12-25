// What is scheduled in a forecast (STU-991): the full reading of the chart, as a table that follows it. On a phone each
// row is two lines. A row's date is the button that chooses its day. A long period's items are in their months (STU-992),
// each closed until it is opened or one of its days is chosen.
import { useId, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { timelineEventAccountLabel, timelineEventAmount, timelineEventName } from '@tally-trace/shared'
import type { CashflowTimelineCurrencyRow } from '@tally-trace/shared'
import { useShowMore } from '../../hooks/useShowMore'
import { Segment } from '../SegmentedControl'
import type { ChosenBy } from './BalanceChart'
import { monthsOf } from './itemMonths'
import type { ItemMonth } from './itemMonths'
import { ShowMore } from './ShowMore'

type Event = CashflowTimelineCurrencyRow['events'][number]

/** How a day was chosen: in the chart, or by pressing one of its items. */
export type ReadBy = ChosenBy | 'item'

interface Reading {
  /** The day being read, and how it was chosen. Choosing one again gives another object. */
  reading: { day: string; by: ReadBy } | null
}

interface TableProps extends Reading {
  events: readonly Event[]
  /** Null clears it. */
  onDay: (day: string | null) => void
  date: (iso: string) => string
  /** An item's amount as written, and what it says when pointed at. */
  amount: (event: Event) => { text: string; title?: string }
  balance: (amount: number) => string
  note: (event: Event) => string | undefined
}

interface Props extends TableProps {
  /** The period is long, so the items are in their months. */
  byMonth?: boolean
  /** What the balances count, said by the title when the page shows others too. */
  counts?: string
  /** Stands between the title and the items. */
  children?: ReactNode
}

const dayOf = (event: Event): string => event.date.slice(0, 10)

/** Below 640px a row is a wrapping line: name and amount, a break, then date, account and balance. */
const ROW = 'max-sm:flex max-sm:flex-wrap max-sm:items-baseline max-sm:gap-x-3 max-sm:px-4 max-sm:pt-3 max-sm:pb-1 max-sm:before:order-3 max-sm:before:basis-full max-sm:before:content-[""]'
const CELL = 'sm:px-4 sm:py-1.5'

function ItemsTable({ events, reading, onDay, date, amount, balance, note, rows }: TableProps & { rows?: RefObject<HTMLTableSectionElement | null> }) {
  return (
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
      <tbody ref={rows} role="rowgroup" className="divide-y divide-line/50 max-sm:block">
        {events.map((e, i) => {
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
  )
}

/** The first items, then more at a press. */
function FirstItems(table: TableProps) {
  const { events, reading } = table
  const { shown, next, showMore, showTo, list } = useShowMore<HTMLTableSectionElement>(events.length)
  // A day that is chosen shows all its items. A mouse passing over adds none.
  if (reading && reading.by !== 'mouse') showTo(events.map(dayOf).lastIndexOf(reading.day))
  return (
    <>
      <ItemsTable {...table} events={events.slice(0, shown)} rows={list} />
      <ShowMore next={next} onPress={showMore} data-testid="timeline-more" />
    </>
  )
}

function Month({ month, open, onToggle, ...table }: Omit<TableProps, 'events'> & { month: ItemMonth<Event>; open: boolean; onToggle: () => void }) {
  const id = useId()
  const { name, events, moneyIn, moneyOut } = month
  return (
    <section data-testid="items-month">
      <h3>
        <button
          type="button"
          className="focus-ring flex min-h-11 w-full flex-wrap items-center gap-x-3 px-4 py-2 text-left text-sm hover:bg-sunken/50 sm:gap-x-6 sm:px-6"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={onToggle}
          data-testid="items-month-toggle"
        >
          <span className="flex items-baseline gap-1.5 font-semibold text-ink">
            <span aria-hidden="true">{open ? '\u25BE' : '\u25B8'}</span>
            <span data-testid="items-month-name">{name}</span>
          </span>{' '}
          <span className="text-muted max-sm:ml-auto" data-testid="items-month-count">{events.length} {events.length === 1 ? 'item' : 'items'}</span>{' '}
          <span className="flex flex-wrap gap-x-4 text-muted max-sm:basis-full max-sm:pl-4 sm:ml-auto sm:gap-x-6">
            <span>In <span className="tnum font-semibold text-ink" data-testid="items-month-in">{table.balance(moneyIn)}</span></span>{' '}
            <span>Out <span className="tnum font-semibold text-ink" data-testid="items-month-out">{table.balance(moneyOut)}</span></span>
          </span>
        </button>
      </h3>
      {open && <div id={id} className="border-t border-line/50"><ItemsTable {...table} events={events} /></div>}
    </section>
  )
}

function Months({ events, ...table }: TableProps) {
  const { reading } = table
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  // A day chosen opens its month, once: it can be closed again while the day stays chosen. A mouse passing over opens none.
  const [followed, setFollowed] = useState<Reading['reading']>(null)
  if (reading !== followed) {
    setFollowed(reading)
    if (reading && reading.by !== 'mouse') setOpen(new Set([...open, reading.day.slice(0, 7)]))
  }
  const toggle = (key: string): void => {
    const next = new Set(open)
    if (!next.delete(key)) next.add(key)
    setOpen(next)
  }
  return (
    <div className="divide-y divide-line">
      {monthsOf(events).map((month) => <Month key={month.key} month={month} open={open.has(month.key)} onToggle={() => toggle(month.key)} {...table} />)}
    </div>
  )
}

/** Give it a `key` of the figures it shows: other ones start with the first items again, or with every month closed. */
export function ScheduledItems({ byMonth = false, counts, children, ...table }: Props) {
  const { events, reading, onDay } = table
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
          {byMonth ? <Months {...table} /> : <FirstItems {...table} />}
        </div>
      )}
    </div>
  )
}
