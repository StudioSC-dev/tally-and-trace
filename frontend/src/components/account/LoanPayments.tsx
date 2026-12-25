import { useId, useState } from 'react'
import { movedText } from '@tally-trace/shared'
import type { LoanScheduleResponse, Settlement } from '@tally-trace/shared'
import type { Kept } from '../../hooks/useKept'
import { settlementHint, useSettlement } from '../../hooks/useSettlement'
import type { Account } from '../../store/api'
import { isAccountActive } from '../../utils/accountActive'
import { formatCurrency } from '../../utils/currency'
import type { CurrencyCode } from '../../utils/currency'
import { Button } from '../Button'
import { ForceDateDialog } from '../ForceDateDialog'
import type { ForceDateTarget } from '../ForceDateDialog'
import { LoadFailed, Outline, RefreshNotice } from '../Kept'
import { Switch } from '../Switch'
import { LoanPaymentDialog } from './LoanPaymentDialog'
import type { LoanPaymentKind } from './LoanPaymentDialog'
import { SectionHead } from './SectionHead'

/** How many open due dates show. */
const DUE_DATES_SHOWN = 3
const FIXED = 'Extra principal is not available on a fixed loan.'

/** Autopay, for an owner or admin: an editor isn't given the setting, and the server refuses their change. */
function AutopayRow({ account, settlement }: { account: Account; settlement: Settlement }) {
  const { enabled, busy, error, block, change } = useSettlement({ kind: 'loan', id: account.id, name: account.name }, settlement)
  const hintId = useId()
  return (
    <li className="py-3" data-testid="settlement-control" data-settlement={enabled ? 'autopay' : 'manual'}>
      <div className="flex min-h-11 items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-ink">Autopay</p>
          <p id={hintId} className="text-sm text-muted" role="status" data-testid="settlement-state">{busy ? 'Saving…' : settlementHint(enabled)}</p>
        </div>
        <Switch on={enabled} onToggle={() => void change()} pending={busy} disabled={block !== null} aria-label="Autopay" aria-describedby={hintId} data-testid="settlement-toggle" />
      </div>
      {block && <p className="text-sm text-warn" data-testid="settlement-block">{block}</p>}
      {error && <p className="text-sm text-danger" role="alert" data-testid="settlement-error">{error}</p>}
    </li>
  )
}

/** The next due dates. The scheduled day names one, whatever it was moved to. */
const dueDates = (schedule: LoanScheduleResponse) =>
  (schedule.view === 'full'
    ? schedule.upcoming.map((row) => ({ day: row.due_date, effective: row.effective_date ?? row.due_date, amount: row.payment }))
    : schedule.rows.filter((row) => row.status === 'open').map((row) => ({ day: row.due_date, effective: row.due_date, amount: row.amount }))
  ).slice(0, DUE_DATES_SHOWN)

/**
 * A loan's payments: autopay, the next due dates, and recording one. A loan has no row among what is due on Activity,
 * so its dates are moved here. Change date is for whoever gets the full schedule (an owner, admin or editor).
 */
export function LoanPayments({ account, accounts, view }: { account: Account; accounts: readonly Account[]; view: Kept<LoanScheduleResponse> }) {
  const headingId = useId()
  const [recording, setRecording] = useState<LoanPaymentKind | null>(null)
  const [moving, setMoving] = useState<ForceDateTarget | null>(null)
  const schedule = view.data
  const full = schedule?.view === 'full' ? schedule : undefined
  const due = schedule ? dueDates(schedule) : []
  const canRecord = account.permissions.can_add_transactions
  // Only an owner or admin is told the terms: for an editor the server decides.
  const isFixed = full?.amortization === 'fixed'
  const currency = account.currency as CurrencyCode

  return (
    <section className="card" aria-labelledby={headingId} data-testid="account-loan-details" aria-busy={view.phase === 'pending'}>
      <SectionHead id={headingId} title="Payments">
        {canRecord && <Button variant="primary" onClick={() => setRecording('payment')} data-testid="loan-record-payment">Record payment</Button>}
      </SectionHead>
      <div className="space-y-4 px-4 pb-4 empty:hidden sm:px-6">
        <RefreshNotice of={[view]} />
        {view.phase === 'pending' && <Outline label="Loading payments" />}
        {view.phase === 'error' && <LoadFailed message="Couldn't load the payments" onRetry={view.retry} retrying={view.retrying} testId="loan-payments-failed" />}
      </div>
      {schedule && (
        <ul className="divide-y divide-line border-t border-line px-4 sm:px-6">
          {full?.settlement != null && <AutopayRow account={account} settlement={full.settlement} />}
          <li className="py-3" data-testid="loan-due-dates">
            <h3 className="text-sm font-medium text-ink">Next due dates</h3>
            {due.length === 0 ? (
              <p className="text-sm text-muted">Nothing due yet.</p>
            ) : (
              <ul>
                {due.map((row) => (
                  <li key={row.day} className="flex min-h-14 items-center justify-between gap-3 text-sm" data-testid="loan-due-date" data-day={row.day}>
                    <div className="min-w-0">
                      <p className="text-ink" data-testid="loan-due-date-text">{movedText(row.day, row.effective)}</p>
                      {row.amount != null && <p className="tnum text-muted">{formatCurrency(row.amount, currency)}</p>}
                    </div>
                    {full && (
                      <Button
                        variant="secondary"
                        onClick={() => setMoving({ kind: 'loan', id: account.id, name: account.name, occurrenceDate: row.day, effectiveDate: row.effective })}
                        aria-label={`Change date, ${movedText(row.day, row.effective)}`}
                        data-testid="loan-change-date"
                      >
                        Change date
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </li>
          {canRecord && (
            <li className="flex min-h-14 items-center justify-between gap-3 py-3 text-sm" data-testid="loan-extra-principal">
              <div className="min-w-0">
                <p className="font-medium text-ink">Pay extra off the principal</p>
                {isFixed && <p className="text-muted" data-testid="loan-extra-reason">{FIXED}</p>}
              </div>
              <Button variant="secondary" onClick={() => setRecording('prepayment')} disabled={!full || isFixed}>Extra principal</Button>
            </li>
          )}
        </ul>
      )}
      {recording && (
        <LoanPaymentDialog
          account={account}
          kind={recording}
          proposed={full?.proposed_split ?? null}
          fundingAccounts={accounts.filter(
            (a) =>
              a.account_type !== 'credit' &&
              a.account_type !== 'loan' &&
              !a.is_spending_wallet &&
              isAccountActive(a) &&
              a.permissions.can_add_transactions &&
              // The API pays a loan only from an account in its own currency.
              a.currency === account.currency,
          )}
          onClose={() => setRecording(null)}
        />
      )}
      {moving && <ForceDateDialog key={moving.occurrenceDate} target={moving} onClose={() => setMoving(null)} />}
    </section>
  )
}
