import { formatEntryDate, isLimited, postingDay, transactionDate, transactionDescription, transactionStatus } from '@tally-trace/shared'
import type { TransactionStatus } from '@tally-trace/shared'
import type { Account, Transaction } from '../../store/api'
import { formatCurrency } from '../../utils/currency'
import type { CurrencyCode } from '../../utils/currency'
import { createdByLabel, foldFacts, isSharedAccount } from '../../utils/createdBy'
import { RowAccountMark } from '../bankLogo/BankMark'
import { hasRowMark } from '../bankLogo/banks'
import { Spinner } from '../Loading'
import { Row } from '../Row'
import { StatusText } from '../StatusText'
import type { StatusTone } from '../StatusText'
import type { PendingListRow } from './pendingEntries'
import type { transactionMeta } from './transactionMeta'
import { STATUS_LABELS, TRANSACTION_TYPE_LABELS } from './useTransactionDialogs'

/** A row's status as a dot and a word: Posted is done (ok); Pending and Planned stay quiet captions (STU-743). */
const ROW_STATUS_TONES: Record<TransactionStatus, StatusTone> = { posted: 'ok', pending: 'muted', planned: 'muted' }

/**
 * On a phone, a row that shows an account mark lays its meta out across the row's full width under the title and the
 * amount (`Row`'s `wideMeta`), so a wide amount never cuts the date, and puts its marks and names on a line of their
 * own after the date and before any tags (STU-815). From `sm` up they stay on the meta line.
 */
const MARKED_LINE = 'max-sm:basis-full'

/** What a row is read with. */
export interface RowSources {
  accounts: Account[]
  accountOf: (id: number | null | undefined) => Account | undefined
  getMeta: (transaction: Transaction) => ReturnType<typeof transactionMeta>
  viewerName: string | null
  /** The viewer's local day, for the row's status. */
  today: string
}

interface ActivityRowProps {
  transaction: Transaction
  sources: RowSources
  /** The row's own save under way, or undefined. */
  pendingKind: string | undefined
  /** Marked for a moment by a toast's View. */
  highlighted: boolean
  onOpen: (transaction: Transaction) => void
}

