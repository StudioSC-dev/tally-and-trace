import type { ReactNode } from 'react'
import type { Transaction } from '../../store/api'
import { dayText } from '../../utils/dayTotals'
import { CategoryTile } from '../CategoryTile'
import { ListSheet } from '../ListSheet'
import { AccountName, EntryTitle, MARKED_CLASS, PendingTitle, TABLE_CELL_CLASS as CELL, TABLE_HEAD_CLASS as HEAD, TABLE_OPENER_CLASS, TABLE_ROW_CLASS as ROW } from './EntryParts'
import type { RowSave } from './EntryParts'
import { entryFacts } from './entryFacts'
import type { RowSources } from './entryFacts'
import { itemDay } from './pendingEntries'
import type { ListItem, PendingListRow } from './pendingEntries'

export interface EntryRowsProps {
  items: ListItem[]
  sources: RowSources
  /** The rows with a save of their own under way, and which. */
  rowTargets: ReadonlyMap<number, string>
  /** The row a toast's View went to. */
  highlightedId: number | null
  onOpen: (transaction: Transaction) => void
  onEditPending: (clientId: string) => void
}

const Under = ({ children, name }: { children: ReactNode; name: string }) => (
  <span className="block text-sm text-muted" data-fact={name}>{children}</span>
)

function TransactionRow({ transaction, sources, save, marked, onOpen }: { transaction: Transaction; sources: RowSources; save: RowSave; marked: boolean; onOpen: (transaction: Transaction) => void }) {
  const facts = entryFacts(transaction, sources)
  return (
    <tr
      className={`${ROW} ${save === undefined ? TABLE_OPENER_CLASS : 'row-opener'} ${marked ? MARKED_CLASS : ''}`}
      data-testid="row"
      data-transaction-id={transaction.id}
      data-pending={save}
      data-highlighted={marked ? 'true' : undefined}
    >
      <td className={`${CELL} text-sm whitespace-nowrap text-muted`} data-col="date">
        {facts.date}
        {facts.posted && <Under name="posted">{facts.posted}</Under>}
      </td>
      <td className={`${CELL} max-w-0`} data-col="what">
        <div className="flex items-center gap-3">
          <CategoryTile type={transaction.transaction_type} color={facts.color} />
          <EntryTitle transaction={transaction} facts={facts} save={save} onOpen={onOpen}>
            {(facts.schedule || facts.reconciled) && (
              <p className="truncate text-sm text-muted" data-testid="row-meta">
                {facts.schedule && <span data-fact="schedule">{facts.schedule}</span>}
                {facts.schedule && facts.reconciled && ' · '}
                {facts.reconciled && <span className="font-medium text-ok" data-fact="reconciled">Reconciled</span>}
              </p>
            )}
          </EntryTitle>
        </div>
      </td>
      <td className={`${CELL} max-w-0 text-sm wrap-anywhere text-body`} data-col="account">
        <span data-row-accounts>
          <span className="block"><AccountName of={facts.account} /></span>{' '}
          {facts.to && <span className="block">to <AccountName of={facts.to} /></span>}
        </span>
        {facts.by && <span className="block text-muted" data-testid="created-by">{facts.by}</span>}
      </td>
      <td className={`${CELL} max-w-0 text-sm wrap-anywhere text-muted`} data-col="category">
        {facts.category}
        {facts.fee && <Under name="fee">{facts.fee}</Under>}
      </td>
      <td className={`${CELL} text-right whitespace-nowrap`} data-col="amount">
        <span className={`tnum text-base font-semibold ${facts.amount.className}`} data-testid="row-amount">{facts.amount.text}</span>
        {facts.original && <Under name="original">{facts.original}</Under>}
        {facts.projected && <Under name="projected">{facts.projected}</Under>}
      </td>
    </tr>
  )
}

function PendingRow({ row, today, onEdit }: { row: PendingListRow; today: string; onEdit: (clientId: string) => void }) {
  return (
    <tr className={`${ROW} ${row.editClientId === null ? '' : TABLE_OPENER_CLASS}`} data-testid="row" data-row-kind="pending-row" data-state={row.state}>
      <td className={`${CELL} text-sm whitespace-nowrap text-muted`} data-col="date">{dayText(itemDay({ kind: 'pending', row }), today)}</td>
      <td className={`${CELL} max-w-0`} data-col="what">
        <PendingTitle row={row} onEdit={onEdit} />
      </td>
      <td className={`${CELL} max-w-0 text-sm wrap-anywhere text-body`} data-col="account">{row.account}</td>
      <td className={CELL} data-col="category" />
      <td className={`${CELL} tnum text-right text-base font-semibold whitespace-nowrap text-muted`} data-col="amount">{row.amount}</td>
    </tr>
  )
}

/**
 * Entries as a table, from 768 px (docs/design-system.md, "A list of entries"): the amount is never cut, and the other
 * columns share what is left of the width. The rows follow each other with no day between them and no total.
 */
export function EntryTable({ items, sources, rowTargets, highlightedId, onOpen, onEditPending }: EntryRowsProps) {
  return (
    <ListSheet>
      <table className="w-full" aria-label="Transactions" data-testid="entry-table">
        <thead className="border-b border-line">
          <tr>
            <th scope="col" className={HEAD}>Date</th>
            <th scope="col" className={`${HEAD} w-[46%]`}>What</th>
            <th scope="col" className={`${HEAD} w-[26%]`}>Account</th>
            <th scope="col" className={`${HEAD} w-[18%]`}>Category</th>
            <th scope="col" className={`${HEAD} text-right`}>Amount</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) =>
            item.kind === 'row' ? (
              <TransactionRow key={item.row.id} transaction={item.row} sources={sources} save={rowTargets.get(item.row.id)} marked={highlightedId === item.row.id} onOpen={onOpen} />
            ) : (
              <PendingRow key={item.row.key} row={item.row} today={sources.today} onEdit={onEditPending} />
            ),
          )}
        </tbody>
      </table>
    </ListSheet>
  )
}
