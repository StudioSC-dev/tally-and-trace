import { useCallback, useId, useMemo, useRef, useState } from 'react'
import {
  addDays,
  cardDueMarker,
  cardPayers,
  cardPaymentBody,
  formatEntryDate,
  isPlannedPayment,
  NOTHING_DUE_NOTE,
  payChoices,
  postedResultText,
  RECORD_DATE_MIN,
  recordDateError,
  recordDateMax,
  unpostedCounts,
  unpostedNote,
} from '@tally-trace/shared'
import type { DashboardDue, DueChanged, PayChoices } from '@tally-trace/shared'
import { accountPickerGroups, manilaToday } from '@tally-trace/shared'
import { AccountSelect } from './AccountSelect'
import { accountingApi, useGetAccountsQuery, useGetCardCreditQuery, usePayCardMutation, usePostDueInstallmentsMutation } from '../store/api'
import { useDueAtOpen } from '../hooks/useDueAtOpen'
import { useFreshAnswer } from '../hooks/useFreshAnswer'
import { useManilaDay } from '../hooks/useManilaDay'
import { useDispatch } from 'react-redux'
import type { AppDispatch } from '../store'
import { outboxActions } from '../store/outbox'
import { CARD_PAY_FORM, dueAction } from '../store/outboxForms'
import type { CardPayDraft } from '../store/outboxForms'
import { apiErrorMessage, apiErrorStatus } from '../utils/apiError'
import { formatCurrency, getCurrencySymbol } from '../utils/currency'
import { Button } from './Button'
import { Dialog } from './Dialog'
import { DialogHead } from './DialogHead'
import { LoadFailed } from './Kept'
import { OwedNow } from './OwedNow'
import { asFigure, useUnsaved } from './unsaved'

/** The credit check looks 30 days ahead, today included: a later payment isn't counted. */
const CREDIT_WINDOW_DAYS = 31

const DAY = /^\d{4}-\d{2}-\d{2}$/

/** Shown beside Full when a foreign line has no exchange rate. */
const INCOMPLETE_NOTE = 'may be low: some foreign charges have no exchange rate'

const MINIMUM_REASONS: Record<NonNullable<PayChoices['minimumReason']>, string> = {
  no_rule: 'No minimum due rule is set for this card',
  paid: "This statement's minimum is already paid",
  unavailable: 'The minimum is not available',
}

/** What the due list showed for the card: its statement row's marker, or null without one. */
export interface CardDue {
  marker: string | null
}

const NO_DUE_ROW: CardDue = { marker: null }

/** A refused payment the form reopens with: what was typed, why, and what is owed when that had changed. */
export interface CardPayRestore {
  draft: CardPayDraft
  error: string
  changed?: DueChanged | null
}

interface Props {
  cardId: number
  onClose: () => void
  /** Called after the payment is recorded, before the dialog closes. */
  onPaid?: () => void
  /**
   * Save in the background (STU-605): the payment is queued in the outbox and the dialog closes
   * at once; its toast reports the outcome and `onPaid` is not called (the queue's drain reloads).
   */
  background?: boolean
  /** Edit on a refused background payment: the input it was sent with and the server's reason. */
  restore?: CardPayRestore
  /**
   * What the due list showed for the card as the form opened (STU-993): the payment carries its marker, so the server
   * refuses it when what is owed has changed. Absent on the account's page, whose payments say nothing of the list.
   */
  due?: CardDue
}

/**
 * Pay a credit card: one transfer from an account into the card, for any amount. From an
 * account in another currency (STU-654) the dialog also asks for the amount sent, in the
 * payer's currency; the amount field is then what the card receives, in the card's. Payments settle the oldest statement first, so the dialog only suggests: Full
 * (prefilled) clears the latest closed statement and every one before it; Minimum is
 * that statement's remaining minimum due. A day after Manila's today is a planned
 * payment. The statements and the day come from the server's Manila calendar, rechecked
 * when the day turns.
 *
 * Installment months on closed cycles that are not posted yet are not in Full (STU-343
 * Plan B): the dialog says how many, offers Post now for those it can post (the refetch
 * then moves Full), and says how many need Review or Mark paid in Installments.
 */
