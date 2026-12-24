import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import {
  creditPanelUnposted,
  formatEntryDate,
  payChoices,
  payDisabledReason,
  datesSourceText,
  postedResultText,
  statementPeriodText,
  unpostedCounts,
} from '@tally-trace/shared'
import type { Account, MinimumDueAssumption, StatementDue, StatementPeriodFields } from '@tally-trace/shared'
import {
  useClearStatementDueMutation,
  useClearStatementMinimumMutation,
  useGetCardCreditQuery,
  usePostDueInstallmentsMutation,
  useSetStatementDueMutation,
  useSetStatementMinimumMutation,
} from '../store/api'
import { useKept } from '../hooks/useKept'
import { RefreshNotice } from './Kept'
import { useManilaDay } from '../hooks/useManilaDay'
import { apiErrorMessage, apiErrorStatus } from '../utils/apiError'
import { formatCurrency } from '../utils/currency'
import { formatSigned } from '../utils/amount'
import type { CurrencyCode } from '../utils/currency'
import { CardPayDialog } from './CardPayDialog'
import { CreditSummary } from './CreditSummary'
import { StatementDatesDialog } from './StatementDatesDialog'
import { Skeleton } from './Loading'
import { Button } from './Button'

const STATUS_STYLES: Record<StatementDue['status'], string> = { paid: 'text-ok', overdue: 'text-danger', open: 'text-warn' }

/** Said once under every estimate: the fees no rule can see. */
const FEE_HINT =
  "This estimate leaves out finance, late and overlimit fees, so it may be below your statement's minimum; adjust the floor or enter the statement's figure."

/** What else an estimate could not account for (the fee hint is shown on its own). */
const ASSUMPTION_TEXT: Record<Exclude<MinimumDueAssumption, 'fees_not_itemised'>, string> = {
  annual_fee_not_set: "The card's annual fee isn't set, so its twelfth is left out.",
  floor_not_set_for_currency: "The rule has no floor for this card's currency.",
  installments_linked_only: 'Only installments recorded from a recurring entry count as installments.',
  new_transactions_excluded: 'New purchases are left out of the base, as the rule says.',
  unconverted_lines_left_out: 'Foreign charges with no exchange rate are left out.',
}

/**
 * A credit card's credit and statements on its account page, for its owner or admin:
 * available credit and what it holds, each closed statement with its minimum amount due
 * (entered from the statement, or estimated from the card's rule), the open cycle, and
 * Pay. Closed means closed before Manila's today; the panel refetches when that day
 * turns. Anyone else gets a 404 from the API and the panel renders nothing.
 *
 * Each closed statement and the open cycle take the due date printed on the statement,
 * which replaces the rolled due everywhere; it shows "(from your statement)", with the
 * computed due in its title, and Clear brings the computed one back.
 *
 * Installment months on closed cycles that are not posted yet (STU-343 Plan B) get their
 * own block, even when the card has no recorded statement: Post now when some of them can
 * be posted, else a pointer to the Installments tab. Its "Posted N" outlives the refetch that
 * removes the block, until the card changes or the next post starts.
 */