/** One transaction in Activity's list. */
export function ActivityRow({ transaction, sources: { accounts, accountOf, getMeta, viewerName, today }, pendingKind, highlighted, onOpen }: ActivityRowProps) {
  const {
    accountLabel,
    sourceLabel,
    destinationLabel,
    categoryName,
    amountLabel,
    projectedLabel,
    transferFeeLabel,
    amountClass,
    scheduleLabel,
  } = getMeta(transaction)
  const rowDate = transactionDate(transaction)
  const exactDate = formatEntryDate(rowDate)
  const status = transactionStatus(transaction, today)
  const postedDay =
    !isLimited(transaction) && transaction.posting_date ? postingDay(transaction.posting_date) : null
  const postedDate =
    !isLimited(transaction) && transaction.posting_date
      ? postedDay
        ? formatEntryDate(postedDay)
        : 'Invalid date'
      : null
  // An unposted row reads on the gutter tone; the sheet's rule stays its only line.
  const cardStateClasses = transaction.is_posted ? '' : 'bg-sunken'
  const description = transactionDescription(transaction)?.trim() || 'Untitled transaction'
  // A row with a save of its own in the outbox is read-only until it settles (STU-605).
  const actionable = pendingKind === undefined
  const open = () => {
    if (actionable) onOpen(transaction)
  }
  const hasOriginal = !isLimited(transaction) && transaction.original_amount != null && transaction.original_currency

  // Each fact once: the date, the account (with who entered it, when that is worth saying) and the category (with the
  // type and a transfer's fee) lead; the rest (schedule, projected, original, posted, reconciled) fold into the third item, so a row is never taller than its one meta line.
  const sharedAccount =
    !isLimited(transaction) &&
    [transaction.account_id, transaction.transfer_from_account_id, transaction.transfer_to_account_id].some(
      (id) => id != null && isSharedAccount(accounts.find((a) => a.id === id)),
    )
  const by = createdByLabel(transaction.created_by, viewerName, sharedAccount || isLimited(transaction))
  // Each account name with its mark beside it: its bank's logo, the cash mark, or a card's network logo when it has
  // no bank (STU-813, STU-815). A full row whose account `accounts` lacks shows the looked-up name in place of its
  // fallback label; a Limited row keeps its reference's name. A transfer with no mark on either side keeps its one
  // line of text.
  const limited = isLimited(transaction)
  const nameOf = (id: number | null | undefined, label: string) => (limited ? label : accountOf(id)?.name ?? label)
  const named = (id: number | null | undefined, label: string) => (
    <>
      <RowAccountMark account={accountOf(id)} className="mr-1" networkClassName="mr-1 inline-block align-middle" />
      {nameOf(id, label)}
    </>
  )
  const sourceId = limited ? transaction.account?.id : transaction.transfer_from_account_id ?? transaction.account_id
  const destinationId = limited ? transaction.counterpart?.id : transaction.transfer_to_account_id
  const markedTransfer =
    transaction.transaction_type === 'transfer' && (hasRowMark(accountOf(sourceId)) || hasRowMark(accountOf(destinationId)))
  const singleId = limited ? transaction.account?.id : transaction.account_id
  const markedSingle = transaction.transaction_type !== 'transfer' && hasRowMark(accountOf(singleId))
  // One side of a transfer that shows a mark, as two columns: its mark (an empty column without one), never cut, and
  // its name, cut on its own.
  const side = (id: number | null | undefined, label: string) => (
    <>
      <span>
        <RowAccountMark account={accountOf(id)} className="mr-1" networkClassName="mr-1 block" />
      </span>
      <span className="min-w-0 truncate" data-row-account-name>
        {nameOf(id, label)}
      </span>
    </>
  )
  const accountText =
    transaction.transaction_type !== 'transfer'
      ? named(singleId, accountLabel)
      : `${nameOf(sourceId, sourceLabel)} to ${nameOf(destinationId, destinationLabel)}`
  const byText = by && (
    <>
      {' · '}
      <span data-testid="created-by">{by}</span>
    </>
  )
  const categoryText = transaction.transaction_type === 'transfer' ? categoryName || 'Transfer' : categoryName || 'Uncategorized'
  const typeText = TRANSACTION_TYPE_LABELS[transaction.transaction_type]
  // The facts after the account: the category (with the type and a transfer's fee), then the rest, folded.
  const laterFacts = [
    <span key="category">
      {categoryText}
      {categoryText !== typeText && (
        <>
          {' · '}
          <span className="font-medium text-muted">{typeText}</span>
        </>
      )}
      {transferFeeLabel && (
        <>
          {' · '}
          <span className="text-warn">Fee {transferFeeLabel}</span>
        </>
      )}
    </span>,
    scheduleLabel && <span key="schedule" className="text-ink">{scheduleLabel}</span>,
    projectedLabel && !transaction.is_posted && <span key="projected" className="text-ink">Projected {projectedLabel}</span>,
    hasOriginal && (
      <span key="original">Original {formatCurrency(transaction.original_amount ?? 0, transaction.original_currency as CurrencyCode)}</span>
    ),
    postedDate && postedDate !== exactDate && <span key="posted">Posted {postedDate}</span>,
    !isLimited(transaction) && transaction.is_reconciled && <span key="reconciled" className="font-semibold text-ok">Reconciled</span>,
  ]
  const metaItems = markedTransfer ? (
    // A transfer that shows a mark (STU-813, STU-815): the marks and " to " keep their room, and the names share what
    // is left, each cut on its own, so a long source name never pushes the destination's mark and name off a phone's
    // line. The facts after them take only the room the names leave, and are cut first. On a phone the accounts take
    // a full-width line of their own under the date (`MARKED_LINE`): beside it, two marks leave the names no room
    // (STU-815).
    <span className="flex items-center max-sm:contents">
      <span className="shrink-0 sm:mr-3">{exactDate}</span>
      <span className={`flex min-w-0 items-center sm:flex-1 ${MARKED_LINE}`}>
        <span
          className="grid grid-cols-[max-content_minmax(0,max-content)_max-content_max-content_minmax(0,max-content)] items-center"
          data-row-accounts
        >
          {side(sourceId, sourceLabel)}
          <span>{'\u00a0to\u00a0'}</span>
          {side(destinationId, destinationLabel)}
        </span>
        <span className="min-w-0 flex-1 truncate">
          {by && (
            <>
              {'\u00a0· '}
              <span data-testid="created-by">{by}</span>
            </>
          )}
          {foldFacts(laterFacts, 1).map((fact, i) => (
            <span key={i} className="ml-3">
              {fact}
            </span>
          ))}
        </span>
      </span>
    </span>
  ) : markedSingle ? (
    // One account that shows a mark (STU-815): on a phone the mark and name take a full-width line of their own under
    // the date (`MARKED_LINE`), so the name is never squeezed out. From `sm` up it reads as the one line the unmarked
    // rows keep.
    <span className="max-sm:contents">
      <span className="shrink-0">{exactDate}</span>
      <span className={`min-w-0 truncate space-x-3 sm:ml-3 ${MARKED_LINE}`}>
        {foldFacts([
          <span key="account" data-row-accounts>
            <RowAccountMark account={accountOf(singleId)} className="mr-1" networkClassName="mr-1 inline-block align-middle" />
            <span data-row-account-name>{nameOf(singleId, accountLabel)}</span>
            {byText}
          </span>,
          ...laterFacts,
        ], 2)}
      </span>
    </span>
  ) : (
    foldFacts([
      <span key="date">{exactDate}</span>,
      <span key="account">
        {accountText}
        {byText}
      </span>,
      ...laterFacts,
    ])
  )

  return (
    <Row
      data-transaction-id={transaction.id}
      data-pending={pendingKind}
      data-highlighted={highlighted ? 'true' : undefined}
      className={`${actionable ? 'hover:bg-sunken cursor-pointer' : 'cursor-default'} ${pendingKind === 'delete' ? 'opacity-50' : ''} ${highlighted ? 'ring-2 ring-inset ring-ink' : ''} ${cardStateClasses}`}
      wideMeta={markedTransfer || markedSingle}
      onOpen={open}
      openDisabled={!actionable}
      title={description}
      status={<StatusText tone={ROW_STATUS_TONES[status]} data-testid="transaction-status">{STATUS_LABELS[status]}</StatusText>}
      meta={<>{metaItems}</>}
      badges={
        pendingKind !== undefined ? (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-muted" data-testid="row-saving">
            <Spinner size="xs" />
            {pendingKind === 'delete' ? 'Deleting…' : 'Saving…'}
          </span>
        ) : undefined
      }
      tags={transaction.tags}
      amount={<p className={`text-lg font-bold ${amountClass}`}>{amountLabel}</p>}
    />
  )
}

/** A new entry still being saved, or not saved. A refused one is opened again by a press. */
export function PendingEntryRow({ row, onEdit }: { row: PendingListRow; onEdit: (clientId: string) => void }) {
  const editable = row.editClientId !== null
  const edit = () => {
    if (row.editClientId !== null) onEdit(row.editClientId)
  }
  return (
    <Row
      kind="pending-row"
      data-state={row.state}
      className={editable ? 'cursor-pointer hover:bg-sunken' : 'opacity-70'}
      {...(editable
        ? {
            role: 'button',
            tabIndex: 0,
            onClick: edit,
            onKeyDown: (event: React.KeyboardEvent) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                edit()
              }
            },
          }
        : {})}
      title={row.description}
      meta={
        <>
          <span>{formatEntryDate(row.date)}</span>
          <span>{row.account}</span>
        </>
      }
      badges={
        <span className="inline-flex items-center gap-1 text-xs font-medium text-muted">
          {row.state === 'saving' ? (
            <>
              <Spinner size="xs" />
              Saving…
            </>
          ) : editable ? (
            'Not saved, tap to edit'
          ) : (
            'Not saved'
          )}
        </span>
      }
      amount={<p className="text-lg font-bold text-muted">{row.amount}</p>}
    />
  )
}
