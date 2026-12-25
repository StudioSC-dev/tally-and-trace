// The account's balance on the ground of the bars, with the few facts that belong beside it (STU-995).
import { useRef } from 'react'
import type { ReactNode } from 'react'
import { joinNames, usedPercent } from '@tally-trace/shared'
import type { CardCredit, LoanScheduleResponse } from '@tally-trace/shared'
import { useFittedText } from '../../hooks/useFittedText'
import type { Account } from '../../store/api'
import { balanceWords } from '../../utils/accountBalance'
import { formatSigned } from '../../utils/amount'
import { dayText } from '../../utils/calendarDay'
import { formatCurrency } from '../../utils/currency'
import { Button } from '../Button'
import { Skeleton } from '../Loading'

function Fact({ label, testId, children }: { label: string; testId: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="tnum text-lg font-semibold text-ink wrap-anywhere" data-testid={testId}>{children}</dd>
    </div>
  )
}

/** A card's Available, Limit and how much of it is used. */
function CreditFacts({ account, credit }: { account: Account; credit: CardCredit }) {
  const used = usedPercent({ limit: credit.limit, available: credit.available_now, complete: credit.complete })
  const held = credit.opening.installment_hold
  const available = formatSigned(credit.available_now, credit.currency)
  const names = (credit.shared_with ?? []).map((card) => card.name)
  return (
    <div className="space-y-3" data-testid="credit-facts">
      <dl className="grid grid-cols-2 gap-x-4">
        <Fact label="Available" testId="credit-available">{credit.complete ? available : `at most ${available}`}</Fact>
        <Fact label="Limit" testId="credit-limit">{formatCurrency(credit.limit, credit.currency)}</Fact>
      </dl>
      {used && (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-spine-mark/20" aria-hidden="true" data-testid="credit-used-bar" data-fill={used.fill}>
          <div className="h-full bg-on-spine" style={{ width: `${used.fill}%` }} data-testid="credit-used-fill" />
        </div>
      )}
      {(used || held > 0) && (
        <p className="tnum flex flex-wrap gap-x-4 text-sm text-muted">
          {used && <span data-testid="credit-used">{used.text} used</span>}
          {held > 0 && <span data-testid="credit-held">{formatCurrency(held, credit.currency)} held for installments</span>}
        </p>
      )}
      {names.length > 0 && (
        <p className="text-sm text-muted" data-testid="account-detail-shared-limit">
          {account.shares_limit_with_account_id != null ? 'Shares limit with' : 'Limit shared with'} {joinNames(names)}
        </p>
      )}
    </div>
  )
}

/** The day a loan is due next: the moved one when it was moved. */
const nextDue = (schedule: LoanScheduleResponse): string | null =>
  (schedule.view === 'full' ? schedule.next_due_effective_date : null) ?? schedule.next_due_date

function LoanFacts({ schedule }: { schedule: LoanScheduleResponse }) {
  const due = nextDue(schedule)
  return (
    <dl className="grid grid-cols-2 gap-x-4" data-testid="loan-facts">
      <Fact label="Next due" testId="loan-next-due">{due && schedule.next_due_date ? dayText(due) : 'Not set'}</Fact>
      <Fact label="Payments left" testId="loan-payments-left">{schedule.payments_left ?? 'Open-ended'}</Fact>
    </dl>
  )
}

/** The place of the facts while they load: as tall as two facts, and as the bar and its line for a card. */
function FactsWaiting({ label, bar }: { label: string; bar: boolean }) {
  return (
    <div className="space-y-3" aria-busy="true" data-testid="account-facts-pending">
      <div className="grid grid-cols-2 gap-x-4">
        {[0, 1].map((key) => (
          <div key={key}>
            <div className="h-5"><Skeleton className="h-4 w-16 bg-spine-mark/20!" /></div>
            <Skeleton className="h-6.5 w-24 bg-spine-mark/20!" />
          </div>
        ))}
      </div>
      {bar && (
        <>
          <Skeleton className="h-1.5 w-full bg-spine-mark/20!" />
          <Skeleton className="h-5 w-40 bg-spine-mark/20!" />
        </>
      )}
      {/* Last, so that the rows' own spacing starts at the top. */}
      <span role="status" className="sr-only">{label}</span>
    </div>
  )
}

