import type { ReactNode } from 'react'
import type { CurrencyCode, Transaction } from '@tally-trace/shared'
import { dayHeading, dayTotalText, dayTotals } from '../../utils/dayTotals'
import { CategoryTile } from '../CategoryTile'
import { ListSheet } from '../ListSheet'
import { AccountName, DAY_ROW_CLASS as ROW, EntryTitle, MARKED_CLASS, OPENER_CLASS, PendingTitle, TILE_COLUMNS_CLASS } from './EntryParts'
import type { RowSave } from './EntryParts'
import type { EntryRowsProps } from './EntryTable'
import { entryFacts } from './entryFacts'
import type { RowSources } from './entryFacts'
import { itemDay } from './pendingEntries'
import type { ListItem, PendingListRow } from './pendingEntries'

/** The one line under a name. It is cut at its end. */
const Second = ({ children }: { children: ReactNode }) => (
  <p className="flex min-w-0 text-sm whitespace-pre text-muted" data-testid="row-meta">{children}</p>
)
/**
 * What gives way on that line: the words after the accounts, then the accounts' names. Their logos never do. `truncate`
 * would drop the space each part starts with.
 */
const GIVES = 'min-w-0 overflow-hidden text-ellipsis'

function TransactionRow({ transaction, sources, save, marked, onOpen }: { transaction: Transaction; sources: RowSources; save: RowSave; marked: boolean; onOpen: (transaction: Transaction) => void }) {
  const facts = entryFacts(transaction, sources)
  return (
    <li
      className={`${ROW} ${TILE_COLUMNS_CLASS} ${save === undefined ? OPENER_CLASS : 'row-opener relative'} ${marked ? MARKED_CLASS : ''}`}
      data-testid="row"
      data-transaction-id={transaction.id}
      data-pending={save}
      data-highlighted={marked ? 'true' : undefined}
    >
      <CategoryTile type={transaction.transaction_type} color={facts.color} />
      <EntryTitle transaction={transaction} facts={facts} save={save} onOpen={onOpen}>
        <Second>
          <span className="flex max-w-full shrink-0 items-center" data-row-accounts>
            <AccountName of={facts.account} nameClassName={GIVES} />
            {facts.to && (
              <>
                <span> to </span>
                <AccountName of={facts.to} nameClassName={GIVES} />
              </>
            )}
          </span>
          <span className={GIVES}>
            {facts.by && <> · <span data-testid="created-by">{facts.by}</span></>}
            {' · '}
            <span data-fact="category">{facts.category}</span>
            {facts.fee && <> · <span data-fact="fee">{facts.fee}</span></>}
          </span>
        </Second>
      </EntryTitle>
      <span className={`tnum text-right text-base font-semibold whitespace-nowrap ${facts.amount.className}`} data-testid="row-amount">{facts.amount.text}</span>
    </li>
  )
}

function PendingRow({ row, onEdit }: { row: PendingListRow; onEdit: (clientId: string) => void }) {
  return (
    <li
      className={`${ROW} grid-cols-[minmax(0,1fr)_auto] ${row.editClientId === null ? '' : OPENER_CLASS}`}
      data-testid="row"
      data-row-kind="pending-row"
      data-state={row.state}
    >
      <PendingTitle row={row} onEdit={onEdit}>
        <Second><span className={GIVES}>{row.account}</span></Second>
      </PendingTitle>
      <span className="tnum text-right text-base font-semibold whitespace-nowrap text-muted" data-testid="row-amount">{row.amount}</span>
    </li>
  )
}

/** Items under the day they are dated, in the order they come. */
function byDay(items: readonly ListItem[]): Map<string, ListItem[]> {
  const days = new Map<string, ListItem[]>()
  for (const item of items) {
    const day = itemDay(item)
    const listed = days.get(day)
    if (listed) listed.push(item)
    else days.set(day, [item])
  }
  return days
}

interface DayProps {
  day: string
  today: string
  /** What stands at the right end of the heading. */
  total?: ReactNode
  children: ReactNode
}

/** One day of a phone's list: its name, and its rows under it. */
export function Day({ day, today, total, children }: DayProps) {
  return (
    <section data-testid="day" data-day={day}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 border-y border-line bg-sunken px-3 py-1.5 text-sm font-medium text-body in-[[data-day]:first-child]:rounded-t-[calc(var(--radius)_-_1px)] in-[[data-day]:first-child]:border-t-0">
        <h2 data-testid="day-name">{dayHeading(day, today)}</h2>
        {total}
      </div>
      <ul>{children}</ul>
    </section>
  )
}

interface Props extends EntryRowsProps {
  /** The days whose other rows may be on another page, which have no total. */
  cut: ReadonlySet<string>
  /** The currency that comes first in a day's total. */
  mainCurrency: CurrencyCode
}

/**
 * Entries under the days they are dated, on a phone (docs/design-system.md, "A list of entries"). A day's total is the
 * posted income less the posted expenses of the rows under it, in whole centavos and for each currency on its own.
 */
export function EntryDays({ items, sources, rowTargets, highlightedId, onOpen, onEditPending, cut, mainCurrency }: Props) {
  return (
    <ListSheet>
      {[...byDay(items)].map(([day, listed]) => {
        const totals = cut.has(day) ? [] : dayTotals(listed.flatMap((item) => (item.kind === 'row' ? [item.row] : [])), mainCurrency)
        return (
          <Day
            key={day}
            day={day}
            today={sources.today}
            total={
              totals.length > 0 && (
                <span className="tnum flex flex-wrap justify-end gap-x-3" data-testid="day-total">
                  {totals.map((total) => <span key={total.currency} data-currency={total.currency}>{dayTotalText(total)}</span>)}
                </span>
              )
            }
          >
            {listed.map((item) =>
              item.kind === 'row' ? (
                <TransactionRow key={item.row.id} transaction={item.row} sources={sources} save={rowTargets.get(item.row.id)} marked={highlightedId === item.row.id} onOpen={onOpen} />
              ) : (
                <PendingRow key={item.row.key} row={item.row} onEdit={onEditPending} />
              ),
            )}
          </Day>
        )
      })}
    </ListSheet>
  )
}
