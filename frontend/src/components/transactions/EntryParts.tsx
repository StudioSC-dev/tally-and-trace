// The parts a list's table and a phone's days share: an entry's name and state, and the accounts it names.
import { useId } from 'react'
import type { ReactNode } from 'react'
import type { TransactionStatus } from '@tally-trace/shared'
import type { Transaction } from '../../store/api'
import { RowAccountMark } from '../bankLogo/BankMark'
import { Spinner } from '../Loading'
import { useRowTags } from '../rowTags'
import { StatusText } from '../StatusText'
import type { StatusTone } from '../StatusText'
import type { EntryFacts, RowAccount } from './entryFacts'
import type { PendingListRow } from './pendingEntries'
import { STATUS_LABELS, TRANSACTION_TYPE_LABELS } from './useTransactionDialogs'

const STATUS_TONES: Record<TransactionStatus, StatusTone> = { posted: 'ok', pending: 'muted', planned: 'muted' }

/** A row's save of its own, under way: which it is, or undefined. */
export type RowSave = string | undefined

/** What a row and its title have in common: a stretched button needs a box of its own to stretch over (`.row-open`). */
export const OPENER_CLASS = 'row-opener relative cursor-pointer hover:bg-sunken'

/** The same for a table's row, whose cells take the colour: they can follow the sheet's corners, and a row can't. */
export const TABLE_OPENER_CLASS = 'row-opener cursor-pointer [&:hover>td]:bg-sunken'

export const TABLE_HEAD_CLASS = 'px-3 py-2.5 text-left text-sm font-medium text-muted first:pl-5 last:pr-5'
export const TABLE_CELL_CLASS =
  'px-3 py-1.5 align-middle first:pl-5 last:pr-5 in-[tr:last-child]:first:rounded-bl-[calc(var(--radius)_-_1px)] in-[tr:last-child]:last:rounded-br-[calc(var(--radius)_-_1px)]'
/** The row's own box, which its name's button stretches over: `relative` alone isn't one in every browser on a table's row. */
export const TABLE_ROW_CLASS = 'relative h-[calc(3.5rem+1px)] last:h-14 translate-0 border-b border-line last:border-b-0'

/** A row under a phone's day. The list's last one follows the sheet's corners. */
export const DAY_ROW_CLASS =
  'grid min-h-[calc(4rem+1px)] items-center gap-x-3 border-b border-line px-3 py-2 last:min-h-16 last:border-b-0 in-[:is([data-day]:last-child,[data-without-days])]:last:rounded-b-[calc(var(--radius)_-_1px)]'
/** Its columns when it starts with a tile. */
export const TILE_COLUMNS_CLASS = 'grid-cols-[2.5rem_minmax(0,1fr)_auto]'

/** Marked for a moment by a toast's View. */
export const MARKED_CLASS = 'ring-2 ring-inset ring-ink'

const Saving = ({ children }: { children: ReactNode }) => (
  <span className="inline-flex items-center gap-1 text-sm font-medium text-muted" data-testid="row-saving">
    <Spinner size="xs" />
    {children}
  </span>
)

/** The words beside a row's name: its own save, or that it isn't posted yet. A posted row says nothing. */
function EntryState({ status, save }: { status: TransactionStatus; save: RowSave }) {
  if (save !== undefined) return <Saving>{save === 'delete' ? 'Deleting…' : 'Saving…'}</Saving>
  if (status === 'posted') return null
  return <StatusText tone={STATUS_TONES[status]} data-testid="transaction-status">{STATUS_LABELS[status]}</StatusText>
}

interface TitleProps {
  title: string
  /** Said to a screen reader after the name. */
  about?: string | undefined
  state?: ReactNode
  tags?: Transaction['tags']
  /** Undefined: the row can't be opened at all, and its title is plain text. */
  onOpen: (() => void) | undefined
  /** It can't be opened for now. */
  openDisabled?: boolean
  /** Lines under the name. */
  children?: ReactNode
}

