import type { ReactNode } from 'react'
import { formatCadenceLabel, formatEntryDate, transactionStatus } from '@tally-trace/shared'
import type { TransactionStatus } from '@tally-trace/shared'
import type { Transaction } from '../../store/api'
import { amountClass } from '../../utils/amount'
import { formatCurrency } from '../../utils/currency'
import { Fact } from '../plans/Fact'
import { TagChips } from '../TagChips'
import { categoryText, isReconciled, originalAmount, projectedAmount } from './entryFacts'
import { STATUS_LABELS } from './useTransactionDialogs'
import type { TransactionDialogs } from './useTransactionDialogs'

const STATUS_TEXT_CLASSES: Record<TransactionStatus, string> = { posted: 'text-ok', pending: 'text-warn', planned: 'text-muted' }

/** A day, and how long ago or how soon that is. */
const DayValue = ({ day, relative }: { day: string; relative: string | null }): ReactNode => (
  <span>
    {day}
    {relative && <span className="text-muted"> ({relative})</span>}
  </span>
)

/**
 * All that is known of an entry, a line for each fact it has. What a row says too comes from the row's own rules
 * (entryFacts.ts), so a limited entry says nothing here that its row couldn't.
 */
export function EntryPairs({ transaction, dialogs }: { transaction: Transaction; dialogs: TransactionDialogs }) {
  const { actionModalMeta: days, actionMeta: labels, actionTransferMeta: transfer, actionSchedule: schedule, today } = dialogs
  if (!days || !labels) return null
  const status = transactionStatus(transaction, today)
  const original = originalAmount(transaction)
  const projected = projectedAmount(transaction, labels)
  return (
    <dl className="divide-y divide-line border-y border-line text-sm" data-testid="entry-pairs">
      <Fact label="Date"><DayValue day={days.transactionDate} relative={days.transactionRelative} /></Fact>
      <Fact label="Posting date"><DayValue day={days.postingDate} relative={days.postingRelative} /></Fact>
      <Fact label="Type">{days.typeLabel}</Fact>
      <Fact label="Status"><span className={STATUS_TEXT_CLASSES[status]}>{STATUS_LABELS[status]}</span></Fact>
      {isReconciled(transaction) && <Fact label="Reconciled"><span className="text-ok">Yes</span></Fact>}
      <Fact label="Category">{categoryText(transaction, labels)}</Fact>
      {transaction.tags.length > 0 && <Fact label="Tags"><TagChips tags={transaction.tags} className="justify-end" /></Fact>}
      {transfer && (
        <>
          <Fact label="From">{transfer.sourceLabel || 'Source account'}</Fact>
          <Fact label="To">{transfer.destinationLabel || 'Destination account'}</Fact>
          {transfer.transferFeeLabel && <Fact label="Transfer fee"><span className={`tnum ${amountClass('out')}`}>{transfer.transferFeeLabel}</span></Fact>}
        </>
      )}
      {original && <Fact label="Original"><span className="tnum">{original}</span></Fact>}
      {projected && <Fact label="Projected"><span className="tnum">{projected}</span></Fact>}
      {transaction.created_by && <Fact label="Created by">{transaction.created_by}</Fact>}
      {schedule && (
        <>
          <Fact label="Recurring entry">{schedule.name}</Fact>
          <Fact label="Cadence">{formatCadenceLabel(schedule.cadence)}</Fact>
          <Fact label="Scheduled amount"><span className="tnum">{formatCurrency(schedule.amount, schedule.currency)}</span></Fact>
          <Fact label="Next occurrence">{formatEntryDate(schedule.next_occurrence)}</Fact>
          {schedule.lead_time_days ? <Fact label="Reminder">{schedule.lead_time_days} day{schedule.lead_time_days === 1 ? '' : 's'} before</Fact> : null}
          {schedule.settlement === 'autopay' && <Fact label="Autopay">Enabled</Fact>}
        </>
      )}
    </dl>
  )
}
