import { useKept } from '../../hooks/useKept'
import { useGetLoanScheduleQuery } from '../../store/api'
import type { Account } from '../../store/api'
import { accountViews } from '../../store/visitCache'
import { BalancePanel } from './BalancePanel'
import { LoanPayments } from './LoanPayments'

/**
 * A loan's balance with what is due next, and its payments. Someone who sees the loan through a Household gets its
 * balance alone, and its schedule isn't asked for.
 */
export function LoanSections({ account, accounts }: { account: Account; accounts: readonly Account[] }) {
  const maySee = account.permissions.can_view_details
  const query = useGetLoanScheduleQuery(account.id, { skip: !maySee, refetchOnMountOrArgChange: true })
  const view = useKept(`${accountViews(account.id)}schedule`, query)
  if (!maySee) return <BalancePanel account={account} facts={{ kind: 'none' }} />
  const schedule = view.data
  return (
    <>
      <BalancePanel
        account={account}
        facts={
          schedule
            ? { kind: 'loan', schedule }
            : view.phase === 'error'
              ? { kind: 'failed', message: 'Loan details unavailable', onRetry: view.retry, retrying: view.retrying }
              : { kind: 'pending', label: 'Loading loan details', bar: false }
        }
      />
      <LoanPayments account={account} accounts={accounts} view={view} />
    </>
  )
}
