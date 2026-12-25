import { useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { fullCardChargeKeys, heldPaymentLink, heldPaymentNotice, isLimitedEvent, isOtherUpcoming, loggedDays, localToday, payableActions, payableTarget, settlementDetail, statusFromDate, upcomingItemAmount } from '@tally-trace/shared'
import type { CardCharges, DashboardSnapshot, LimitedEvent, Payable, Settlement } from '@tally-trace/shared'
import { formatCurrency } from '../../utils/currency'
import type { CurrencyCode } from '../../utils/currency'
import { estimateText, estimateTitle } from '../../utils/fx'
import type { EstimateLabels } from '../../utils/fx'
import { Icon } from '../Icon'
import { Skeleton, SkeletonRows } from '../Loading'
import { PayableDetailDialog } from '../payables/PayableDetailDialog'
import { StatusText } from '../StatusText'
import type { StatusTone } from '../StatusText'
import { formatDateWithOrdinal, parseCalendarDay } from './calendarDay'
import { SnapshotFailed } from './SnapshotFailed'
import type { SnapshotRead } from './SnapshotFailed'

const MAX_PAYABLES_SHOWN = 6
const MAX_OTHER_UPCOMING_SHOWN = 4

/** Whole calendar days from `today` (the Manila day) to a calendar day, never below 0. */
const daysUntil = (day: Date, today: string): number => loggedDays(today, localToday(day)) ?? 0

type PayableRow = {
  key: string
  name: string
  day: Date
  amount: number
  /** The currency of `amount`. */
  currency: CurrencyCode
  /** The estimate labels: the row was converted from another currency. */
  labels: EstimateLabels
  detail: string
  /** The scheduled day, when the row sits on a forced date; null otherwise. */
  movedFrom: Date | null
  overdue: boolean
  /** What kind of payable this is. */
  kind: 'scheduled' | 'statement' | 'loan' | 'shared' | 'planned' | 'pending'
  /** How the row settles; null when it names no settlement. */
  settlement: Settlement | null
  /** The payable itself, for the detail dialog; null for a Limited row, which never opens. */
  payable: Payable | null
}

const payableRow = (fallback: CurrencyCode, today: string) => (payable: Payable | LimitedEvent, index: number): PayableRow => {
  if (isLimitedEvent(payable)) {
    // Face amount, never `cash_delta` (0 for a charge billed on a later statement).
    return {
      key: `${payable.public_id}-${index}`,
      name: payable.display_name,
      day: parseCalendarDay(payable.original_date ?? payable.date),
      amount: payable.face_amount,
      currency: payable.currency,
      labels: {},
      detail: payable.account ? `Shared account · ${payable.account.name}` : 'Shared item',
      movedFrom: null,
      overdue: payable.overdue,
      kind: 'shared',
      settlement: null,
      payable: null,
    }
  }
  const pays = payable.account_name ? ` · from ${payable.account_name}` : ''
  const overflow = payable.overflow_account_name ? ` (overflow: ${payable.overflow_account_name})` : ''
  // An unposted transaction is Pending once its day has come and Planned before it.
  const transactionKind = statusFromDate(payable.due_date, false, today) === 'planned' ? 'planned' : 'pending'
  const label = payable.source === 'statement' ? 'Card statement' : payable.source === 'loan' ? 'Loan payment' : payable.source === 'budget_entry' ? 'Scheduled' : transactionKind === 'planned' ? 'Planned' : 'Pending'
  // A budget entry names its scheduled day as `occurrence_date`, a loan as `loan_due_date`.
  const effective = (payable.original_date ?? payable.due_date).slice(0, 10)
  const scheduled = (payable.source === 'loan' ? payable.loan_due_date : payable.source === 'budget_entry' ? payable.occurrence_date : undefined)?.slice(0, 10)
  return {
    key: `${payable.source}-${payable.source_id ?? 'x'}-${payable.due_date}-${index}`,
    name: payable.name,
    day: parseCalendarDay(payable.original_date ?? payable.due_date),
    amount: payable.amount,
    currency: payable.currency ?? fallback,
    labels: payable,
    // A cash entry and a loan name how they settle; every other row (a statement, a card subscription) names none.
    detail: `${label}${settlementDetail(payable.settlement)}${pays}${overflow}`,
    movedFrom: scheduled !== undefined && scheduled !== effective ? parseCalendarDay(scheduled) : null,
    // Every row says whether its real day is before today on the Manila calendar.
    overdue: payable.overdue === true,
    kind: payable.source === 'statement' ? 'statement' : payable.source === 'loan' ? 'loan' : payable.source === 'transaction' ? transactionKind : 'scheduled',
    settlement: payable.settlement ?? null,
    payable,
  }
}

interface Props {
  snapshot: DashboardSnapshot | undefined
  cardCharges: CardCharges[]
  pending: boolean
  failed: boolean
  view: SnapshotRead
  defaultCurrency: CurrencyCode
  manilaDay: string
}

/** The bills, statements and loan payments of the next 30 days, and what else is coming up. */
export function UpcomingPayables({ snapshot, cardCharges, pending, failed, view, defaultCurrency, manilaDay }: Props) {
  // The payable open in the read-only detail dialog.
  const [detailRow, setDetailRow] = useState<PayableRow | null>(null)
  // Every payable, not just the first MAX_PAYABLES_SHOWN.
  const [showAllPayables, setShowAllPayables] = useState(false)
  // The Manila day decides Pending or Planned and the days remaining, as the server does; it moves at midnight and on refocus.
  const payableRows = useMemo(() => (snapshot?.payables ?? []).map(payableRow(defaultCurrency, manilaDay)), [snapshot, defaultCurrency, manilaDay])

  // A payment autopay could not post: it stays here until it posts.
  const heldNotices = useMemo(
    () => (snapshot?.autopay_due ?? []).flatMap((row) => {
      const text = heldPaymentNotice(row)
      // A loan held by a planned payment links to it, on the Manila day's side of the Scheduled view.
      return text === null ? [] : [{ key: `${row.source}-${row.source_id}`, text, link: heldPaymentLink(row, manilaDay) }]
    }),
    [snapshot, manilaDay],
  )
  const otherUpcoming = useMemo(
    () => (snapshot?.upcoming_this_month ?? []).filter(isOtherUpcoming(fullCardChargeKeys(cardCharges))),
    [snapshot, cardCharges]
  )

  type PayableStatus = 'danger' | 'autopay' | 'manual' | 'scheduled' | 'statement' | 'loan' | 'shared' | 'planned' | 'pending'
  const STATUS_LABELS: Record<PayableStatus, string> = {
    danger: 'Overdue',
    autopay: 'Autopay',
    manual: 'Pay manually',
    scheduled: 'Scheduled',
    statement: 'Statement',
    loan: 'Loan payment',
    shared: 'Shared item',
    planned: 'Planned',
    pending: 'Pending',
  }

  const payableStatusOf = (row: PayableRow): PayableStatus =>
    row.overdue ? 'danger' : row.settlement ?? row.kind
  const dueLabelOf = (row: PayableRow) => {
    const remaining = daysUntil(row.day, manilaDay)
    return row.overdue ? 'Overdue' : remaining === 0 ? 'Due today' : `${remaining} day${remaining === 1 ? '' : 's'} remaining`
  }
  /** Overdue and Due today are states, a dot and a word; a count of days left is a plain caption. */
  const dueToneOf = (row: PayableRow): StatusTone | null =>
    row.overdue ? 'danger' : daysUntil(row.day, manilaDay) === 0 ? 'warn' : null

  const renderPlannedExpenseIcon = (status: PayableStatus) => {
    const label = STATUS_LABELS[status]
    if (status === 'danger') {
      return (
        <span role="img" aria-label={label} title={label} data-testid="payable-status" className="inline-flex h-8 w-8 items-center justify-center rounded border border-danger text-danger">
          <Icon name="overdue" />
        </span>
      )
    }
    if (status === 'autopay') {
      return (
        <span role="img" aria-label={label} title={label} data-testid="payable-status" className="inline-flex h-8 w-8 items-center justify-center rounded bg-ok text-paper">
          <Icon name="check" />
        </span>
      )
    }
    if (status === 'manual') {
      return (
        <span role="img" aria-label={label} title={label} data-testid="payable-status" className="inline-flex h-8 w-8 items-center justify-center rounded text-warn">
          <Icon name="warning" />
        </span>
      )
    }
    // Statements, loan payments, planned transactions, shared items and rows that name no settlement: a neutral mark, not the manual warning.
    return (
      <span role="img" aria-label={label} title={label} data-testid="payable-status" className="inline-flex h-8 w-8 items-center justify-center rounded border border-line text-muted">
        <Icon name="info" />
      </span>
    )
  }

  return (
    <>
    <div className="card" data-onboarding="upcoming-expenses">
      <div className="p-4 sm:p-6 border-b border-line">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold text-ink">Upcoming payables</h2>
            <p className="text-sm text-muted">Cash going out in the next 30 days: bills, card statements and loan payments.</p>
          </div>
          {pending ? (
            <Skeleton className="h-6 w-8" />
          ) : failed ? null : (
            <span className="badge badge-info" data-testid="payables-count">{payableRows.length}</span>
          )}
        </div>
      </div>
      {heldNotices.length > 0 && (
        <ul className="border-b border-line bg-sunken px-4 py-3 text-sm text-warn space-y-1" role="status" data-testid="autopay-notices">
          {heldNotices.map((notice) => (
            <li key={notice.key} data-testid="autopay-notice">
              {notice.text}
              {notice.link !== null && (
                <>
                  {' '}
                  <Link
                    to="/transactions"
                    search={{ edit: notice.link.edit, view: notice.link.view }}
                    className="underline underline-offset-2 focus-ring"
                    data-testid="autopay-notice-link"
                  >
                    {notice.link.label}
                  </Link>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {pending ? (
        <div className="p-4 sm:p-6" data-testid="payables-pending" aria-busy="true">
          <span role="status" className="sr-only">Loading upcoming payables</span>
          <SkeletonRows rows={3} />
        </div>
      ) : failed ? (
        <SnapshotFailed view={view} testId="payables-failed" className="p-4 sm:p-6" />
      ) : payableRows.length === 0 ? (
        <div className="p-4 sm:p-6 text-sm text-muted">No upcoming payables in the next 30 days.</div>
      ) : (
        <div className="divide-y divide-line" data-testid="payables">
          {(showAllPayables ? payableRows : payableRows.slice(0, MAX_PAYABLES_SHOWN)).map((row) => {
            const status = payableStatusOf(row)
            const dueTone = dueToneOf(row)
            const opens = row.payable !== null && payableActions(payableTarget(row.payable)).open
            return (
              <div key={row.key} className="p-5 flex flex-col gap-3 md:flex-row md:items-center md:justify-between" data-testid="payable-row">
                {opens ? (
                  <button
                    type="button"
                    onClick={() => setDetailRow(row)}
                    className="group flex items-start gap-3 text-left focus-ring"
                    data-testid="payable-open"
                  >
                    {renderPlannedExpenseIcon(status)}
                    <span className="block">
                      <span className="block font-medium text-ink group-hover:underline">{row.name}</span>
                      <span className="block text-sm text-muted">
                        {formatDateWithOrdinal(row.day)}{row.movedFrom && <span data-testid="payable-moved"> (moved from {formatDateWithOrdinal(row.movedFrom)})</span>} · <span data-testid="payable-amount" title={estimateTitle(row.labels)}>{estimateText(row.amount, row.currency, row.labels)}</span>
                      </span>
                      <span className="block text-xs text-muted" data-testid="payable-detail">{row.detail}</span>
                    </span>
                  </button>
                ) : (
                  <div className="flex items-start gap-3">
                    {renderPlannedExpenseIcon(status)}
                    <div>
                      <p className="font-medium text-ink">{row.name}</p>
                      <p className="text-sm text-muted">
                        {formatDateWithOrdinal(row.day)}{row.movedFrom && <span data-testid="payable-moved"> (moved from {formatDateWithOrdinal(row.movedFrom)})</span>} · <span data-testid="payable-amount" title={estimateTitle(row.labels)}>{estimateText(row.amount, row.currency, row.labels)}</span>
                      </p>
                      <p className="text-xs text-muted" data-testid="payable-detail">{row.detail}</p>
                    </div>
                  </div>
                )}
                <div className="text-right space-y-1 shrink-0">
                  <p className="text-xs text-muted">
                    {dueTone ? <StatusText tone={dueTone} data-testid="payable-due-state">{dueLabelOf(row)}</StatusText> : dueLabelOf(row)}
                  </p>
                </div>
              </div>
            )
          })}
          {payableRows.length > MAX_PAYABLES_SHOWN && (
            <div className="p-4">
              <button
                type="button"
                onClick={() => setShowAllPayables((shown) => !shown)}
                aria-expanded={showAllPayables}
                className="tap-target text-xs text-muted hover:text-ink underline-offset-2 hover:underline focus-ring"
                data-testid="payables-more"
              >
                {showAllPayables ? 'Show fewer' : `+${payableRows.length - MAX_PAYABLES_SHOWN} more in the next 30 days`}
              </button>
            </div>
          )}
        </div>
      )}
      {otherUpcoming.length > 0 && (
        <div className="border-t border-line p-4 sm:p-6 space-y-3" data-testid="other-upcoming">
          <h3 className="text-xs font-medium text-muted">Also coming up</h3>
          {otherUpcoming.slice(0, MAX_OTHER_UPCOMING_SHOWN).map((item, index) => {
            // The face amount, never a limited event's `cash_delta` (0 for a Household bill).
            const { amount, direction } = upcomingItemAmount(item)
            // Each item reads in its own currency. A full one may be an estimate, or have no rate (no figure).
            const itemCurrency = item.currency ?? defaultCurrency
            const itemLabels: EstimateLabels = isLimitedEvent(item) ? {} : item
            const amountText = isLimitedEvent(item)
              ? formatCurrency(amount, itemCurrency)
              : estimateText(item.unconverted ? null : amount, itemCurrency, itemLabels)
            const name = isLimitedEvent(item) ? item.display_name : item.name
            const day = parseCalendarDay(isLimitedEvent(item) ? item.date : item.due_date)
            const household = isLimitedEvent(item) ? item.kind === 'household' : item.household_occurrence === true
            // A scheduled entry that names no settlement (a card subscription, a transfer, income) reads Scheduled.
            const scheduled = !isLimitedEvent(item) && item.source === 'budget_entry' && !household && item.settlement == null
            const note = household ? 'Household bill, not paid from your cash' : [direction === 'in' ? 'Money in' : '', scheduled ? 'Scheduled' : ''].filter(Boolean).join(' · ')
            return (
              <div key={`${name}-${index}`} className="flex items-start justify-between gap-3" data-testid="other-upcoming-row">
                <div>
                  <p className="text-sm font-medium text-ink">{name}</p>
                  <p className="text-xs text-muted" data-testid="other-upcoming-detail">{formatDateWithOrdinal(day)}{note ? ` · ${note}` : ''}</p>
                </div>
                <p className="text-sm font-semibold text-ink shrink-0" data-testid="other-upcoming-amount" title={estimateTitle(itemLabels)}>{amountText}</p>
              </div>
            )
          })}
          {otherUpcoming.length > MAX_OTHER_UPCOMING_SHOWN && (
            <p className="text-xs text-muted">+{otherUpcoming.length - MAX_OTHER_UPCOMING_SHOWN} more</p>
          )}
        </div>
      )}
    </div>

      {detailRow?.payable && (
        <PayableDetailDialog
          payable={detailRow.payable}
          display={{
            name: detailRow.name,
            dateLabel: `${formatDateWithOrdinal(detailRow.day)}${detailRow.movedFrom ? ` (moved from ${formatDateWithOrdinal(detailRow.movedFrom)})` : ''}`,
            amountText: estimateText(detailRow.amount, detailRow.currency, detailRow.labels),
            amountTitle: estimateTitle(detailRow.labels),
            detail: detailRow.detail,
            statusLabel: STATUS_LABELS[payableStatusOf(detailRow)],
            dueLabel: dueLabelOf(detailRow),
          }}
          onClose={() => setDetailRow(null)}
        />
      )}
    </>
  )
}
