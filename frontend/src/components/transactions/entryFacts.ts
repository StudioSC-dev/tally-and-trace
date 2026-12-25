// What one entry says in a list: every fact once, by the same rules in the table and in a phone's days.
import { isLimited, postingDay, transactionDate, transactionDescription, transactionStatus, wallDay } from '@tally-trace/shared'
import type { TransactionStatus } from '@tally-trace/shared'
import type { Account, Category, Transaction } from '../../store/api'
import { formatCurrency } from '../../utils/currency'
import type { CurrencyCode } from '../../utils/currency'
import { dayText } from '../../utils/dayTotals'
import { createdByLabel, isSharedAccount } from '../../utils/createdBy'
import type { transactionMeta } from './transactionMeta'

/** What the rows are read with. */
export interface RowSources {
  accounts: Account[]
  categories: Category[]
  accountOf: (id: number | null | undefined) => Account | undefined
  getMeta: (transaction: Transaction) => ReturnType<typeof transactionMeta>
  viewerName: string | null
  /** The viewer's local day, which decides Pending or Planned and the days' names. */
  today: string
}

/** An account as a row names it; `account` is there when it can be read, for its logo. */
export interface RowAccount {
  account: Account | undefined
  name: string
}

export interface EntryFacts {
  /** `YYYY-MM-DD`. */
  day: string
  /** "Mar 28", with the year when it isn't this one. */
  date: string
  /** "Posted Mar 30", when that is another day. */
  posted: string | null
  description: string
  status: TransactionStatus
  /** "Rent (Monthly)". */
  schedule: string | null
  reconciled: boolean
  /** The account, or where a transfer comes from. */
  account: RowAccount
  /** Where a transfer goes. */
  to: RowAccount | null
  by: string | null
  category: string
  /** The category's colour, for its tile. */
  color: string | null
  fee: string | null
  amount: { text: string; className: string }
  original: string | null
  projected: string | null
}

/** A limited reply has none of the entry's schedule, posting day, original or projected amount, and says nothing of them. */
export function entryFacts(transaction: Transaction, { accounts, categories, accountOf, getMeta, viewerName, today }: RowSources): EntryFacts {
  const meta = getMeta(transaction)
  const limited = isLimited(transaction)
  const transfer = transaction.transaction_type === 'transfer'
  const day = wallDay(transactionDate(transaction))

  // A row whose account `accounts` lacks shows the looked-up name in place of its fallback; a limited one keeps its reply's.
  const named = (id: number | null | undefined, label: string): RowAccount => {
    const account = accountOf(id)
    return { account, name: limited ? label : account?.name ?? label }
  }
  const sharedAccount =
    limited ||
    [transaction.account_id, transaction.transfer_from_account_id, transaction.transfer_to_account_id].some(
      (id) => id != null && isSharedAccount(accounts.find((account) => account.id === id)),
    )

  let posted: string | null = null
  if (!limited && transaction.posting_date) {
    const postedDay = postingDay(transaction.posting_date) ?? ''
    if (postedDay !== day) posted = `Posted ${dayText(postedDay, today)}`
  }

  return {
    day,
    date: dayText(day, today),
    posted,
    description: transactionDescription(transaction)?.trim() || 'Untitled transaction',
    status: transactionStatus(transaction, today),
    schedule: meta.scheduleLabel,
    reconciled: !limited && transaction.is_reconciled,
    account: transfer
      ? named(limited ? transaction.account?.id : transaction.transfer_from_account_id ?? transaction.account_id, meta.sourceLabel)
      : named(limited ? transaction.account?.id : transaction.account_id, meta.accountLabel),
    to: transfer ? named(limited ? transaction.counterpart?.id : transaction.transfer_to_account_id, meta.destinationLabel) : null,
    by: createdByLabel(transaction.created_by, viewerName, sharedAccount),
    category: meta.categoryName || (transfer ? 'Transfer' : 'Uncategorized'),
    color: transaction.view === 'full' ? categories.find((category) => category.id === transaction.category_id)?.color ?? null : null,
    fee: meta.transferFeeLabel ? `Fee ${meta.transferFeeLabel}` : null,
    amount: { text: meta.amountLabel, className: meta.amountClass },
    original:
      !limited && transaction.original_amount != null && transaction.original_currency
        ? `Original ${formatCurrency(transaction.original_amount, transaction.original_currency as CurrencyCode)}`
        : null,
    projected: meta.projectedLabel && !transaction.is_posted ? `Projected ${meta.projectedLabel}` : null,
  }
}