export function CardPayDialog({ cardId, onClose, onPaid, background = false, restore, due: givenDue }: Props) {
  const dispatch = useDispatch<AppDispatch>()
  const titleId = useId()
  const closeRef = useRef<HTMLButtonElement>(null)

  // The day it opened on, so it shares the card panel's read; a later day is picked up by the refetch below.
  const [openedOn] = useState(manilaToday)
  const detailQuery = useGetCardCreditQuery({ accountId: cardId, manilaDay: openedOn }, { refetchOnMountOrArgChange: true })
  const { refetch } = detailQuery
  const today = useManilaDay(() => {
    void refetch()
  })
  const detail = detailQuery.currentData
  const accountsQuery = useGetAccountsQuery({ is_active: true, limit: 1000 })
  const { currentData: accountsData, error: accountsError } = accountsQuery
  const [payCard, { isLoading: submitting }] = usePayCardMutation()
  const [postDue, { isLoading: posting }] = usePostDueInstallmentsMutation()
  const [posted, setPosted] = useState<number | null>(null)

  const [amountInput, setAmountInput] = useState<string | null>(restore && !restore.draft.full ? restore.draft.amount : null)
  const [payerInput, setPayerInput] = useState<number | null>(restore?.draft.payerId ?? null)
  const [sentInput, setSentInput] = useState<string>(restore?.draft.sent ?? '')
  const [dateInput, setDateInput] = useState<string | null>(restore?.draft.paymentDate ?? null)
  // Whether the amount is the full one, untouched or pressed: a refused payment of all of it is reopened at the new full.
  const [full, setFull] = useState(restore === undefined || restore.draft.full === true)
  const [error, setError] = useState<string | null>(restore?.error ?? null)

  const pickDue = useCallback((data: DashboardDue): CardDue => ({ marker: cardDueMarker(data, cardId) }), [cardId])
  const { due: openedDue, error: dueError, retry: rereadDue, retrying: rereadingDue } = useDueAtOpen({ given: restore ? 'read' : givenDue, afresh: restore !== undefined, pick: pickDue, none: NO_DUE_ROW })
  // Posting this card's installment months from this form changes what is owed, which the form then shows: the marker
  // follows it. A run that posts none of them leaves the opening one, so a change by someone else is still refused.
  const [postedDue, setPostedDue] = useState<CardDue | null>(null)
  const due = postedDue ?? openedDue
  const [rereading, setRereading] = useState(false)
  const changed = restore?.changed ?? null
  const detailRefetched = useFreshAnswer(detailQuery, restore === undefined)

  const accounts = useMemo(() => accountsData?.items ?? [], [accountsData])
  const payers = useMemo(
    () => (detail ? cardPayers(accounts, { id: cardId }) : []),
    [accounts, cardId, detail],
  )
  const card = accounts.find((a) => a.id === cardId)
  // The card's own payment account, else a payer in the card's currency, else the first.
  const defaultPayer =
    payers.find((a) => a.id === card?.payment_account_id)?.id ??
    payers.find((a) => a.currency === detail?.currency)?.id ??
    payers[0]?.id ??
    null
  const payerId = payerInput !== null && payers.some((a) => a.id === payerInput) ? payerInput : defaultPayer
  const payer = payers.find((a) => a.id === payerId)
  const payerGroups = useMemo(() => accountPickerGroups(payers), [payers])
  const crossCurrency = payer !== undefined && detail !== undefined && payer.currency !== detail.currency

  const statements = detail?.statements ?? []
  const base = detail ? payChoices(statements, today) : null
  // Untouched, the amount follows Full (empty when the latest statement is cleared).
  const amountShown = amountInput ?? (base && !base.cleared ? base.full.toFixed(2) : '')
  const amount = parseFloat(amountShown)
  const choices = detail ? payChoices(statements, today, Number.isFinite(amount) ? amount : undefined) : null
  const paymentDate = dateInput ?? today
  const validDate = DAY.test(paymentDate)
  const planned = validDate && isPlannedPayment(paymentDate, today)
  const beyondWindow = planned && paymentDate >= addDays(today, CREDIT_WINDOW_DAYS)

  const held = useUnsaved({
    values: [asFigure(amountShown), payerId, crossCurrency ? sentInput : null, paymentDate],
    onClose,
    safe: submitting,
    refused: restore !== undefined,
  })

  const notFound = apiErrorStatus(detailQuery.error) === 404
  const loadError = notFound
    ? null
    : detailQuery.error
      ? apiErrorMessage(detailQuery.error) || "Couldn't load this card."
      : accountsError
        ? apiErrorMessage(accountsError) || "Couldn't load your accounts."
        : dueError
  const failedReads = [detailQuery, accountsQuery].filter((q) => q.error !== undefined)
  const retryLoad = () => {
    for (const q of failedReads) void q.refetch()
    if (dueError !== null) rereadDue()
  }
  const retryingLoad = rereadingDue || failedReads.some((q) => q.isFetching)
  const loading = !notFound && !loadError && (!detail || !accountsData || due === null || !detailRefetched)
  const currency = detail?.currency ?? 'PHP'
  const canSubmit = !loading && !loadError && !notFound && choices !== null && payerId !== null && !submitting && !posting && !rereading
  // Nothing more can be sent: nothing is owed, or the statement that was checked is no longer on the due list.
  const onlyClose = (changed !== null && changed.items.length === 0) || (restore?.draft.checked === true && !loading && !loadError && !notFound && due?.marker == null)
  const unposted = detail ? unpostedCounts(detail) : { count: 0, postable: 0 }
  const note = unpostedNote(unposted.count, unposted.postable)

  const postNow = async () => {
    setPosted(null)
    setError(null)
    let count: number
    try {
      // Its invalidation refetches this card's credit, so Full and the note follow.
      count = (await postDue().unwrap()).posted
      setPosted(count)
    } catch (caught) {
      setError(apiErrorMessage(caught) || 'Could not post the installment months. Please try again.')
      return
    }
    if (due?.marker == null || count === 0) return
    // The marker first and the figures after it, so the form never shows less than the marker stands for. An unread
    // list leaves the marker as it was: the server then refuses, and says what is owed.
    setRereading(true)
    try {
      const list = await dispatch(accountingApi.endpoints.getDashboardDue.initiate(undefined, { subscribe: false, forceRefetch: true }))
      const marker = list.data && !list.isError ? cardDueMarker(list.data, cardId) : null
      const { data: now } = await refetch()
      // The run covers every card: this one's months were posted only if fewer are left.
      if (marker !== null && now && unpostedCounts(now).count < unposted.count) setPostedDue({ marker })
    } finally {
      setRereading(false)
    }
  }

  const title = detail
    ? choices
      ? `Pay ${detail.name}: ${formatEntryDate(choices.statement.close_date)} statement, due ${formatEntryDate(choices.statement.due_date)}`
      : `Pay ${detail.name}`
    : 'Pay card'

  const handleSubmit = async () => {
    if (payerId === null) return
    const sent = parseFloat(sentInput)
    if (crossCurrency && !(sent > 0)) {
      setError(`Enter the amount to send in ${payer.currency}`)
      return
    }
    if (!(amount > 0)) {
      setError(crossCurrency ? `Enter the amount the card receives in ${currency}` : `Enter the amount to pay in ${currency}`)
      return
    }
    if (!validDate) {
      setError('Choose the payment date')
      return
    }
    const dateError = recordDateError(paymentDate)
    if (dateError) {
      setError(dateError)
      return
    }
    setError(null)
    // Across currencies `amount` is what is sent and `received_amount` what the card gets.
    const dueMarker = due?.marker ?? null
    const paymentBody = (sentFigure: number) =>
      crossCurrency
        ? cardPaymentBody({ amount: sentFigure, fromAccountId: payerId, paymentDate, receivedAmount: amount, dueMarker })
        : cardPaymentBody({ amount, fromAccountId: payerId, paymentDate, dueMarker })
    if (background) {
      const cardName = detail?.name ?? 'card'
      const body = paymentBody(sent)
      const draft: CardPayDraft = { cardId, amount: amountShown, payerId, paymentDate, ...(crossCurrency ? { sent: sentInput } : {}), ...(full ? { full } : {}), ...(dueMarker !== null ? { checked: true } : {}) }
      dispatch(outboxActions.enqueued(dueAction(CARD_PAY_FORM, cardId, `Paying ${formatCurrency(amount, currency)} to ${cardName}…`, `Pay ${cardName}`, `cards/${cardId}/payments`, draft, body)))
      onClose()
      return
    }
    try {
      await payCard({
        accountId: cardId,
        data: paymentBody(sent),
      }).unwrap()
      onPaid?.()
      onClose()
    } catch (caught) {
      setError(apiErrorMessage(caught) || 'Could not record the payment. Please try again.')
    }
  }

  return (
    <Dialog
      values={held}
      closesOutside
      initialFocus={closeRef}
      aria-labelledby={titleId}
      overlayTestId="card-pay-overlay"
      data-testid="card-pay-dialog"
    >
      <DialogHead>
        <h2 id={titleId} className="text-lg font-semibold text-ink" data-testid="card-pay-title">{title}</h2>
        <Button variant="secondary" ref={closeRef} onClick={held.close}>
          Close
        </Button>
      </DialogHead>

      {changed && <OwedNow changed={changed} today={today} />}

      {notFound && (
        <p className="text-sm text-warn" role="alert" data-testid="card-pay-not-found">You can&apos;t pay this card.</p>
      )}
      {loadError && !onlyClose && (
        <LoadFailed message={loadError} onRetry={retryLoad} retrying={retryingLoad} stays testId="card-pay-load-error" />
      )}
      {loading && !onlyClose && (
        <p className="text-sm text-muted" role="status" data-testid="card-pay-loading">Loading…</p>
      )}

      {!loading && !loadError && !notFound && !onlyClose && detail && choices === null && (
        <p className="text-sm text-muted" data-testid="card-pay-no-statement">No closed statement yet.</p>
      )}

      {!loading && !loadError && !notFound && !onlyClose && detail && choices && (
        <>
          <div>
            <label className="label" htmlFor={`${titleId}-amount`} data-testid="card-pay-amount-label">
              {crossCurrency ? `Amount received by the card (${currency})` : `Amount (${currency})`}
            </label>
            <div className="relative">
              <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-muted text-sm">{getCurrencySymbol(currency)}</span>
              <input
                id={`${titleId}-amount`}
                type="number"
                step="0.01"
                min="0"
                value={amountShown}
                onChange={(e) => {
                  setAmountInput(e.target.value)
                  setFull(false)
                  setError(null)
                }}
                className="input-field pl-7 focus-ring"
                placeholder="0.00"
                data-testid="card-pay-amount"
              />
            </div>
            {choices.cleared && (
              <p className="mt-1 text-xs text-muted" data-testid="card-pay-nothing-due">{NOTHING_DUE_NOTE}</p>
            )}
            {choices.excess > 0 && (
              <p className="mt-1 text-xs text-info" data-testid="card-pay-excess-note">
                {formatCurrency(choices.excess, currency)} more than the {formatEntryDate(choices.statement.close_date)} statement;
                the rest pays your next statement.
              </p>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                setAmountInput(choices.full.toFixed(2))
                setFull(true)
                setError(null)
              }}
              disabled={choices.cleared}
              data-testid="card-pay-full"
              title={choices.incomplete ? INCOMPLETE_NOTE : undefined}
            >
              Full {formatCurrency(choices.full, currency)}
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                if (!choices.minimum) return
                setAmountInput(choices.minimum.amount.toFixed(2))
                setFull(false)
                setError(null)
              }}
              disabled={choices.minimum === null}
              data-testid="card-pay-minimum"
              title={choices.minimumReason ? MINIMUM_REASONS[choices.minimumReason] : undefined}
            >
              {choices.minimum ? (
                <>
                  Minimum {formatCurrency(choices.minimum.amount, currency)}{' '}
                  <span className="text-xs text-muted" data-testid="card-pay-minimum-source">
                    ({choices.minimum.source === 'statement' ? 'from your statement' : 'estimate'})
                  </span>
                </>
              ) : (
                'Minimum'
              )}
            </Button>
          </div>
          {choices.minimumReason && (
            <p className="text-xs text-muted" data-testid="card-pay-minimum-reason">{MINIMUM_REASONS[choices.minimumReason]}</p>
          )}
          {choices.incomplete && (
            <p className="text-xs text-warn" data-testid="card-pay-incomplete-note">Full {INCOMPLETE_NOTE}.</p>
          )}

          <div>
            <label className="label" id={`${titleId}-from-label`} htmlFor={`${titleId}-from`}>Pay from</label>
            {payers.length === 0 ? (
              <p className="text-sm text-warn" data-testid="card-pay-no-payer">No account you can pay from.</p>
            ) : (
              <AccountSelect
                id={`${titleId}-from`}
                groups={payerGroups}
                value={payerId ?? undefined}
                onChange={(id) => {
                  if (typeof id !== 'number') return
                  setPayerInput(id)
                  setError(null)
                }}
                label="Pay from"
                labelledBy={`${titleId}-from-label`}
                testId="card-pay-from"
              />
            )}
          </div>

          {crossCurrency && payer && (
            <div>
              <label className="label" htmlFor={`${titleId}-sent`} data-testid="card-pay-sent-label">Amount sent ({payer.currency})</label>
              <div className="relative">
                <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-muted text-sm">{getCurrencySymbol(payer.currency)}</span>
                <input
                  id={`${titleId}-sent`}
                  type="number"
                  step="0.01"
                  min="0"
                  value={sentInput}
                  onChange={(e) => {
                    setSentInput(e.target.value)
                    setError(null)
                  }}
                  className="input-field pl-7 focus-ring"
                  placeholder="0.00"
                  data-testid="card-pay-sent"
                />
              </div>
              <p className="mt-1 text-xs text-muted" data-testid="card-pay-cross-note">
                {payer.name} is in {payer.currency}; {card?.name ?? 'the card'} is in {currency}. Enter what leaves {payer.name} and what the card receives.
              </p>
            </div>
          )}

          <div>
            <label className="label" htmlFor={`${titleId}-date`}>Payment date</label>
            <input
              id={`${titleId}-date`}
              type="date"
              value={paymentDate}
              onChange={(e) => {
                setDateInput(e.target.value)
                setError(null)
              }}
              min={RECORD_DATE_MIN}
              max={recordDateMax()}
              className="input-field focus-ring"
              data-testid="card-pay-date"
            />
            {planned && (
              <p className="mt-1 text-xs text-info" data-testid="card-pay-planned-note">
                {beyondWindow
                  ? 'Planned payment: beyond the 30-day credit check'
                  : `Planned payment: counts toward available credit from ${formatEntryDate(paymentDate)}`}
              </p>
            )}
          </div>
        </>
      )}

      {!loading && !loadError && !notFound && !onlyClose && detail && (note !== null || posted !== null) && (
        <div className="rounded border border-line p-3 space-y-2 text-sm" data-testid="card-pay-unposted">
          {note !== null && <p className="text-warn" data-testid="card-pay-unposted-note">{note.text}</p>}
          {note?.review && <p className="text-xs text-muted" data-testid="card-pay-unposted-review">{note.review}</p>}
          {unposted.postable > 0 && (
            <Button
              variant="secondary"
              onClick={() => void postNow()}
              disabled={posting || submitting || rereading}
              data-testid="card-pay-unposted-post"
            >
              {posting ? 'Posting…' : 'Post due installments now'}
            </Button>
          )}
          {posted !== null && (
            <p className="text-sm text-ok" role="status" data-testid="card-pay-unposted-result">{postedResultText(posted)}</p>
          )}
        </div>
      )}

      {error && !(onlyClose && changed) && <p className="text-sm text-danger" role="alert" data-testid="card-pay-error">{error}</p>}

      {!onlyClose && (
        <div className="flex flex-wrap gap-2">
          {!notFound && (
            <Button
              variant="primary"
              onClick={() => void handleSubmit()}
              disabled={!canSubmit}
              data-testid="card-pay-submit"
            >
              {submitting ? 'Paying…' : 'Pay'}
            </Button>
          )}
          <Button variant="quiet" onClick={held.close}>Cancel</Button>
        </div>
      )}
    </Dialog>
  )
}