/** A row's first line: its name, which is the one button that opens it, its state, and the tags there is room for. */
function RowTitle({ title, about, state, tags = [], onOpen, openDisabled = false, children }: TitleProps) {
  const { lineRef, chips, rest } = useRowTags(tags)
  const aboutId = useId()
  const className = 'min-w-0 truncate text-left text-base font-semibold text-ink'
  return (
    <div className="min-w-0 flex-1">
      <div ref={lineRef} className="flex min-w-0 items-center gap-2">
        {onOpen === undefined ? (
          <p data-row-title className={className}>{title}</p>
        ) : (
          <button
            type="button"
            data-testid="row-open"
            data-row-title
            aria-disabled={openDisabled ? 'true' : undefined}
            aria-describedby={about === undefined ? undefined : aboutId}
            className={`row-open ${className} ${openDisabled ? 'cursor-default' : ''}`}
            onClick={onOpen}
          >
            {title}
          </button>
        )}
        {about !== undefined && <span id={aboutId} hidden>{about}</span>}
        {state && <span data-testid="row-badges" data-row-badge className="flex shrink-0 items-center gap-1.5">{state}</span>}
        {chips}
      </div>
      {children}
      {rest()}
    </div>
  )
}

interface EntryTitleProps {
  transaction: Transaction
  facts: EntryFacts
  save: RowSave
  onOpen: (transaction: Transaction) => void
  /** No row can be opened for now. */
  locked?: boolean
  children?: ReactNode
}

export function EntryTitle({ transaction, facts, save, onOpen, locked = false, children }: EntryTitleProps) {
  // A row with a save of its own is read-only until it settles (STU-605).
  const closed = locked || save !== undefined
  return (
    <RowTitle
      title={facts.description}
      about={TRANSACTION_TYPE_LABELS[transaction.transaction_type]}
      state={facts.status === 'posted' && save === undefined ? undefined : <EntryState status={facts.status} save={save} />}
      tags={transaction.tags}
      onOpen={() => {
        if (!closed) onOpen(transaction)
      }}
      openDisabled={closed}
    >
      {children}
    </RowTitle>
  )
}

/** A new entry still being saved, or not saved. A refused one is opened again by a press. */
export function PendingTitle({ row, onEdit, children }: { row: PendingListRow; onEdit: (clientId: string) => void; children?: ReactNode }) {
  const { editClientId } = row
  return (
    <RowTitle
      title={row.description}
      state={
        row.state === 'saving' ? (
          <Saving>Saving…</Saving>
        ) : (
          <span className="text-sm font-medium text-muted">{editClientId === null ? 'Not saved' : 'Not saved, tap to edit'}</span>
        )
      }
      onOpen={editClientId === null ? undefined : () => onEdit(editClientId)}
    >
      {children}
    </RowTitle>
  )
}

/** An account's logo and name, on one line of text. In a flex line, `nameClassName` lets the name give way and not the logo. */
export function AccountName({ of: { account, name }, nameClassName }: { of: RowAccount; nameClassName?: string }) {
  return (
    <>
      <RowAccountMark account={account} className="mr-1.5 shrink-0 align-middle" networkClassName="mr-1.5 inline-block shrink-0 align-middle" />
      <span className={nameClassName} data-row-account-name>{name}</span>
    </>
  )
}

/** A line under what a table's cell says. */
export const Under = ({ children, name }: { children: ReactNode; name: string }) => (
  <span className="block text-sm text-muted" data-fact={name}>{children}</span>
)

/** The one line under a name. It is cut at its end. */
export const Second = ({ children }: { children: ReactNode }) => (
  <p className="flex min-w-0 text-sm whitespace-pre text-muted" data-testid="row-meta">{children}</p>
)
/**
 * What gives way on that line: the words after the accounts, then the accounts' names. Their logos never do. `truncate`
 * would drop the space each part starts with.
 */
export const GIVES = 'min-w-0 overflow-hidden text-ellipsis'

export const Reconciled = () => <span className="font-medium text-ok" data-fact="reconciled">Reconciled</span>

/** Under a name in a table: the recurring entry it is of, and whether it is reconciled. */
export function ScheduleLine({ facts: { schedule, reconciled } }: { facts: Pick<EntryFacts, 'schedule' | 'reconciled'> }) {
  if (!schedule && !reconciled) return null
  return (
    <p className="truncate text-sm text-muted" data-testid="row-meta">
      {schedule && <span data-fact="schedule">{schedule}</span>}
      {schedule && reconciled && ' · '}
      {reconciled && <Reconciled />}
    </p>
  )
}
