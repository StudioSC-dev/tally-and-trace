import {
  accountLeg,
  formatEntryDate,
  postingDay,
  transactionCategoryName,
  transactionDate,
  transactionDescription,
  transactionStatus,
} from '@tally-trace/shared'
import type { OutboxKind, TransactionStatus } from '@tally-trace/shared'
import { useId } from 'react'
import type { CurrencyCode, Transaction } from '../store/api'
import { formatCurrency } from '../utils/currency'
import { amountClass, amountSign } from '../utils/amount'
import { TagChips } from './TagChips'
import { Spinner } from './Loading'

// Copied from the Transactions page; a follow-up extracts the row and removes the copy.
const STATUS_LABELS: Record<TransactionStatus, string> = { posted: 'Posted', pending: 'Pending', planned: 'Planned' }
const STATUS_BADGE_CLASSES: Record<TransactionStatus, string> = {
  posted: 'text-ink',
  pending: 'bg-sunken text-warn',
  planned: 'bg-sunken text-body',
}

const TYPE_LABELS: Record<Transaction['transaction_type'], string> = {
  credit: 'Income',
  debit: 'Expense',
  transfer: 'Transfer',
}

interface RowProps {
  row: Transaction
  accountId: number
  accountCurrency: CurrencyCode
  accountNames: ReadonlyMap<number, string>
  categoryNames: ReadonlyMap<number, string>
  today: string
  /**
   * Opens the row (STU-894): its description becomes a button named after it, whose hit area stretches over the row
   * (`.row-open`), so a click anywhere on it, Enter or Space opens it.
   */
  onOpen?: (row: Transaction) => void
  /** A save of the row's own that is pending (it reads "Saving…" or "Deleting…" and cannot be opened). */
  pending?: OutboxKind
  /** The row cannot be opened for now (its list is being fetched again). */
  openDisabled?: boolean
}

