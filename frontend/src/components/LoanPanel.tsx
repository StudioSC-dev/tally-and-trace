import type { ComponentProps } from 'react'
import { LoadingLine } from './Loading'
import { useGetLoanScheduleQuery } from '../store/api'
import type { Account } from '../store/api'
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

/**
 * What the loans' rows could not read, above the groups as the cards' credit is, so that no row changes height for it.
 * Each failure names its loan. Last figures that could not be refreshed share the page's one notice, with `of`. It calls
 * itself with the loans that are left, because each one's read is a hook.
 */
export function LoanNotices({ loans, of }: { loans: readonly Account[]; of: ComponentProps<typeof RefreshNotice>['of'] }) {
  const [loan, ...rest] = loans
  return loan ? <LoanNotice key={loan.id} loan={loan} rest={rest} of={of} /> : <RefreshNotice of={of} />
}

function LoanNotice({ loan, rest, of }: { loan: Account; rest: readonly Account[]; of: ComponentProps<typeof RefreshNotice>['of'] }) {
  const view = useLoanSchedule(loan.id, loan.permissions.can_view_details)
  return (
    <>
      {view.phase === 'error' && !view.refused && (
        <LoadFailed message={`Could not load the loan details for ${loan.name}.`} onRetry={view.retry} retrying={view.retrying} />
      )}
      <LoanNotices loans={rest} of={[...of, view]} />
    </>
  )
}

/**
 * A loan's payments left and next due day on its row, and the day alone on a phone. For someone who may see them: the
 * row leaves this out otherwise. The words while they load, or when they failed, are as tall as the figures.
 */
export function LoanLine({ account }: { account: Account }) {
  const { data: schedule, phase } = useLoanSchedule(account.id, account.permissions.can_view_details)
  if (!schedule) {
    return (
      <div className="flex min-h-5 items-center text-sm text-muted md:min-h-12" data-testid="loan-section">
        {phase === 'pending' ? <LoadingLine size="xs">Loading loan details...</LoadingLine> : <p>Loan details unavailable.</p>}
      </div>
    )
  }
  const moved = schedule.view === 'full' ? schedule.next_due_effective_date : null
  return (
    <dl className="text-sm text-muted md:flex md:min-h-12 md:flex-col md:justify-center" data-testid="loan-section">
      <div className="flex justify-between gap-3 max-md:hidden" data-cell="payments-left">
        <dt>Payments left</dt>
        <dd className="tnum" data-testid="loan-payments-left">{schedule.payments_left ?? 'Open-ended'}</dd>
      </div>
      <div className="flex gap-x-1.5 md:justify-between" data-cell="next-due">
        <dt>Next due</dt>
        <dd data-testid="loan-next-due">{schedule.next_due_date ? formatDueDate(moved ?? schedule.next_due_date) : 'Not set'}</dd>
      </div>
    </dl>
  )
}
