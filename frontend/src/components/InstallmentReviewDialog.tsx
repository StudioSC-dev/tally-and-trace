import { useId, useMemo, useRef, useState } from 'react'
import {
  envelopeNote,
  formatEntryDate,
  linkChoices,
  recordedMonths,
  reviewBody,
  reviewButtonText,
  reviewChangesNothing,
  reviewMonthNote,
  reviewMonthsText,
} from '@tally-trace/shared'
import type { InstallmentAutoPostBlock, InstallmentReview } from '@tally-trace/shared'
import {
  useGetInstallmentReviewQuery,
  useReviewInstallmentMutation,
} from '../store/api'
import { apiErrorMessage, apiErrorStatus } from '../utils/apiError'
import { formatCurrency } from '../utils/currency'
import { Button } from './Button'
import { Dialog } from './Dialog'
import { DialogHead } from './DialogHead'
import { EntryEditForm } from './EntryEditForm'
import { useUnsaved } from './unsaved'

/** Why the installment can't be turned on (the review GET's `block`); the POST refuses it with the same reason. */
const BLOCK_TEXT: Record<InstallmentAutoPostBlock, string> = {
  not_installment: 'Only a card installment can auto-post.',
  foreign_currency: "This installment is in another currency than its card, so it can't auto-post. Mark paid each month with the amount charged.",
  no_statement_cycle: "This card has no statement cycle, so its installments can't auto-post. Mark paid each month.",
  inactive: 'This installment is paused or has ended.',
}

const CHANGED = 'This installment changed since you opened the review'

interface Props {
  entryId: number
  /** The entry's name as the caller listed it, for the title until the review loads. */
  name: string
  onClose: () => void
  /** Called after the review is recorded (or the entry deleted from its edit form), before the dialog closes. */
  onReviewed?: () => void
  /** What else the person can do from here, such as record one payment. */
  extras?: ReviewExtra[]
}

/** One more button of the review. Each closes the review itself. */
export interface ReviewExtra {
  label: string
  run: () => void
  off: boolean
  testId: string
}

/**
 * Review a card installment and turn its auto-post on (STU-343 Plan B): the months it
 * will record now, possible duplicates of each one (the creator's own unlinked charges
 * on the card) to link instead, and the notes. The creator also reads which due months it
 * leaves as they are, because of a payment of theirs on another account. Anyone who can
 * edit the entry may review it. The POST carries the GET's `entry_version` and `review_token` unchanged; a 409
 * (anything changed since) says so and refetches. "Move the next date instead" opens the
 * entry's edit form in place of the dialog and comes back to a fresh review.
 */
export function InstallmentReviewDialog({ entryId, name, onClose, onReviewed, extras }: Props) {
  const [editing, setEditing] = useState(false)
  const reviewQuery = useGetInstallmentReviewQuery(entryId, { refetchOnMountOrArgChange: true })

  if (editing) {
    return (
      <EntryEditForm
        entryId={entryId}
        onBack={() => setEditing(false)}
        onDeleted={() => {
          onReviewed?.()
          onClose()
        }}
      />
    )
  }
  return (
    <ReviewShell
      entryId={entryId}
      name={name}
      review={reviewQuery.error ? undefined : reviewQuery.currentData}
      loadError={reviewQuery.error}
      refetch={() => void reviewQuery.refetch()}
      onClose={onClose}
      onReviewed={onReviewed}
      onEdit={() => setEditing(true)}
      extras={extras}
    />
  )
}

interface ShellProps {
  entryId: number
  name: string
  review: InstallmentReview | undefined
  loadError: unknown
  refetch: () => void
  onClose: () => void
  onReviewed: (() => void) | undefined
  onEdit: () => void
  extras: ReviewExtra[] | undefined
}