export function CardCreditPanel({ account }: { account: Account }) {
  // What the card owes is worked out for a day, so each Manila day is its own read and view (STU-970).
  const today = useManilaDay()
  const query = useGetCardCreditQuery({ accountId: account.id, manilaDay: today }, { refetchOnMountOrArgChange: true })
  const { error, refetch } = query
  const view = useKept(`account:${account.id}:credit:${today}`, query, { dropPrefix: `account:${account.id}:`, repeats: false })
  const detail = view.data
  const [paying, setPaying] = useState(false)
  const [editingDates, setEditingDates] = useState<DatesTarget | null>(null)
  const [postDue, { isLoading: posting }] = usePostDueInstallmentsMutation()
  // Post now's last outcome, for the card it was made on: cleared when the card changes or a new post starts.
  const [postOutcome, setPostOutcome] = useState<{ cardId: number; posted: number | null; error: string | null } | null>(null)
  if (postOutcome !== null && postOutcome.cardId !== account.id) setPostOutcome(null)

  if (apiErrorStatus(error) === 404) return null
  if (error && !detail) {
    return (
      <section className="card p-4 sm:p-5 space-y-3" role="alert" data-testid="card-credit-panel-error">
        <p className="text-sm text-danger">{apiErrorMessage(error) || "Could not load this card's credit."}</p>
        <Button variant="secondary" onClick={() => void refetch()}>
          Retry
        </Button>
      </section>
    )
  }
  // Held outside both branches, so an open dialog and its draft survive a new day's outline.
  const dialogs = (
    <>
      {paying && <CardPayDialog cardId={account.id} onClose={() => setPaying(false)} />}
      {editingDates && (
        <StatementDatesDialog
          accountId={account.id}
          currency={account.currency as CurrencyCode}
          closeDate={editingDates.closeDate}
          periodStart={editingDates.periodStart}
          usualStart={editingDates.usualStart}
          usualClose={editingDates.usualClose}
          onClose={() => setEditingDates(null)}
        />
      )}
    </>
  )

  if (!detail) {
    // Shaped like the landed panel, in its order, so Transactions below it does not jump: the
    // statement block and the open-cycle line reserve the height one closed statement and the
    // current cycle take.
    return (
      <>
      <section className="card p-4 sm:p-5 space-y-4" data-testid="card-credit-panel-loading" aria-busy="true">
        <span role="status" className="sr-only">Loading card credit</span>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <Skeleton className="h-7 w-52" />
          <Skeleton className="h-10 w-14" />
        </div>
        <div className="space-y-1">
          <div className="space-y-1">
            <Skeleton className="h-5 w-44" />
            <Skeleton className="h-4 w-56" />
          </div>
          <Skeleton className="h-4 w-full" />
        </div>
        <div className="rounded border border-line p-3 space-y-1 min-h-32">
          <Skeleton className="h-5 w-3/5" />
          <Skeleton className="h-4 w-2/5" />
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="h-4 w-3/5" />
        </div>
        <Skeleton className="h-10 w-3/5" />
        <span role="status" className="sr-only">Loading credit</span>
      </section>
      {dialogs}
      </>
    )
  }

  const currency = detail.currency as CurrencyCode
  const choices = payChoices(detail.statements, today)
  const closed = detail.statements.filter((s) => s.close_date < today).reverse()
  const disabledReason = payDisabledReason({ isActive: account.is_active !== false, choices, unposted: unpostedCounts(detail) })
  const unposted = creditPanelUnposted(detail)
  const outcome = postOutcome
  // The same people who can enter a due date here: the owner or an admin of the card.
  const canEditDates = account.permissions.can_edit_settings

  const postNow = async () => {
    const cardId = account.id
    setPostOutcome(null)
    try {
      const result = await postDue().unwrap()
      setPostOutcome({ cardId, posted: result.posted, error: null })
    } catch (caught) {
      setPostOutcome({ cardId, posted: null, error: apiErrorMessage(caught) || 'Could not post the installment months. Please try again.' })
    }
  }

  return (
    <>
    <section className="card p-4 sm:p-5 space-y-4" data-testid="card-credit-panel">
      <RefreshNotice of={[view]} />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 className="text-lg font-semibold text-ink">Credit and statements</h2>
        <div className="flex flex-col items-end gap-1">
          <Button
            variant="primary"
            onClick={() => setPaying(true)}
            disabled={disabledReason !== null}
            data-testid="card-pay-open"
          >
            Pay
          </Button>
          {disabledReason && (
            <p className="text-xs text-muted" data-testid="card-pay-disabled-reason">{disabledReason}</p>
          )}
        </div>
      </div>

      {detail.credit && (
        <div className="space-y-1">
          <CreditSummary credit={detail.credit} />
          <p className="text-xs text-muted" data-testid="card-credit-opening">
            {(detail.credit.shared_with?.length ?? 0) > 0 && 'Across both cards: '}Owed {formatSigned(detail.credit.opening.balance_owed, currency)} · pending counted now{' '}
            {formatSigned(detail.credit.opening.pending_total, currency)} · held for installments{' '}
            {formatCurrency(detail.credit.opening.installment_hold, currency)} · missed months{' '}
            {formatCurrency(detail.credit.opening.missed_total, currency)}
          </p>
        </div>
      )}

      {unposted && (
        <div className="rounded border border-line p-3 space-y-2 text-sm" data-testid="card-unposted">
          <p className="text-warn" data-testid="card-unposted-text">{unposted.text}</p>
          {unposted.action === 'post' ? (
            <Button
              variant="secondary"
              onClick={() => void postNow()}
              disabled={posting}
              data-testid="card-unposted-post"
            >
              {posting ? 'Posting…' : 'Post due installments now'}
            </Button>
          ) : (
            <p className="text-xs text-muted" data-testid="card-unposted-review">
              <Link to="/transactions" className="underline underline-offset-2 text-body hover:text-ink focus-ring">
                Review or Mark paid them in Installments
              </Link>
            </p>
          )}
        </div>
      )}
      {outcome !== null && outcome.posted !== null && (
        <p className="text-sm text-ok" role="status" data-testid="card-unposted-result">{postedResultText(outcome.posted)}</p>
      )}
      {outcome !== null && outcome.error !== null && (
        <p className="text-sm text-danger" role="alert" data-testid="card-unposted-error">{outcome.error}</p>
      )}

      {closed.length === 0 ? (
        <p className="text-sm text-muted" data-testid="card-statements-empty">No closed statement yet.</p>
      ) : (
        <ul className="space-y-2" data-testid="card-statements">
          {closed.map((statement) => (
            <StatementRow
              key={statement.close_date}
              cardId={account.id}
              statement={statement}
              currency={currency}
              onEditDates={canEditDates ? setEditingDates : undefined}
            />
          ))}
        </ul>
      )}

      {detail.open_cycle && (
        <div className="text-sm text-body space-y-1" data-testid="card-open-cycle" data-close={detail.open_cycle.close_date}>
          <p>
            Current cycle{' '}
            <span data-testid="card-statement-period">
              {statementPeriodText({ period_start: detail.open_cycle.period_start, close_date: detail.open_cycle.close_date })} ·{' '}
              <DueText dueDate={detail.open_cycle.due_date} overridden={detail.open_cycle.due_overridden} computedDue={detail.open_cycle.computed_due_date} />
            </span>
          </p>
          <DatesSource
            period={detail.open_cycle}
            closeDate={detail.open_cycle.close_date}
            onEditDates={canEditDates ? setEditingDates : undefined}
          />
          <DueDateControls cardId={account.id} closeDate={detail.open_cycle.close_date} dueDate={detail.open_cycle.due_date} overridden={detail.open_cycle.due_overridden} />
        </div>
      )}
    </section>
    {dialogs}
    </>
  )
}

