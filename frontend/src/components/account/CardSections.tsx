import { hasCreditLimit } from '@tally-trace/shared'
import { useCardDetail } from '../../hooks/useCardDetail'
import type { CardDetail } from '../../hooks/useCardDetail'
import type { Account } from '../../store/api'
import { BalancePanel } from './BalancePanel'
import type { AccountFacts } from './BalancePanel'
import { CardStatements } from './CardStatements'

function creditFacts(account: Account, { credit, manages }: CardDetail): AccountFacts {
  // The server gives an editor or a viewer no limit.
  if (!manages) return { kind: 'none' }
  if (credit.data) {
    if (credit.data.credit) return { kind: 'credit', credit: credit.data.credit }
    return { kind: 'said', text: hasCreditLimit(account) ? 'Credit details unavailable' : 'No limit set' }
  }
  if (credit.phase === 'error') return { kind: 'failed', message: 'Credit details unavailable', onRetry: credit.retry, retrying: credit.retrying }
  return { kind: 'pending', label: 'Loading card credit', bar: true }
}

/** A credit card's balance with its credit, and its statements. */
export function CardSections({ account }: { account: Account }) {
  const detail = useCardDetail(account)
  return (
    <>
      <BalancePanel account={account} facts={creditFacts(account, detail)} />
      {account.permissions.can_view_details && <CardStatements account={account} detail={detail} />}
    </>
  )
}
