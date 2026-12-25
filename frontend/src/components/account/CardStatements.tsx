import { useEffect, useId, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { availableCreditText, creditPanelUnposted, payChoices, payDisabledReason, plannedChargesText, postedResultText, unpostedCounts } from '@tally-trace/shared'
import type { CardCredit, CardCreditDetail } from '@tally-trace/shared'
import type { CardDetail } from '../../hooks/useCardDetail'
import type { Kept } from '../../hooks/useKept'
import { useSaving } from '../../hooks/useSaving'
import { usePostDueInstallmentsMutation } from '../../store/api'
import type { Account } from '../../store/api'
import { formatSigned } from '../../utils/amount'
import { apiErrorMessage } from '../../utils/apiError'
import { cardStatementLists, identifyLines } from '../../utils/cardStatements'
import type { KnownLine } from '../../utils/cardStatements'
import { formatCurrency } from '../../utils/currency'
import type { CurrencyCode } from '../../utils/currency'
import { statementLine } from '../../utils/statementLine'
import { Button } from '../Button'
import { CardPayDialog } from '../CardPayDialog'
import { LoadFailed, Outline, RefreshNotice } from '../Kept'
import { StatementDatesDialog } from '../StatementDatesDialog'
import { SectionHead } from './SectionHead'
import { StatementFigureDialog } from './StatementFigureDialog'
import type { StatementFigure } from './StatementFigureDialog'
import { StatementHeads, StatementRow } from './StatementRow'
import type { StatementEdit } from './StatementRow'

/** Pay, and why it can't be used. */
function PayAction({ account, detail, today, onPay }: { account: Account; detail: CardCreditDetail; today: string; onPay: () => void }) {
  const reason = payDisabledReason({
    isActive: account.is_active !== false,
    choices: payChoices(detail.statements, today),
    unposted: unpostedCounts(detail),
  })
  return (
    <div className="flex flex-col gap-1 md:items-end">
      <Button variant="primary" onClick={onPay} disabled={reason !== null} className="self-start md:self-end" data-testid="card-pay-open">
        Pay
      </Button>
      {reason && <p className="text-xs text-muted" data-testid="card-pay-disabled-reason">{reason}</p>}
    </div>
  )
}

/** What the card's available credit is made of, and what is still to come. The figure itself is in the balance panel. */
function CreditLines({ credit }: { credit: CardCredit }) {
  const { withPlanned } = availableCreditText(credit)
  const plannedCharges = plannedChargesText(credit)
  const missedMonths = credit.missed.reduce((sum, item) => sum + item.count, 0)
  const { opening, currency } = credit
  return (
    <div className="space-y-1" data-testid="credit-summary">
      {withPlanned && <p className="text-sm text-info" data-testid="credit-with-planned">{withPlanned}</p>}
      {missedMonths > 0 && <p className="text-sm text-muted" data-testid="credit-missed">{missedMonths} missed {missedMonths === 1 ? 'month' : 'months'}</p>}
      {plannedCharges && <p className="text-sm text-muted" data-testid="credit-planned">{plannedCharges}</p>}
      {!credit.complete && (
        <p className="text-sm text-warn" data-testid="credit-incomplete">Some items could not be counted, so the figure is a ceiling.</p>
      )}
      <p className="text-sm text-muted" data-testid="card-credit-opening">
        {(credit.shared_with?.length ?? 0) > 0 && 'Across both cards: '}Owed {formatSigned(opening.balance_owed, currency)} · pending counted now{' '}
        {formatSigned(opening.pending_total, currency)} · held for installments {formatCurrency(opening.installment_hold, currency)} · missed months{' '}
        {formatCurrency(opening.missed_total, currency)}
      </p>
    </div>
  )
}

/**
 * The installment months on closed cycles that aren't posted yet, shown even when the card has no statement: Post when
 * some of them can be, else where to deal with them. "Posted N" outlives the refresh that takes the block away, until
 * the next press.
 */
function UnpostedInstallments({ detail }: { detail: CardCreditDetail | undefined }) {
  const [postDue] = usePostDueInstallmentsMutation()
  const { saving, save } = useSaving()
  const [posted, setPosted] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const unposted = detail ? creditPanelUnposted(detail) : null
  const postNow = () =>
    save(async () => {
      setPosted(null)
      setError(null)
      try {
        setPosted((await postDue().unwrap()).posted)
      } catch (caught) {
        setError(apiErrorMessage(caught) || 'Could not post the installment months. Please try again.')
      }
    })
  return (
    <>
      {unposted && (
        <div className="space-y-2 rounded border border-line p-3 text-sm" data-testid="card-unposted">
          <p className="text-warn" data-testid="card-unposted-text">{unposted.text}</p>
          {unposted.action === 'post' ? (
            <Button variant="secondary" onClick={() => void postNow()} pending={saving} pendingLabel="Posting…" data-testid="card-unposted-post">
              Post due installments now
            </Button>
          ) : (
            <p data-testid="card-unposted-review">
              <Link to="/allocations" search={{ tab: 'recurring', due: 'installments' }} className="tap-target inline-flex items-center text-body underline underline-offset-2 hover:text-ink focus-ring">
                Review or Mark paid them in Installments
              </Link>
            </p>
          )}
        </div>
      )}
      {posted !== null && <p className="text-sm text-ok" role="status" data-testid="card-unposted-result">{postedResultText(posted)}</p>}
      {error !== null && <p className="text-sm text-danger" role="alert" data-testid="card-unposted-error">{error}</p>}
    </>
  )
}

/** Whether a reply has failed with nothing to show, through its retry as well: `phase` says "pending" then. */
const isMissing = (reply: Kept<unknown>): boolean => reply.data === undefined && (reply.failed || reply.refused)

/**
 * A credit card's statements, one line for each close date (`cardStatementLists`): the cycle open now, the ones after it,
 * then the closed ones. A line opens in place. Its owner and admins also have Pay, what their available credit is made
 * of, and a menu on each line their first reply has.
 */
export function CardStatements({ account, detail }: { account: Account; detail: CardDetail }) {
  const { today, credit, charges, manages } = detail
  const headingId = useId()
  const [paying, setPaying] = useState(false)
  const [dates, setDates] = useState<StatementEdit | null>(null)
  const [figure, setFigure] = useState<StatementFigure | null>(null)
  const [showsOlder, setShowsOlder] = useState(false)
  const currency = account.currency as CurrencyCode

  const replies = manages ? [credit, charges] : [charges]
  const failed = replies.filter(isMissing)
  // With one reply, its lines show and this says what they lack, until a retry works. With none, there are no lines.
  const missing = failed.length > 0 && {
    message: !credit.data && !charges.data ? "Couldn't load the statements" : charges.data ? "Couldn't load the minimums and Pay" : "Couldn't load the charges",
    onRetry: () => {
      retried.current = true
      failed.forEach((reply) => reply.retry())
    },
    retrying: failed.some((reply) => reply.retrying),
  }
  // Both, so that a line doesn't change its words when the second arrives.
  const pending = replies.some((reply) => reply.data === undefined && !isMissing(reply))
  const { current, later, closed } = cardStatementLists(credit.data, charges.data, today)
  const [known, setKnown] = useState<readonly KnownLine[]>([])
  const identified = identifyLines([...(current ? [current] : []), ...later, ...closed.map(({ line }) => line)], known)
  if (identified !== known) setKnown(identified)
  const olderCount = closed.filter(({ older }) => older).length
  const lines = [
    ...(current ? [{ line: current, current: true }] : []),
    ...later.map((line) => ({ line, current: false })),
    ...closed.filter(({ older }) => showsOlder || !older).map(({ line }) => ({ line, current: false })),
  ]
  const about = statementLine(account)

  // Try again goes when it works, with the focus it had: the title takes it.
  const title = useRef<HTMLHeadingElement>(null)
  const retried = useRef(false)
  const hasMissing = failed.length > 0
  useEffect(() => {
    if (hasMissing || !retried.current) return
    retried.current = false
    if (document.activeElement === null || document.activeElement === document.body) title.current?.focus({ preventScroll: true })
  }, [hasMissing])

  return (
    <section className="card" aria-labelledby={headingId} data-testid="account-statements" aria-busy={pending}>
      <SectionHead id={headingId} titleRef={title} title="Statements" about={about && <p className="text-sm text-muted" data-testid="account-statement-line">{about}</p>}>
        {credit.data && <PayAction account={account} detail={credit.data} today={today} onPay={() => setPaying(true)} />}
      </SectionHead>
      <div className="space-y-4 px-4 pb-4 empty:hidden sm:px-6">
        <RefreshNotice of={[credit, charges]} />
        {credit.data?.credit && <CreditLines credit={credit.data.credit} />}
        <UnpostedInstallments detail={credit.data} />
        {!pending && missing && <LoadFailed {...missing} stays testId="statements-missing" />}
        {pending && <Outline label="Loading statements" testId="statements-loading" />}
      </div>
      {!pending && lines.length > 0 && (
        <>
          <StatementHeads withMinimum={credit.data !== undefined} />
          <ul className="divide-y divide-line border-t border-line" data-testid="card-statements">
            {lines.map(({ line, current: isCurrent }) => (
              <StatementRow
                key={identified.find(({ close }) => close === line.close)?.id}
                accountId={account.id}
                line={line}
                isCurrent={isCurrent}
                currency={currency}
                today={today}
                withMinimum={credit.data !== undefined}
                chargesLoaded={charges.data !== undefined}
                onDates={setDates}
                onFigure={setFigure}
              />
            ))}
          </ul>
          {olderCount > 0 && (
            <div className="border-t border-line p-4 sm:px-6">
              <Button variant="quiet" onClick={() => setShowsOlder(!showsOlder)} data-testid="card-statements-older">
                {showsOlder ? 'Show fewer' : `Show ${olderCount} older`}
              </Button>
            </div>
          )}
        </>
      )}
      {!pending && lines.length === 0 && !missing && (
        <p className="px-4 pb-4 text-sm text-body sm:px-6 sm:pb-6" data-testid="card-statements-empty">No statements yet</p>
      )}

      {paying && <CardPayDialog cardId={account.id} onClose={() => setPaying(false)} />}
      {dates && <StatementDatesDialog accountId={account.id} currency={currency} {...dates} onClose={() => setDates(null)} />}
      {figure && <StatementFigureDialog accountId={account.id} currency={currency} today={today} figure={figure} onClose={() => setFigure(null)} />}
    </section>
  )
}