/** The statement (or open cycle) the Edit dates dialog is open for. */
interface DatesTarget {
  closeDate: string
  periodStart: string
  usualStart: string
  usualClose: string
}

/** Where a statement's dates came from, and Edit dates for those who can change them. */
function DatesSource({
  period,
  closeDate,
  onEditDates,
}: {
  period: StatementPeriodFields
  closeDate: string
  onEditDates?: (target: DatesTarget) => void
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
      <span className="text-muted" data-testid="card-statement-dates-source">
        {datesSourceText({ ...period, close_date: closeDate })}
      </span>
      {onEditDates && (
        <button
          type="button"
          onClick={() =>
            onEditDates({ closeDate, periodStart: period.period_start, usualStart: period.usual_start, usualClose: period.usual_close })
          }
          className="tap-target text-xs underline underline-offset-2 text-body hover:text-ink focus-ring"
          data-testid="card-statement-dates-edit"
        >
          Edit dates
        </button>
      )}
    </div>
  )
}

function StatementRow({
  cardId,
  statement,
  currency,
  onEditDates,
}: {
  cardId: number
  statement: StatementDue
  currency: CurrencyCode
  onEditDates?: (target: DatesTarget) => void
}) {
  const minimum = statement.minimum_due
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [setMinimum, { isLoading: saving }] = useSetStatementMinimumMutation()
  const [clearMinimum, { isLoading: clearing }] = useClearStatementMinimumMutation()
  const busy = saving || clearing
  const assumptions = minimum.assumptions.filter(
    (a): a is Exclude<MinimumDueAssumption, 'fees_not_itemised'> => a !== 'fees_not_itemised',
  )

  const save = async () => {
    const amount = Number(value)
    if (value.trim() === '' || !Number.isFinite(amount) || amount < 0) {
      setError(`Enter the minimum in ${currency}`)
      return
    }
    setError(null)
    try {
      await setMinimum({ accountId: cardId, closeDate: statement.close_date, data: { amount: Math.round(amount * 100) / 100 } }).unwrap()
      setEditing(false)
      setValue('')
    } catch (caught) {
      setError(apiErrorMessage(caught) || 'Could not save the minimum. Please try again.')
    }
  }

  const clear = async () => {
    setError(null)
    try {
      await clearMinimum({ accountId: cardId, closeDate: statement.close_date }).unwrap()
    } catch (caught) {
      setError(apiErrorMessage(caught) || 'Could not clear the minimum. Please try again.')
    }
  }

  return (
    <li className="rounded border border-line p-3 space-y-1 text-sm" data-testid="card-statement" data-close={statement.close_date}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-ink" data-testid="card-statement-period">
          {statementPeriodText({ period_start: statement.period_start, close_date: statement.close_date })} ·{' '}
          <DueText dueDate={statement.due_date} overridden={statement.due_overridden} computedDue={statement.computed_due_date} />
        </span>
        <span className="flex items-center gap-2">
          <span
            className="font-semibold text-ink"
            data-testid="card-statement-owed"
            title={statement.incomplete ? 'may be low: some foreign charges have no exchange rate' : undefined}
          >
            {formatSigned(statement.owed, currency)}
          </span>
          <span className={`text-xs font-semibold capitalize ${STATUS_STYLES[statement.status]}`} data-testid="card-statement-status">
            {statement.status}
          </span>
        </span>
      </div>

      <DatesSource period={statement} closeDate={statement.close_date} onEditDates={onEditDates} />

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        {minimum.amount !== null && minimum.source !== 'unavailable' ? (
          <span className="text-body" data-testid="card-statement-minimum">
            Minimum {formatCurrency(minimum.amount, currency)}{' '}
            <span className="text-muted" data-testid="card-statement-minimum-source">
              ({minimum.source === 'statement' ? 'from your statement' : 'estimate'})
            </span>
            {minimum.remaining !== null && minimum.remaining !== minimum.amount && (
              <> · {formatCurrency(minimum.remaining, currency)} left to pay</>
            )}
          </span>
        ) : (
          <span className="text-muted" data-testid="card-statement-minimum">
            {minimum.reason === 'no_rule' ? 'No minimum due rule set for this card' : 'Minimum not available'}
          </span>
        )}
        {!editing && (
          <span className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setEditing(true)
                setError(null)
              }}
              disabled={busy}
              className="tap-target text-xs underline underline-offset-2 text-body hover:text-ink focus-ring disabled:opacity-50"
              data-testid="card-minimum-edit"
            >
              Enter this statement&apos;s minimum
            </button>
            {minimum.source === 'statement' && (
              <button
                type="button"
                onClick={() => void clear()}
                disabled={busy}
                className="tap-target text-xs underline underline-offset-2 text-body hover:text-ink focus-ring disabled:opacity-50"
                data-testid="card-minimum-clear"
              >
                {clearing ? 'Clearing…' : 'Clear'}
              </button>
            )}
          </span>
        )}
      </div>

      {editing && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor={`minimum-${cardId}-${statement.close_date}`}>
            Minimum amount due ({currency})
          </label>
          <input
            id={`minimum-${cardId}-${statement.close_date}`}
            type="number"
            step="0.01"
            min="0"
            value={value}
            onChange={(e) => {
              setValue(e.target.value)
              setError(null)
            }}
            className="input-field focus-ring w-40"
            placeholder="0.00"
            data-testid="card-minimum-input"
          />
          <Button variant="primary" onClick={() => void save()} disabled={busy} data-testid="card-minimum-save">
            {saving ? 'Saving…' : 'Save'}
          </Button>
          <Button variant="quiet" onClick={() => setEditing(false)} disabled={busy}>
            Cancel
          </Button>
        </div>
      )}

      <DueDateControls cardId={cardId} closeDate={statement.close_date} dueDate={statement.due_date} overridden={statement.due_overridden} />

      {minimum.source === 'estimate' && minimum.assumptions.includes('fees_not_itemised') && (
        <p className="text-xs text-muted" data-testid="card-statement-fee-hint">{FEE_HINT}</p>
      )}
      {minimum.source === 'estimate' && assumptions.length > 0 && (
        <ul className="text-xs text-muted list-disc pl-4" data-testid="card-statement-assumptions">
          {assumptions.map((a) => (
            <li key={a}>{ASSUMPTION_TEXT[a]}</li>
          ))}
        </ul>
      )}
      {error && <p className="text-xs text-danger" role="alert" data-testid="card-minimum-error">{error}</p>}
    </li>
  )
}

