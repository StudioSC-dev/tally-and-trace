import { useId } from 'react'
import { accountLeg } from '@tally-trace/shared'
import type { OutboxKind } from '@tally-trace/shared'
import { useTopBar } from '../hooks/useTopBar'
import type { CurrencyCode, Transaction } from '../store/api'
import { CategoryTile } from './CategoryTile'
import { ListSheet } from './ListSheet'
import { accountAmount } from './transactions/accountAmount'
import { entryFacts } from './transactions/entryFacts'
import type { RowSources } from './transactions/entryFacts'
import {
  DAY_ROW_CLASS, EntryTitle, GIVES, OPENER_CLASS, Reconciled, ScheduleLine, Second, TABLE_CELL_CLASS as CELL, TABLE_HEAD_CLASS as HEAD, TABLE_OPENER_CLASS, TABLE_ROW_CLASS, TILE_COLUMNS_CLASS, Under,
} from './transactions/EntryParts'

interface Reading {
  accountId: number
  accountCurrency: CurrencyCode
  sources: RowSources
}
interface RowProps extends Reading {
  row: Transaction
  /** A save of the row's own that is under way. It says so, and the row can't be opened. */
  pending: OutboxKind | undefined
  onOpen: (row: Transaction) => void
  /** No row can be opened for now (the list is being read again). */
  openDisabled: boolean
}

/** What a row says of the account it is listed for: its amount there with the notes under it, and a transfer's other account. */
function accountFacts(row: Transaction, { accountId, accountCurrency, sources }: Reading) {
  const facts = entryFacts(row, sources)
  const leg = accountLeg(row, accountId, accountCurrency)
  const money = accountAmount(row, leg)
  const other = leg.counterpartName ?? sources.accountOf(leg.counterpartId)?.name ?? 'Other account'
  return {
    ...facts,
    direction: leg.direction ?? 'none',
    money,
    other: row.transaction_type === 'transfer' && leg.direction !== null ? `${leg.direction === 'out' ? 'To' : 'From'} ${other}` : null,
    // The account that pays the fee has it in its amount, and the note there says so.
    fee: money.fee === null ? facts.fee : null,
  }
}

const dataOf = (row: Transaction, pending: OutboxKind | undefined, direction: string) => ({
  'data-testid': 'account-transaction', 'data-transaction-id': row.id, 'data-pending': pending, 'data-view': row.view, 'data-direction': direction,
})

type Money = ReturnType<typeof accountAmount>

/** The account's amount, never cut or wrapped. */
const Amount = ({ money: { amountText, amountClassName }, notes }: { money: Money; notes: string | undefined }) => (
  <span className={`tnum text-right text-base font-semibold whitespace-nowrap ${amountClassName}`} data-testid="account-transaction-amount" aria-describedby={notes}>
    {amountText}
  </span>
)

const hasNotes = ({ effectNote, fee }: Money): boolean => effectNote !== null || fee !== null
/** What the amount leaves unsaid: what it is an estimate of, and the fee in it. */
const Notes = ({ money: { effectNote, fee } }: { money: Money }) => (
  <>
    {effectNote && <span className="block" data-testid="account-transaction-effect-note">{effectNote}</span>}
    {fee && <Under name="fee">{fee}</Under>}
  </>
)

function TableRow({ row, pending, onOpen, openDisabled, ...reading }: RowProps) {
  const { money, other, direction, ...facts } = accountFacts(row, reading)
  const notesId = useId()
  const locked = openDisabled || pending !== undefined
  return (
    <tr className={`${TABLE_ROW_CLASS} ${locked ? 'row-opener' : TABLE_OPENER_CLASS}`} {...dataOf(row, pending, direction)}>
      <td className={`${CELL} text-sm whitespace-nowrap text-muted`} data-col="date">
        {facts.date}
        {facts.posted && <Under name="posted">{facts.posted}</Under>}
      </td>
      <td className={`${CELL} max-w-0`} data-col="what">
        <div className="flex items-center gap-3">
          <CategoryTile type={row.transaction_type} color={facts.color} />
          <EntryTitle transaction={row} facts={facts} save={pending} onOpen={onOpen} locked={openDisabled}>
            {other && <p className="text-sm wrap-anywhere text-body" data-testid="account-transaction-counterpart">{other}</p>}
            <ScheduleLine facts={facts} />
            {facts.by && <p className="truncate text-sm text-muted" data-testid="created-by">{facts.by}</p>}
          </EntryTitle>
        </div>
      </td>
      <td className={`${CELL} max-w-0 text-sm wrap-anywhere text-muted`} data-col="category">
        {facts.category}
        {facts.fee && <Under name="fee">{facts.fee}</Under>}
      </td>
      <td className={`${CELL} text-right whitespace-nowrap`} data-col="amount">
        <Amount money={money} notes={hasNotes(money) ? notesId : undefined} />
        {hasNotes(money) && <div id={notesId} className="ml-auto w-36 text-sm text-balance whitespace-normal text-muted lg:w-64"><Notes money={money} /></div>}
        {facts.original && <Under name="original">{facts.original}</Under>}
        {facts.projected && <Under name="projected">{facts.projected}</Under>}
      </td>
    </tr>
  )
}