function FactsFailed({ message, onRetry, retrying }: { message: string; onRetry: () => void; retrying: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-3" data-testid="account-facts-failed">
      <p className="text-sm" role="alert">{message}</p>
      <Button variant="secondary" onClick={onRetry} disabled={retrying}>Try again</Button>
    </div>
  )
}

/** What the panel says beside the balance. */
export type AccountFacts =
  | { kind: 'none' }
  | { kind: 'credit'; credit: CardCredit }
  | { kind: 'loan'; schedule: LoanScheduleResponse }
  /** A sentence with nothing to try again. */
  | { kind: 'said'; text: string }
  | { kind: 'pending'; label: string; bar: boolean }
  | { kind: 'failed'; message: string; onRetry: () => void; retrying: boolean }

function Facts({ account, facts }: { account: Account; facts: Exclude<AccountFacts, { kind: 'none' }> }) {
  switch (facts.kind) {
    case 'credit':
      return <CreditFacts account={account} credit={facts.credit} />
    case 'loan':
      return <LoanFacts schedule={facts.schedule} />
    case 'said':
      return <p className="text-sm text-muted" data-testid="account-facts-said">{facts.text}</p>
    case 'pending':
      return <FactsWaiting label={facts.label} bar={facts.bar} />
    case 'failed':
      return <FactsFailed message={facts.message} onRetry={facts.onRetry} retrying={facts.retrying} />
  }
}

/** The dark ground, with the shades that controls drawn for a light panel take on it. */
export const SPINE_PANEL =
  'spine rounded p-5 text-ink shadow-panel md:p-7 [&_.button]:border-on-spine-muted [&_.button:hover:not(:disabled)]:border-on-spine [&_.button:hover:not(:disabled)]:bg-transparent [&_[role=alert]]:text-on-spine-danger'

/** The balance, the largest text on the page, and what belongs beside it: under it on a phone. */
export function BalancePanel({ account, facts }: { account: Account; facts: AccountFacts }) {
  const ref = useRef<HTMLElement>(null)
  useFittedText(ref)
  const { label, text, negative } = balanceWords(account)
  return (
    <section ref={ref} className={SPINE_PANEL} aria-labelledby="account-balance-label" data-testid="balance-panel">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 md:items-start md:gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:gap-10">
        <div className="min-w-0">
          <h2 id="account-balance-label" className="label leading-5" data-testid="account-balance-label">{label}</h2>
          <p
            className={`tnum mt-2 md:mt-0 text-[2.125rem] leading-tight font-semibold tracking-tight whitespace-nowrap md:text-[2.75rem] ${negative ? 'text-on-spine-danger' : 'text-ink'}`}
            data-part="balance"
            data-testid="account-detail-balance"
            data-fit="lead"
          >
            {text}
          </p>
          {account.is_spending_wallet && (
            <p className="mt-1 text-sm text-muted" data-testid="account-forecast-note">Its balance isn&apos;t counted in Forecast or in the month-end figures.</p>
          )}
        </div>
        {facts.kind !== 'none' && (
          <div className="min-w-0 border-t border-spine-mark/15 pt-4 md:border-t-0 md:border-l md:pt-0 md:pl-6 lg:pl-10">
            <Facts account={account} facts={facts} />
          </div>
        )}
      </div>
      {account.my_role === 'tag_viewer' && (
        <p className="mt-5 border-t border-spine-mark/15 pt-4 text-sm text-muted" data-testid="tag-viewer-note">
          {account.owner_name ?? 'Its owner'} shares this account through their Household. You can see its balance and
          the Household-tagged records on it, read-only.
        </p>
      )}
    </section>
  )
}
