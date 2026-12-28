import type { ReactNode } from 'react'
import type { ScheduledRow, Transaction, UpcomingOccurrence } from '@tally-trace/shared'
import type { Account } from '../../store/api'
import { formatAmount } from '../../utils/amount'
import type { CurrencyCode } from '../../utils/currency'
import { dayText } from '../../utils/dayTotals'
import { Button } from '../Button'
import { Icon } from '../Icon'
import { ListSheet } from '../ListSheet'
import { useTopBar } from '../../hooks/useTopBar'
import { DueNotes } from '../due/DueRow'
import { occurrenceItem, upcomingTransactionItem } from '../due/dueItem'
import type { DueAction, DueItem, DueLookups } from '../due/dueItem'
import { Day } from './EntryDays'
import { DAY_ROW_CLASS, OPENER_CLASS, TABLE_CELL_CLASS as CELL, TABLE_HEAD_CLASS as HEAD, TABLE_OPENER_CLASS, TABLE_ROW_CLASS as ROW, TILE_COLUMNS_CLASS } from './EntryParts'

/** What a row can do. An occurrence is recorded only by its own buttons: a press beside them does nothing. */
export interface ScheduledActions {
  onOpenTransaction: (transaction: Transaction) => void
  onAct: (occurrence: UpcomingOccurrence, action: DueAction) => void
  onChangeDate: (occurrence: UpcomingOccurrence) => void
}

interface Props extends ScheduledActions {
  rows: readonly ScheduledRow[]
  /** The reply's `auto_post_scheduled`, for what auto-post will do. */
  autoPost: boolean
  /** The Manila day, and the viewer's own for a transaction's Planned or Pending. */
  today: string
  localDay: string
  accountsById: ReadonlyMap<number, Account>
}

/** One row as a bill's parts read it (STU-993), with the day it stands under and its buttons. */
interface Scheduled {
  item: DueItem
  /** Where the server put it: an occurrence's own date, or the one it was moved to. */
  day: string
  onOpen: (() => void) | undefined
  buttons: { label: string; testId: string; run: () => void }[]
}

function scheduledItem(row: ScheduledRow, look: DueLookups, autoPost: boolean, { onOpenTransaction, onAct, onChangeDate }: ScheduledActions): Scheduled {
  if (row.kind === 'transaction') {
    const { transaction } = row
    const read = upcomingTransactionItem(transaction, `txn:${transaction.id}`, look)
    // Someone else's entry, partly seen, names no account in this list.
    const item = transaction.view === 'limited' ? { ...read, accountText: null } : read
    return { item, day: row.day, onOpen: () => onOpenTransaction(transaction), buttons: [] }
  }
  const { occurrence } = row
  const read = occurrenceItem(occurrence, `occ:${occurrence.entry_id}:${occurrence.occurrence_date}`, autoPost, look)
  // Activity's list keeps the minus on a bill: only the lists in Plans leave it off (STU-1032).
  const out = !occurrence.is_transfer && occurrence.entry_type !== 'income'
  const item = out && read.amount ? { ...read, amount: { ...read.amount, text: formatAmount('negative', occurrence.amount, occurrence.currency as CurrencyCode) } } : read
  return {
    item,
    day: row.day,
    onOpen: undefined,
    buttons: [
      ...item.actions.map((action) => ({ label: action.label, testId: action.testId, run: () => onAct(occurrence, action) })),
      ...(item.changeDate === null ? [] : [{ label: 'Change date', testId: 'occurrence-change-date', run: () => onChangeDate(occurrence) }]),
    ],
  }
}

const Tile = ({ icon }: { icon: DueItem['icon'] }) => (
  <span className="flex size-10 shrink-0 items-center justify-center rounded bg-sunken text-body" data-testid="due-tile">
    <Icon name={icon} />
  </span>
)

function Name({ of: { item, onOpen } }: { of: Scheduled }) {
  const className = 'text-left text-base font-semibold wrap-anywhere text-ink'
  return onOpen === undefined ? (
    <p className={className} data-testid="upcoming-occurrence-name">{item.name}</p>
  ) : (
    <button type="button" className={`row-open ${className}`} data-row-title onClick={onOpen} data-testid="upcoming-transaction">{item.name}</button>
  )
}

const Amount = ({ of: { amount } }: { of: DueItem }) =>
  amount && <span className={`tnum text-base font-semibold whitespace-nowrap ${amount.className}`} data-testid="scheduled-amount">{amount.text}</span>