function ReviewShell({ entryId, name, review, loadError, refetch, onClose, onReviewed, onEdit, extras = [] }: ShellProps) {
  const titleId = useId()
  const closeRef = useRef<HTMLButtonElement>(null)

  const [submit, { isLoading: submitting }] = useReviewInstallmentMutation()
  // The transaction chosen for each missed month (`YYYY-MM-DD` → transaction id).
  const [selected, setSelected] = useState<Record<string, number>>({})
  const [error, setError] = useState<string | null>(null)
  const held = useUnsaved({ values: Object.entries(selected).sort(), onClose, safe: submitting })

  const choices = useMemo(() => (review ? linkChoices(review, selected) : []), [review, selected])
  const notFound = apiErrorStatus(loadError) === 404
  const loadMessage = loadError && !notFound ? apiErrorMessage(loadError) || "Couldn't load this installment's review." : null
  const loading = !review && !loadError
  const canSubmit = review !== undefined && review.block === null && !submitting

  const choose = (month: string, transactionId: number, on: boolean) => {
    setError(null)
    setSelected((prev) => {
      const next = { ...prev }
      if (on) next[month] = transactionId
      else if (next[month] === transactionId) delete next[month]
      return next
    })
  }

  const handleSubmit = async () => {
    if (!review) return
    setError(null)
    try {
      await submit({ id: entryId, data: reviewBody(review, selected) }).unwrap()
      onReviewed?.()
      onClose()
    } catch (caught) {
      if (apiErrorStatus(caught) === 409) {
        setError(CHANGED)
        refetch()
        return
      }
      setError(apiErrorMessage(caught) || 'Could not turn on auto-post. Please try again.')
    }
  }

  const title = review ? `Turn on auto-post for ${review.name} (${review.account_name})` : `Turn on auto-post for ${name}`

  return (
    <Dialog
      values={held}
      closesOutside
      initialFocus={closeRef}
      aria-labelledby={titleId}
      width="max-w-lg"
      overlayTestId="installment-review-overlay"
      data-testid="installment-review-dialog"
    >
      <DialogHead>
        <h2 id={titleId} className="text-lg font-semibold text-ink" data-testid="installment-review-title">{title}</h2>
        <Button variant="secondary" ref={closeRef} onClick={held.close}>
          Close
        </Button>
      </DialogHead>

      {notFound && (
        <p className="text-sm text-warn" role="alert" data-testid="installment-review-not-found">
          You can&apos;t review this installment.
        </p>
      )}
      {loadMessage && (
        <p className="text-sm text-warn" role="alert" data-testid="installment-review-load-error">{loadMessage}</p>
      )}
      {loading && (
        <p className="text-sm text-muted" role="status" data-testid="installment-review-loading">Loading…</p>
      )}

      {review && review.block !== null && (
        <p className="text-sm text-warn" data-testid="installment-review-block">{BLOCK_TEXT[review.block]}</p>
      )}

      {review && review.block === null && (
        <>
          {review.missed.length > 0 ? (
            <div className="space-y-1" data-testid="installment-review-missed">
              <p className="text-sm text-ink">{reviewMonthsText(review)}</p>
              <ul className="list-disc pl-5 text-sm text-body">
                {review.missed.map((month) => {
                  const note = reviewMonthNote(month)
                  return (
                    <li key={month.occurrence_date} data-testid="installment-review-month" data-month={month.occurrence_date}>
                      {formatEntryDate(month.occurrence_date)}
                      {note !== null && ` · ${note}`}
                    </li>
                  )
                })}
              </ul>
            </div>
          ) : (
            <p className="text-sm text-body" data-testid="installment-review-nothing-missed">No month is due yet.</p>
          )}

          {choices.map((choice) => (
            <fieldset
              key={choice.occurrenceDate}
              className="rounded border border-line p-3 space-y-2"
              data-testid="installment-review-candidates"
              data-month={choice.occurrenceDate}
            >
              <legend className="px-1 text-sm font-medium text-ink">
                Already typed the {formatEntryDate(choice.occurrenceDate)} charge?
              </legend>
              {choice.options.map((option) => {
                const txn = option.transaction
                const inputId = `${titleId}-${choice.occurrenceDate}-${txn.id}`
                return (
                  <div
                    key={txn.id}
                    className="flex items-start gap-2 text-sm"
                    data-testid="installment-review-candidate"
                    data-transaction-id={txn.id}
                  >
                    <input
                      id={inputId}
                      type="checkbox"
                      checked={option.selected}
                      disabled={option.disabled || submitting}
                      onChange={(e) => choose(choice.occurrenceDate, txn.id, e.target.checked)}
                      className="mt-0.5 focus-ring"
                      data-testid="installment-review-link"
                    />
                    <label htmlFor={inputId} className="space-y-0.5">
                      <span className="block text-ink">This is the {formatEntryDate(choice.occurrenceDate)} charge</span>
                      <span className="block text-xs text-muted">
                        {formatEntryDate(txn.date)} · {formatCurrency(txn.amount, review.currency)} ·{' '}
                        {txn.is_posted ? 'Posted' : 'Pending'}
                        {txn.description ? ` · ${txn.description}` : ''}
                        {option.disabled && ' · chosen for another month'}
                      </span>
                    </label>
                  </div>
                )
              })}
            </fieldset>
          ))}

          <ul className="space-y-1 text-xs text-muted" data-testid="installment-review-notes">
            {recordedMonths(review) > 0 && <li data-testid="installment-review-envelope">{envelopeNote(review)}.</li>}
            {review.past_cycles && (
              <li data-testid="installment-review-past-cycles">Some months fall on statements that have closed.</li>
            )}
            {review.remaining_after !== null && (
              <li data-testid="installment-review-remaining">
                {review.remaining_after} {review.remaining_after === 1 ? 'payment' : 'payments'} left after this.
              </li>
            )}
            <li>
              Months you paid outside the app?{' '}
              <button
                type="button"
                onClick={() => held.ask(onEdit)}
                disabled={submitting}
                className="tap-target underline underline-offset-2 text-body hover:text-ink focus-ring disabled:opacity-50"
                data-testid="installment-review-move-date"
              >
                Move the next date instead
              </button>
            </li>
            <li>From now on these post themselves; don&apos;t type them from the statement.</li>
          </ul>
        </>
      )}

      {error && <p className="text-sm text-danger" role="alert" data-testid="installment-review-error">{error}</p>}

      <div className="flex flex-wrap gap-2">
        {review && review.block === null && !reviewChangesNothing(review) && (
          <Button
            variant="primary"
            onClick={() => void handleSubmit()}
            disabled={!canSubmit && !submitting}
            pending={submitting}
            pendingLabel="Recording…"
            data-testid="installment-review-submit"
          >
            {reviewButtonText(review)}
          </Button>
        )}
        {extras.map((extra) => (
          <Button
            key={extra.label}
            variant="secondary"
            onClick={() =>
              held.ask(() => {
                onClose()
                extra.run()
              })
            }
            disabled={extra.off || submitting}
            data-testid={extra.testId}
          >
            {extra.label}
          </Button>
        ))}
        <Button variant="quiet" onClick={held.close}>Cancel</Button>
      </div>
    </Dialog>
  )
}
