import { formatCadenceLabel, isLimited, isOwnerFull, isSharedFull, rowAmount } from '@tally-trace/shared'
import type { Account, Category, FullBudgetEntry, Transaction } from '../../store/api'
import { formatCurrency } from '../../utils/currency'
import type { CurrencyCode } from '../../utils/currency'
import { amountClass, formatAmount } from '../../utils/amount'
import type { AmountKind } from '../../utils/amount'

/** What a row's labels are read from: the page's accounts, categories and own budget entries, and the user's currency. */
export type TransactionMetaSources = {
  accounts: Account[]
  categories: Category[]
  budgetEntries: FullBudgetEntry[]
  fallbackCurrency: CurrencyCode
}

/**
 * A transaction's labels as a list row shows them (the Transactions page's rows and the action modal's amount,
 * transfer ends and recurring entry): its account names, category, amount and its class, and its schedule.
 */
export function transactionMeta(transaction: Transaction, { accounts, categories, budgetEntries, fallbackCurrency }: TransactionMetaSources) {
  const currencyCode = (transaction.currency as CurrencyCode) || fallbackCurrency
  const amountKind: AmountKind = transaction.transaction_type === 'credit' ? 'in' : 'out'
  const amountLabel = formatAmount(amountKind, transaction.amount, currencyCode)
  const transferFeeLabel =
    transaction.transfer_fee && transaction.transfer_fee > 0
      ? formatCurrency(transaction.transfer_fee, currencyCode)
      : null
  const typeBadgeStyles = amountClass(amountKind)
  const amountClassName = amountClass(amountKind)

  // A Limited row names its accounts through references (a hidden one is a neutral
  // name with no id); every other row looks them up in the caller's account list.
  if (isLimited(transaction)) {
    return {
      accountLabel: transaction.account?.name || 'Account',
      sourceLabel: transaction.account?.name || 'Source',
      destinationLabel: transaction.counterpart?.name || 'Destination',
      categoryName: transaction.category_name,
      amountLabel,
      projectedLabel: null,
      transferFeeLabel,
      typeBadgeStyles,
      amountClass: amountClassName,
      budgetEntry: undefined,
      scheduleLabel: null,
    }
  }

  const primaryAccount = accounts.find((a) => a.id === transaction.account_id)
  // An unposted foreign debit or credit is listed by its face, in the face's own currency;
  // a row whose account is not in the list keeps its stored figure.
  const shown = primaryAccount
    ? rowAmount(transaction, primaryAccount.currency as CurrencyCode)
    : { amount: transaction.amount, currency: transaction.currency as CurrencyCode }
  const fromAccount = transaction.transfer_from_account_id
    ? accounts.find((a) => a.id === transaction.transfer_from_account_id)
    : undefined
  const toAccount = transaction.transfer_to_account_id
    ? accounts.find((a) => a.id === transaction.transfer_to_account_id)
    : undefined
  const projectedLabel =
    !transaction.is_posted && transaction.projected_amount && transaction.projected_currency
      ? formatCurrency(transaction.projected_amount, transaction.projected_currency as CurrencyCode)
      : null
  const categoryName = isSharedFull(transaction)
    ? transaction.category_name
    : transaction.category_id
    ? categories.find((cat) => cat.id === transaction.category_id)?.name ?? null
    : null
  const budgetEntry = isOwnerFull(transaction) && transaction.budget_entry_id
    ? budgetEntries.find((entry) => entry.id === transaction.budget_entry_id)
    : undefined
  const scheduleLabel = budgetEntry
    ? `${budgetEntry.name} (${formatCadenceLabel(budgetEntry.cadence)})`
    : null

  return {
    accountLabel: primaryAccount?.name || 'Account',
    sourceLabel: fromAccount?.name || primaryAccount?.name || 'Source',
    destinationLabel: toAccount?.name || 'Destination',
    categoryName,
    amountLabel: formatAmount(amountKind, shown.amount, shown.currency),
    projectedLabel,
    transferFeeLabel,
    typeBadgeStyles,
    amountClass: amountClassName,
    budgetEntry,
    scheduleLabel,
  }
}