/** "due <date>", marked "(from your statement)" when the due was entered, the computed due in its title. */
function DueText({ dueDate, overridden, computedDue }: { dueDate: string; overridden: boolean; computedDue: string }) {
  return (
    <span data-testid="card-due">
      due {formatEntryDate(dueDate)}
      {overridden && (
        <>
          {' '}
          <span className="text-muted" title={`Computed due ${formatEntryDate(computedDue)}`} data-testid="card-due-source">
            (from your statement)
          </span>
        </>
      )}
    </span>
  )
}

/** Enter or clear the due date printed on one statement (closed, or the open cycle). */
function DueDateControls({ cardId, closeDate, dueDate, overridden }: { cardId: number; closeDate: string; dueDate: string; overridden: boolean }) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [setDue, { isLoading: saving }] = useSetStatementDueMutation()
  const [clearDue, { isLoading: clearing }] = useClearStatementDueMutation()
  const busy = saving || clearing

  const save = async () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      setError("Enter the due date shown on this statement")
      return
    }
    setError(null)
    try {
      await setDue({ accountId: cardId, closeDate, data: { due_date: value } }).unwrap()
      setEditing(false)
      setValue('')
    } catch (caught) {
      setError(apiErrorMessage(caught) || 'Could not save the due date. Please try again.')
    }
  }

  const clear = async () => {
    setError(null)
    try {
      await clearDue({ accountId: cardId, closeDate }).unwrap()
    } catch (caught) {
      setError(apiErrorMessage(caught) || 'Could not clear the due date. Please try again.')
    }
  }

  return (
    <div className="space-y-1 text-xs">
      {editing ? (
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor={`due-${cardId}-${closeDate}`}>
            Due date on this statement
          </label>
          <input
            id={`due-${cardId}-${closeDate}`}
            type="date"
            min={closeDate}
            value={value}
            onChange={(e) => {
              setValue(e.target.value)
              setError(null)
            }}
            className="input-field focus-ring w-44"
            data-testid="card-due-input"
          />
          <Button variant="primary" onClick={() => void save()} disabled={busy} data-testid="card-due-save">
            {saving ? 'Saving…' : 'Save'}
          </Button>
          <Button variant="quiet" onClick={() => setEditing(false)} disabled={busy}>
            Cancel
          </Button>
        </div>
      ) : (
        <span className="flex gap-2">
          <button
            type="button"
            onClick={() => {
              setEditing(true)
              setValue(dueDate)
              setError(null)
            }}
            disabled={busy}
            className="tap-target text-xs underline underline-offset-2 text-body hover:text-ink focus-ring disabled:opacity-50"
            data-testid="card-due-edit"
          >
            Enter this statement&apos;s due date
          </button>
          {overridden && (
            <button
              type="button"
              onClick={() => void clear()}
              disabled={busy}
              className="tap-target text-xs underline underline-offset-2 text-body hover:text-ink focus-ring disabled:opacity-50"
              data-testid="card-due-clear"
            >
              {clearing ? 'Clearing…' : 'Clear'}
            </button>
          )}
        </span>
      )}
      {error && <p className="text-xs text-danger" role="alert" data-testid="card-due-error">{error}</p>}
    </div>
  )
}
