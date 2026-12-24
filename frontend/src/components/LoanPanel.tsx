import { LoadingLine } from './Loading'
import { useState } from 'react'
import { movedText, RECORD_DATE_MIN, recordDateError, recordDateMax } from '@tally-trace/shared'
import { accountPickerGroups } from '@tally-trace/shared'
import { AccountSelect } from './AccountSelect'
import {
  Account,
  useGetLoanScheduleQuery,
  useRecordLoanPaymentMutation,
  useRecordLoanPrepaymentMutation,
} from '../store/api'
import { formatCurrency, CurrencyCode } from '../utils/currency'
import { ForceDateDialog } from './ForceDateDialog'
import { SettlementControl } from './SettlementControl'
import type { ForceDateTarget } from './ForceDateDialog'
import { Button } from './Button'
import { StatCell, StatSection } from './AccountStatCells'
import { balanceClass, formatBalance } from '../utils/amount'
import { LoadFailed, RefreshNotice } from './Kept'
import { useKept } from '../hooks/useKept'
import { useFirstRead } from '../hooks/useFirstRead'
import { viewKey } from '../store/visitCache'

/** A calendar date (YYYY-MM-DD) shown without a timezone shift. */
const formatDueDate = (value: string): string => {
  const [year, month, day] = value.slice(0, 10).split('-').map(Number)
  return new Date(year ?? 1970, (month ?? 1) - 1, day ?? 1).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

const todayInput = (): string => {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

const errorMessage = (error: unknown): string => {
  const detail = (error as { data?: { detail?: unknown } } | undefined)?.data?.detail
  return typeof detail === 'string' ? detail : 'Could not save the payment. Try again.'
}

/** Owed, payments left and next due for a loan account, from GET loan-schedule. */
export function LoanSummary({ account }: { account: Account }) {
  const { data: schedule, isLoading, isError } = useGetLoanScheduleQuery(account.id)
  const currency = account.currency as CurrencyCode

  if (isLoading) return <LoadingLine size="xs">Loading loan details...</LoadingLine>
  if (isError || !schedule) return <p className="text-xs text-muted">Loan details unavailable.</p>

  return (
    <dl className="grid grid-cols-3 gap-3 text-xs">
      <div>
        <dt className="text-muted">Owed</dt>
        <dd className="mt-1 text-sm font-semibold text-danger">{formatCurrency(schedule.owed, currency)}</dd>
      </div>
      <div>
        <dt className="text-muted">Payments left</dt>
        <dd className="mt-1 text-sm font-semibold text-ink">{schedule.payments_left ?? 'Open-ended'}</dd>
      </div>
      <div>
        <dt className="text-muted">Next due</dt>
        <dd className="mt-1 text-sm font-semibold text-ink">
          {schedule.next_due_date
            ? schedule.view === 'full' && schedule.next_due_effective_date && schedule.next_due_effective_date !== schedule.next_due_date
              ? formatDueDate(schedule.next_due_effective_date)
              : formatDueDate(schedule.next_due_date)
            : 'Not set'}
        </dd>
      </div>
    </dl>
  )
}

/** The list's loan schedule, kept across refreshes and returns. */
function useLoanSchedule(accountId: number, canView: boolean) {
  const first = useFirstRead(`loan-schedule:${accountId}`)
  const query = useGetLoanScheduleQuery(accountId, { skip: !canView, refetchOnMountOrArgChange: first })
  return useKept(viewKey('loan-schedule', accountId), query)
}

/** What a loan's list card says when its schedule could not be read. It sits outside the card's clickable area. */
export function LoanFailure({ account }: { account: Account }) {
  const view = useLoanSchedule(account.id, account.permissions.can_view_details)
  if (view.phase === 'error' && !view.refused) {
    return <LoadFailed message={`Could not load the loan details for ${account.name}.`} onRetry={view.retry} retrying={view.retrying} className="mt-3" />
  }
  return <RefreshNotice of={[view]} className="mt-3" />
}

/**
 * The Accounts list's loan section: Owed (red), Payments left and Next due from GET loan-schedule, as stat cells.
 * While the schedule first loads, after that load fails, or when the caller cannot view it, the account balance is the
 * section's only figure, with the loading or error line where one applies. Later reads keep the last figures.
 */
export function LoanFigures({ account }: { account: Account }) {
  const canView = account.permissions.can_view_details
  const { data: schedule, phase } = useLoanSchedule(account.id, canView)
  const currency = account.currency as CurrencyCode

  if (!canView || !schedule) {
    return (
      <StatSection className="space-y-2" testId="loan-section">
        <dl>
          <StatCell label="Balance" cell="balance" testId="account-balance" figureClass={balanceClass(account.balance)}>
            {formatBalance(account.balance, currency)}
          </StatCell>
        </dl>
        {canView && phase === 'pending' && <LoadingLine size="xs">Loading loan details...</LoadingLine>}
        {canView && phase === 'error' && <p className="text-xs text-muted">Loan details unavailable.</p>}
      </StatSection>
    )
  }

  return (
    <StatSection testId="loan-section">
      <dl className="grid grid-cols-3 gap-x-3 gap-y-2">
        <StatCell label="Owed" cell="owed" testId="loan-owed" figureClass="text-danger">
          {formatCurrency(schedule.owed, currency)}
        </StatCell>
        <StatCell label="Payments left" cell="payments-left" testId="loan-payments-left">
          {schedule.payments_left ?? 'Open-ended'}
        </StatCell>
        <StatCell label="Next due" cell="next-due" testId="loan-next-due">
          {schedule.next_due_date
            ? schedule.view === 'full' && schedule.next_due_effective_date && schedule.next_due_effective_date !== schedule.next_due_date
              ? formatDueDate(schedule.next_due_effective_date)
              : formatDueDate(schedule.next_due_date)
            : 'Not set'}
        </StatCell>
      </dl>
    </StatSection>
  )
}

/**
 * Autopay or manual for a loan. The flag is an owner's or admin's: an editor's schedule
 * carries it as null (and the API answers 404), so the control is not rendered for them.
 */
export function LoanSettlement({ account }: { account: Account }) {
  const { data: schedule } = useGetLoanScheduleQuery(account.id)
  if (schedule?.view !== 'full' || schedule.settlement == null) return null
  return <SettlementControl subject={{ kind: 'loan', id: account.id, name: account.name }} settlement={schedule.settlement} />
}

/** How many open due dates the loan page lists. */
const DUE_DATES_SHOWN = 3

/**
 * The loan's next open due dates, each with Change date for an owner, admin or editor (the
 * ones who get the full schedule; a viewer's rows already carry the forced date and no
 * action). A loan has no row in the Transactions "Due and overdue" card, so this is where its
 * due dates are moved. The scheduled day stays the due date's identity: a moved one reads
 * "(moved from ...)", and Clear in the dialog puts it back.
 */
export function LoanDueDates({ account }: { account: Account }) {
  const { data: schedule } = useGetLoanScheduleQuery(account.id)
  const [target, setTarget] = useState<ForceDateTarget | null>(null)
  const currency = account.currency as CurrencyCode
  if (!schedule) return null

  const rows =
    schedule.view === 'full'
      ? schedule.upcoming.slice(0, DUE_DATES_SHOWN).map((row) => ({
          day: row.due_date,
          effective: row.effective_date ?? row.due_date,
          amount: row.payment,
        }))
      : schedule.rows
          .filter((row) => row.status === 'open')
          .slice(0, DUE_DATES_SHOWN)
          .map((row) => ({ day: row.due_date, effective: row.due_date, amount: row.amount }))
  if (rows.length === 0) return null
  const canChange = schedule.view === 'full'

  return (
    <div data-testid="loan-due-dates">
      <h3 className="text-sm font-semibold text-ink">Next due dates</h3>
      <ul className="mt-2 divide-y divide-line rounded border border-line">
        {rows.map((row) => (
          <li key={row.day} className="flex items-center justify-between gap-3 px-3 py-2 text-sm" data-testid="loan-due-date" data-day={row.day}>
            <div>
              <p className="text-ink" data-testid="loan-due-date-text">{movedText(row.day, row.effective)}</p>
              {row.amount != null && <p className="text-xs text-muted">{formatCurrency(row.amount, currency)}</p>}
            </div>
            {canChange && (
              <Button
                variant="secondary"
                onClick={() => setTarget({ kind: 'loan', id: account.id, name: account.name, occurrenceDate: row.day, effectiveDate: row.effective })}
                data-testid="loan-change-date"
              >
                Change date
              </Button>
            )}
          </li>
        ))}
      </ul>
      {target && (
        <ForceDateDialog
          key={target.occurrenceDate}
          target={target}
          onClose={() => setTarget(null)}
        />
      )}
    </div>
  )
}

type Mode = 'payment' | 'prepayment' | null

/**
 * Record payment (principal / interest are optional overrides of the proposed
 * split) and Extra principal (a fixed loan follows the bank's schedule, so it
 * has none) for a loan account.
 */
export function LoanActions({
  account,
  fundingAccounts,
  onRecorded,
}: {
  account: Account
  fundingAccounts: Account[]
  onRecorded?: () => void
}) {
  const { data: scheduleResponse } = useGetLoanScheduleQuery(account.id)
  // Only an editor or above gets the full schedule, and only an owner or admin gets its
  // terms: an editor's has no amortisation or split, so the API decides extra principal.
  const schedule = scheduleResponse?.view === 'full' ? scheduleResponse : undefined
  // A loan is paid only from an account in its own currency (the API refuses others).
  const eligibleFunding = fundingAccounts.filter((a) => a.currency === account.currency)
  const defaultFunding = eligibleFunding.some((a) => a.id === account.payment_account_id)
    ? account.payment_account_id ?? undefined
    : undefined
  const [recordPayment, { isLoading: isPaying }] = useRecordLoanPaymentMutation()
  const [recordPrepayment, { isLoading: isPrepaying }] = useRecordLoanPrepaymentMutation()
  const [mode, setMode] = useState<Mode>(null)
  const [error, setError] = useState<string | null>(null)
  // The From account's own message: a native bubble can't attach to the dropdown's button, so an empty field stops the save here.
  const [fromError, setFromError] = useState<string | null>(null)
  const [form, setForm] = useState({
    amount: '',
    principal: '',
    interest: '',
    from_account_id: defaultFunding as number | undefined,
    date: todayInput(),
    is_posted: true,
  })
  const isFixed = schedule?.amortization === 'fixed'
  const currency = account.currency as CurrencyCode

  const open = (next: Exclude<Mode, null>) => {
    setError(null)
    setFromError(null)
    setForm({
      amount: '',
      principal: '',
      interest: '',
      from_account_id: defaultFunding,
      date: todayInput(),
      is_posted: true,
    })
    setMode(next)
  }

  const optionalNumber = (value: string) => (value.trim() === '' ? undefined : Number(value))
  // The payer as the dropdown offers it: one a refresh made ineligible counts as none, as the native select's empty option did.
  const fromAccountId = eligibleFunding.some((a) => a.id === form.from_account_id) ? form.from_account_id : undefined

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError(null)
    if (fromAccountId === undefined) {
      setFromError('Choose an account')
      event.currentTarget.querySelector<HTMLElement>('[data-field="from_account_id"]')?.focus()
      return
    }
    setFromError(null)
    const dateError = recordDateError(form.date)
    if (dateError) {
      setError(dateError)
      return
    }
    const common = {
      from_account_id: fromAccountId,
      transaction_date: form.date ? `${form.date}T00:00:00` : undefined,
      is_posted: form.is_posted,
    }
    try {
      if (mode === 'prepayment') {
        await recordPrepayment({
          id: account.id,
          data: { ...common, amount: Number(form.amount) },
        }).unwrap()
      } else {
        await recordPayment({
          id: account.id,
          data: {
            ...common,
            amount: optionalNumber(form.amount),
            principal: optionalNumber(form.principal),
            interest: optionalNumber(form.interest),
          },
        }).unwrap()
      }
      setMode(null)
      onRecorded?.()
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  // A native required select above the date was flagged first; the dropdown has no native constraint, so its check runs
  // on the Save press, before the browser's. Only a field above it that fails its own check still goes first. It hears the
  // click itself (`onClickCapture`): with Enter, React Aria calls `onClick` after the browser's check.
  const checkFromFirst = (event: React.MouseEvent) => {
    if (fromAccountId !== undefined) return
    const formEl = event.currentTarget.closest('form')
    const from = formEl?.querySelector<HTMLElement>('[data-field="from_account_id"]')
    if (!formEl || !from) return
    const earlierInvalid = Array.from(formEl.elements).some(
      (el) =>
        (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) &&
        el.willValidate &&
        !el.validity.valid &&
        (el.compareDocumentPosition(from) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    )
    if (earlierInvalid) return
    event.preventDefault()
    setError(null)
    setFromError('Choose an account')
    from.focus()
  }

  const proposed = schedule?.proposed_split

  return (
    <div className="space-y-3 rounded border border-line p-4">
      <div className="flex flex-wrap gap-3">
        <Button variant="primary" onClick={() => open('payment')}>
          Record payment
        </Button>
        <Button
          variant="secondary"
          onClick={() => open('prepayment')}
          disabled={!schedule || isFixed}
          title={isFixed ? 'A fixed loan follows the bank’s schedule: no extra principal' : undefined}
        >
          Extra principal
        </Button>
      </div>
      {isFixed && (
        <p className="text-xs text-muted">Extra principal is not available on a fixed loan.</p>
      )}

      {mode && (
        <form onSubmit={handleSubmit} className="space-y-4">
          <h3 className="text-sm font-semibold text-ink">
            {mode === 'payment' ? 'Record payment' : 'Extra principal'}
          </h3>
          <div>
            <label className="label">{mode === 'payment' ? 'Total amount (optional)' : 'Amount'}</label>
            <input
              type="number"
              step="0.01"
              min="0"
              value={form.amount}
              onChange={(e) => setForm({ ...form, amount: e.target.value })}
              className="input-field focus-ring"
              placeholder={
                mode === 'payment' && account.loan_payment_amount != null
                  ? String(account.loan_payment_amount)
                  : '0.00'
              }
              required={mode === 'prepayment'}
            />
          </div>
          {mode === 'payment' && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label">Principal (optional)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={form.principal}
                    onChange={(e) => setForm({ ...form, principal: e.target.value })}
                    className="input-field focus-ring"
                    placeholder={proposed ? String(proposed.principal) : '0.00'}
                  />
                </div>
                <div>
                  <label className="label">Interest (optional)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={form.interest}
                    onChange={(e) => setForm({ ...form, interest: e.target.value })}
                    className="input-field focus-ring"
                    placeholder={proposed ? String(proposed.interest) : '0.00'}
                  />
                </div>
              </div>
              <p className="text-xs text-muted">
                Leave principal and interest empty to use the proposed split
                {proposed
                  ? ` (${formatCurrency(proposed.principal, currency)} principal, ${formatCurrency(proposed.interest, currency)} interest)`
                  : ''}
                . Use the bank's figures if you have them.
              </p>
            </>
          )}
          <div>
            <label className="label" id="loan-from-label">From account</label>
            <AccountSelect
              groups={accountPickerGroups(eligibleFunding)}
              value={fromAccountId}
              onChange={(id) => {
                setForm({ ...form, from_account_id: id === undefined ? undefined : Number(id) })
                setFromError(null)
              }}
              label="From account"
              labelledBy="loan-from-label"
              dataField="from_account_id"
              describedBy={fromError ? 'loan-from-error' : undefined}
              invalid={fromError !== null}
              leading={{ label: 'Select account' }}
            />
            {fromError && (
              <p id="loan-from-error" className="mt-1 text-xs text-danger" role="alert" data-testid="field-error-from_account_id">
                {fromError}
              </p>
            )}
          </div>
          <div>
            <label className="label">Date</label>
            <input
              type="date"
              value={form.date}
              onChange={(e) => {
                setForm({ ...form, date: e.target.value })
                setError(null)
              }}
              min={RECORD_DATE_MIN}
              max={recordDateMax()}
              className="input-field focus-ring"
              data-testid="loan-payment-date"
              required
            />
          </div>
          <label className="inline-flex items-center gap-2 text-sm text-body cursor-pointer">
            <input
              type="checkbox"
              className="border-line text-ink"
              checked={form.is_posted}
              onChange={(e) => setForm({ ...form, is_posted: e.target.checked })}
            />
            <span>Posted (moves the balances now; otherwise it is not posted yet)</span>
          </label>
          {error && <p className="text-sm text-danger" role="alert">{error}</p>}
          <div className="flex gap-3">
            <Button variant="primary" type="submit" disabled={isPaying || isPrepaying} className="flex-1" onClickCapture={checkFromFirst}>
              {isPaying || isPrepaying ? 'Saving...' : 'Save'}
            </Button>
            <Button variant="quiet" onClick={() => setMode(null)} className="flex-1">
              Cancel
            </Button>
          </div>
        </form>
      )}
    </div>
  )
}