function PhoneRow({ row, pending, onOpen, openDisabled, ...reading }: RowProps) {
  const { money, other, direction, ...facts } = accountFacts(row, reading)
  const notesId = useId()
  const checked = facts.posted !== null || facts.reconciled
  const locked = openDisabled || pending !== undefined
  return (
    <li className={`${DAY_ROW_CLASS} ${TILE_COLUMNS_CLASS} ${locked ? 'row-opener relative' : OPENER_CLASS}`} {...dataOf(row, pending, direction)}>
      <CategoryTile type={row.transaction_type} color={facts.color} />
      <EntryTitle transaction={row} facts={facts} save={pending} onOpen={onOpen} locked={openDisabled}>
        <Second>
          <span className="shrink-0">{facts.date}</span>
          <span className={GIVES}>
            {other && <> · <span data-testid="account-transaction-counterpart">{other}</span></>}
            {facts.by && <> · <span data-testid="created-by">{facts.by}</span></>}
            {' · '}
            <span data-fact="category">{facts.category}</span>
            {facts.fee && <> · <span data-fact="fee">{facts.fee}</span></>}
          </span>
        </Second>
      </EntryTitle>
      <div className="text-right">
        <Amount money={money} notes={hasNotes(money) ? notesId : undefined} />
        {facts.original && <Under name="original">{facts.original}</Under>}
        {facts.projected && <Under name="projected">{facts.projected}</Under>}
      </div>
      {/* Too long to stand beside the name, or not to be cut on its second line, so they have the row's width under both.
          When it was posted and that it is reconciled are said here because the form that a press opens may not say them. */}
      {(checked || hasNotes(money)) && (
        <div className="col-span-2 col-start-2 flex flex-wrap justify-between gap-x-3 text-sm text-muted">
          {checked && (
            <p data-testid="row-checked">
              {facts.posted && <span data-fact="posted">{facts.posted}</span>}
              {facts.posted && facts.reconciled && ' · '}
              {facts.reconciled && <Reconciled />}
            </p>
          )}
          {hasNotes(money) && <div id={notesId} className="ml-auto text-right"><Notes money={money} /></div>}
        </div>
      )}
    </li>
  )
}

interface ListProps extends Omit<RowProps, 'row' | 'pending'> {
  items: Transaction[]
  /** The rows with a save of their own under way, by id. */
  pendingTargets: ReadonlyMap<number, OutboxKind>
}

/**
 * What touched one account, as that account's side of it (docs/design-system.md, "A list of entries"): a table from
 * 768 px, and rows with their date on the second line on a phone. No day has a heading or a total here.
 */
export function AccountTransactionList({ items, pendingTargets, ...rest }: ListProps) {
  const Row = useTopBar() ? TableRow : PhoneRow
  const rows = items.map((row) => <Row key={row.id} row={row} pending={pendingTargets.get(row.id)} {...rest} />)
  return (
    <ListSheet>
      {Row === PhoneRow ? (
        <ul data-without-days data-testid="account-transaction-list">{rows}</ul>
      ) : (
        <table className="w-full" aria-label="Transactions" data-testid="account-transaction-list">
          <thead className="border-b border-line">
            <tr>
              <th scope="col" className={HEAD}>Date</th>
              <th scope="col" className={`${HEAD} w-3/5`}>What</th>
              <th scope="col" className={`${HEAD} w-1/4`}>Category</th>
              <th scope="col" className={`${HEAD} text-right`}>Amount</th>
            </tr>
          </thead>
          <tbody>{rows}</tbody>
        </table>
      )}
    </ListSheet>
  )
}
