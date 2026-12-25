import { LoadingLine } from './Loading'
import { useGetLoanScheduleQuery } from '../store/api'
import type { Account } from '../store/api'
import { formatCurrency } from '../utils/currency'
import type { CurrencyCode } from '../utils/currency'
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