/** One transaction as it touches one account. */
export function AccountTransactionRow({ row, accountId, accountCurrency, accountNames, categoryNames, today, onOpen, pending, openDisabled = false }: RowProps) {
  const leg = accountLeg(row, accountId, accountCurrency)
  const status = transactionStatus(row, today)
  const date = transactionDate(row)
  const description = transactionDescription(row)?.trim() || 'Untitled transaction'
  const isTransfer = row.transaction_type === 'transfer'
  const counterpart =
    leg.counterpartName ?? (leg.counterpartId !== null ? accountNames.get(leg.counterpartId) : undefined) ?? 'Other account'
  const category = transactionCategoryName(row, categoryNames)
  const postingDate = row.view !== 'limited' ? row.posting_date : undefined
  const postedDay = postingDate ? postingDay(postingDate) : null

  // Unknown effect: a transfer in shows what was sent; anything else shows its face (or a
  // Limited row's recorded amount) as "≈", an estimate.
  const isTransferIn = isTransfer && leg.direction === 'in'
  const amountText = !leg.effectKnown
    ? `${isTransferIn ? 'Sent' : '≈'} ${formatCurrency(Math.abs(leg.signed), leg.currency)}`
    : `${amountSign(leg.signed, leg.currency)}${formatCurrency(Math.abs(leg.signed), leg.currency)}`
  // Shown, not hovered, so keyboard, touch and screen-reader users all get it.
  const effectNoteId = useId()
  const effectNote = leg.effectKnown
    ? null
    : isTransferIn
      ? `Amount sent in ${leg.currency}; the amount received isn't shown.`
      : row.view === 'limited'
        ? `Estimated from the amount recorded in ${leg.currency}; the effect on this account isn't known until it is posted.`
        : `Face amount in ${leg.currency}; the effect on this account isn't known until it is posted.`
  const amountClassName = amountClass(leg.effectKnown && leg.direction === 'in' ? 'in' : 'out')
  const locked = pending !== undefined || openDisabled

  return (
    <li
      className={`card p-4 sm:p-5 ${row.is_posted ? '' : 'bg-sunken border border-line'} ${onOpen ? `row-opener relative ${locked ? '' : 'cursor-pointer hover:bg-sunken'}` : ''} ${pending === 'delete' ? 'opacity-50' : ''}`}
      data-testid="account-transaction"
      data-transaction-id={row.id}
      data-pending={pending}
      data-view={row.view}
      data-direction={leg.direction ?? 'none'}
    >
      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-muted">
            <span>{formatEntryDate(date)}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onOpen ? (
              <button
                type="button"
                className={`row-open focus-ring text-left text-base font-semibold text-ink ${locked ? 'cursor-default' : ''}`}
                data-testid="account-transaction-open"
                aria-disabled={locked ? 'true' : undefined}
                onClick={() => {
                  if (!locked) onOpen(row)
                }}
              >
                {description}
              </button>
            ) : (
              <p className="text-base font-semibold text-ink">{description}</p>
            )}
            {pending !== undefined && (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-muted" data-testid="row-saving">
                <Spinner size="xs" />
                {pending === 'delete' ? 'Deleting…' : 'Saving…'}
              </span>
            )}
          </div>
          <div className="flex flex-wrap gap-2 text-xs text-body">
            {isTransfer && leg.direction !== null && (
              <span className="inline-flex items-center gap-1 rounded-full bg-sunken px-2 py-1" data-testid="account-transaction-counterpart">
                {leg.direction === 'out' ? 'To' : 'From'} {counterpart}
              </span>
            )}
            <span className="inline-flex items-center gap-1 rounded-full bg-sunken px-2 py-1">
              {isTransfer ? category || 'Transfer' : category || 'Uncategorized'}
            </span>
            {row.created_by && (
              <span className="inline-flex items-center gap-1 rounded-full bg-sunken px-2 py-1" data-testid="created-by">
                by {row.created_by}
              </span>
            )}
            <TagChips tags={row.tags} />
          </div>
        </div>
        <div className="space-y-2 md:text-right">
          <p
            className={`text-lg font-bold ${amountClassName}`}
            data-testid="account-transaction-amount"
            aria-describedby={effectNote ? effectNoteId : undefined}
          >
            {amountText}
          </p>
          {effectNote && (
            <p id={effectNoteId} className="text-xs text-muted" data-testid="account-transaction-effect-note">
              {effectNote}
            </p>
          )}
          {leg.direction === 'out' && leg.fee !== null && (
            <p className="text-xs text-muted">incl. fee {formatCurrency(leg.fee, leg.currency)}</p>
          )}
          {row.view !== 'limited' && row.original_amount != null && row.original_currency && (
            <p className="text-xs text-muted">
              Original {formatCurrency(row.original_amount, row.original_currency)}
            </p>
          )}
          {postedDay && <p className="text-xs text-muted">Posted {formatEntryDate(postedDay)}</p>}
          <div className="flex flex-wrap gap-2 md:justify-end">
            <span className="inline-flex rounded-full px-2 py-1 text-xs font-semibold text-ink">
              {TYPE_LABELS[row.transaction_type]}
            </span>
            <span className={`inline-flex rounded-full px-2 py-1 text-xs font-semibold ${STATUS_BADGE_CLASSES[status]}`}>
              {STATUS_LABELS[status]}
            </span>
            {row.view !== 'limited' && row.is_reconciled && (
              <span className="inline-flex rounded-full px-2 py-1 text-xs font-semibold text-ok">Reconciled</span>
            )}
          </div>
        </div>
      </div>
    </li>
  )
}

interface ListProps extends Omit<RowProps, 'row' | 'pending'> {
  items: Transaction[]
  /** The rows with a save of their own pending, by id. */
  pendingTargets?: ReadonlyMap<number, OutboxKind>
}

export function AccountTransactionList({ items, pendingTargets, ...rest }: ListProps) {
  return (
    <ul className="grid grid-cols-1 gap-3" data-testid="account-transaction-list">
      {items.map((row) => (
        <AccountTransactionRow key={row.id} row={row} pending={pendingTargets?.get(row.id)} {...rest} />
      ))}
    </ul>
  )
}