function Buttons({ of: { buttons }, className }: { of: Scheduled; className: string }) {
  if (buttons.length === 0) return null
  return (
    <div className={`flex flex-wrap gap-2 ${className}`}>
      {buttons.map((button) => (
        <Button key={button.testId} variant="secondary" onClick={button.run} className="px-3 py-1 whitespace-nowrap" data-testid={button.testId}>
          {button.label}
        </Button>
      ))}
    </div>
  )
}

/** What the row's element says of it, for both looks. */
const marks = ({ item }: Scheduled) => ({
  'data-testid': 'due-row',
  'data-kind': item.kind,
  'data-view': item.view,
  'data-source': item.source,
  'data-plan': item.plan,
  'data-day': item.day,
})
const openerClass = (row: Scheduled, className: string) => (row.onOpen === undefined ? '' : className)

const Table = ({ rows, today }: { rows: Scheduled[]; today: string }) => (
  <table className="w-full" aria-label="Scheduled" data-testid="scheduled-table">
    <thead className="border-b border-line">
      <tr>
        <th scope="col" className={HEAD}>Date</th>
        <th scope="col" className={`${HEAD} w-1/2`}>What</th>
        <th scope="col" className={`${HEAD} w-1/4`}>Account</th>
        <th scope="col" className={`${HEAD} text-right`}>Amount</th>
        <th scope="col" className={HEAD}><span className="sr-only">Actions</span></th>
      </tr>
    </thead>
    <tbody>
      {rows.map((row) => (
        <tr key={row.item.key} {...marks(row)} className={`${ROW} ${openerClass(row, TABLE_OPENER_CLASS)}`}>
          <td className={`${CELL} text-sm whitespace-nowrap text-muted`}>{dayText(row.day, today)}</td>
          <td className={CELL}>
            <div className="flex items-center gap-3">
              <Tile icon={row.item.icon} />
              <div className="min-w-0">
                <Name of={row} />
                <DueNotes item={row.item} />
              </div>
            </div>
          </td>
          <td className={`${CELL} text-sm wrap-anywhere text-body`} data-testid="scheduled-account">{row.item.accountText}</td>
          <td className={`${CELL} text-right`}><Amount of={row.item} /></td>
          <td className={CELL}><Buttons of={row} className="justify-end lg:flex-nowrap" /></td>
        </tr>
      ))}
    </tbody>
  </table>
)

const PhoneRow = ({ row }: { row: Scheduled }) => (
  <li {...marks(row)} className={`${DAY_ROW_CLASS} ${TILE_COLUMNS_CLASS} ${openerClass(row, OPENER_CLASS)}`}>
    <Tile icon={row.item.icon} />
    <div className="min-w-0">
      <Name of={row} />
      {row.item.accountText !== null && <p className="text-sm wrap-anywhere text-muted" data-testid="scheduled-account">{row.item.accountText}</p>}
      <DueNotes item={row.item} />
    </div>
    <Amount of={row.item} />
    <Buttons of={row} className="col-start-2 -col-end-1 mt-2" />
  </li>
)

/** Rows of one day after another, as the server ordered them. */
function byDay(rows: Scheduled[]): { day: string; rows: Scheduled[] }[] {
  const days: { day: string; rows: Scheduled[] }[] = []
  for (const row of rows) {
    const last = days[days.length - 1]
    if (last?.day === row.day) last.rows.push(row)
    else days.push({ day: row.day, rows: [row] })
  }
  return days
}

/**
 * What is scheduled, in the server's order: a table from 768 px, and on a phone under its days, which have no totals as
 * nothing there is paid yet.
 */
export function ScheduledRows({ rows, autoPost, today, localDay, accountsById, ...actions }: Props) {
  const wide = useTopBar()
  const look: DueLookups = {
    today,
    localDay,
    accountOf: (id) => accountsById.get(id),
    // A row says of its entry what the reply does, and no more.
    entryOf: () => undefined,
    categoryOf: () => undefined,
    creditFor: () => undefined,
  }
  const items = rows.map((row) => scheduledItem(row, look, autoPost, actions))
  let list: ReactNode
  if (wide) list = <Table rows={items} today={today} />
  else {
    list = byDay(items).map(({ day, rows: listed }) => (
      <Day key={day} day={day} today={today}>
        {listed.map((row) => <PhoneRow key={row.item.key} row={row} />)}
      </Day>
    ))
  }
  return <ListSheet data-testid="scheduled-list">{list}</ListSheet>
}
