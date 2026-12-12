import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Link } from '@tanstack/react-router'
import {
  canPostAllDue,
  defaultMarkPaidDay,
  effectiveDay,
  formatEntryDate,
  isForced,
  isDetailed,
  markPaidAmountEdited,
  markPaidAmountShown,
  markPaidRequestedOccurrence,
  markPaidSendsAmount,
  noOccurrenceReason,
  PENDING_AMOUNT_HINT,
  markPaidWireDate,
  accountPickerGroups,
  omittedRuns,
  payFromRequestFields,
  payFromShown,
  postAllDueRange,
  restoreMarkPaidDraft,
  RECORD_DATE_MIN,
  recordDateError,
  recordDateMax,
  RECURRING_ACTION_LABELS,
  recurringActionsFor,
  recurringDateLabel,
  recurringDialogTitle,
  defaultRecurringAction,
  sameStatementCycle,
  skippedBefore,
  skippedNotice,
  statementCycleClose,
} from '@tally-trace/shared'
import type {
  BudgetEntryMaterializeInput,
  EntryOccurrence,
  FullBudgetEntry,
  RecurringAction,
  SharedFullBudgetEntry,
} from '@tally-trace/shared'
import {
  useGetAccountQuery,
  useGetAccountsQuery,
  useGetBudgetEntryQuery,
  useGetEntryOccurrencesQuery,
  useMaterializeBudgetEntryMutation,
  useMaterializeDueBudgetEntryMutation,
} from '../store/api'
import { getCurrencySymbol } from '../utils/currency'
import type { CurrencyCode } from '../utils/currency'
import { apiErrorMessage } from '../utils/apiError'
import { useDispatch } from 'react-redux'
import type { AppDispatch } from '../store'
import { outboxActions } from '../store/outbox'
import { DUE_ENTRY_FORM, dueAction } from '../store/outboxForms'
import type { MarkPaidDraft } from '../store/outboxForms'
import { Button } from './Button'
import { AccountSelect } from './AccountSelect'
import { OverlayHostContext, useOverlayHostSurface } from './OverlayHost'
import { buildMarkPaidDraft } from './markPaidDraft'

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

type EditableEntry = FullBudgetEntry | SharedFullBudgetEntry

/**
 * True once a query's answer for its current arguments comes from a request seen in flight while the dialog was open,
 * and it succeeded (or the query is skipped). A cached answer, such as the plain listing read after a refused
 * `include`, does not count until its own refetch lands. A reopened refused draft waits for this on every query it
 * reads, so it never judges the draft against cached data.
 */
function useFreshAnswer(query: { isFetching: boolean; isSuccess: boolean; requestId?: string | undefined }, skip: boolean): boolean {
  const { isFetching, isSuccess, requestId } = query
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set())
  useEffect(() => {
    if (isFetching && requestId !== undefined) setSeen((known) => (known.has(requestId) ? known : new Set(known).add(requestId)))
  }, [isFetching, requestId])
  return skip || (!isFetching && isSuccess && requestId !== undefined && seen.has(requestId))
}

interface Props {
  entryId: number
  /** The entry's name as the caller listed it. */
  name: string
  /** The occurrence the caller clicked (`YYYY-MM-DD`); the dialog opens on it. null opens on the oldest listed. */
  occurrenceDate: string | null
  /** The entry, when the caller holds it; otherwise the dialog looks it up. */
  entry?: EditableEntry
  /**
   * The action that opened the dialog; it is the primary button. Absent: a card
   * entry opens on Posted and any other kind on its single action.
   */
  action?: RecurringAction
  onClose: () => void
  /** Called after a successful Mark paid or Post all due, before the dialog closes. */
  onPaid?: () => void
  /**
   * Save in the background (STU-605): the save is queued in the outbox and the dialog closes at
   * once; its toast reports the outcome and `onPaid` is not called (the queue's drain reloads).
   */
  background?: boolean
  /** Edit on a refused background save: the input it was sent with and the server's reason. */
  restore?: { draft: MarkPaidDraft; error: string }
}

/** One line of the occurrence select: an occurrence, or a run of walked ones the API left out. */
type SelectItem = { type: 'occurrence'; occurrence: EntryOccurrence } | { type: 'gap'; key: string; count: number }

/** What a linked row means for this Mark paid. */
const LINKED_NOTES: Record<'pending' | 'posted', string> = {
  pending: 'will be posted',
  posted: 'already recorded; moves the schedule on',
}

/** The listed occurrences with "… N more …" where the listing left a run out (see `omittedRuns`). */
function selectItems(occurrences: readonly EntryOccurrence[], omitted: number): SelectItem[] {
  const runs = new Map(omittedRuns(occurrences, omitted).map((run) => [run.before, run.count]))
  return occurrences.flatMap<SelectItem>((occurrence) => {
    const count = runs.get(occurrence.occurrence_date)
    return count === undefined
      ? [{ type: 'occurrence', occurrence }]
      : [{ type: 'gap', key: `gap-${occurrence.occurrence_date}`, count }, { type: 'occurrence', occurrence }]
  })
}

const occurrenceLabel = (occurrence: EntryOccurrence, today: string): string => {
  // Overdue, due today and the listed date read the effective date; the value stays the scheduled day.
  const day = effectiveDay(occurrence.occurrence_date, occurrence.effective_date)
  const due = day < today ? ' · overdue' : day === today ? ' · due today' : ''
  const linked =
    occurrence.linked === 'pending' || occurrence.linked === 'posted'
      ? ` · ${LINKED_NOTES[occurrence.linked]}`
      : occurrence.linked === 'ambiguous'
        ? ' · more than one linked transaction'
        : ''
  const moved = isForced(occurrence.occurrence_date, occurrence.effective_date)
    ? ` (moved from ${formatEntryDate(occurrence.occurrence_date)})`
    : ''
  return `${formatEntryDate(day)}${moved}${due}${linked}`
}

/**
 * Records one recurring entry's occurrence: which one, on which day, for how much.
 * Every submit names the occurrence (`occurrence_date`). A cash expense or transfer
 * offers Mark paid and income Mark received. A bill's or a same-currency income's
 * amount is prefilled and editable; a foreign one asks for the amount charged instead. A card expense offers Charged (one
 * pending card debit, the card balance does not move) and Posted; Charged is
 * hidden once the occurrence is already linked. A capped installment offers only its oldest
 * unrecorded month. "Post all N due" posts every due occurrence at once, for a
 * non-capped subscription or cash expense in its account's currency.
 * `transfer_fee` is never sent: a loan payment's split is the server's.
 *
 * Rendered through a portal; while it is open the app root is `inert`, and focus
 * returns to the element that opened it.
 */
export function MarkPaidDialog({ entryId, name, occurrenceDate, entry, action, onClose, onPaid, background = false, restore }: Props) {
  const dispatch = useDispatch<AppDispatch>()
  const titleId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  // Where the Pay from list opens: inside the dialog, so the inert app root never cuts it off (STU-818).
  const overlayHost = useOverlayHostSurface()
  const { trapSuspended } = overlayHost
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  // The clicked occurrence is asked for explicitly; one the schedule no longer has (a 422) falls back to the plain list.
  // Opened on the entry's own next date, the first walked occurrence is asked for (an off-day semi-monthly date is not one).
  const [requested, setRequested] = useState<string | null>(() => markPaidRequestedOccurrence(occurrenceDate, entry))
  const [include, setInclude] = useState<string | undefined>(requested ?? undefined)
  const occurrencesQuery = useGetEntryOccurrencesQuery(
    include ? { id: entryId, include } : { id: entryId },
    { refetchOnMountOrArgChange: true },
  )
  const occurrencesError = occurrencesQuery.error
  useEffect(() => {
    if (include && occurrencesError && 'status' in occurrencesError && occurrencesError.status === 422) {
      setInclude(undefined)
    }
  }, [include, occurrencesError])
  const listing = occurrencesQuery.error ? undefined : occurrencesQuery.currentData

  // A reopened refused draft reads the entry, its occurrences and the accounts as they are now (the failed save
  // invalidated none of them).
  const entryLookup = useGetBudgetEntryQuery(entryId, { skip: entry !== undefined, refetchOnMountOrArgChange: restore !== undefined })
  const lookedUp = entryLookup.currentData
  const detailed: EditableEntry | undefined = entry ?? (lookedUp && isDetailed(lookedUp) ? lookedUp : undefined)
  // The entry's accounts, for their currencies (and a card's statement cycle).
  // One not in the first page of the list is looked up by id.
  const accountsQuery = useGetAccountsQuery({ limit: 200 }, { refetchOnMountOrArgChange: restore !== undefined })
  const { data: accountsData, isLoading: accountsLoading } = accountsQuery
  const accounts = useMemo(() => new Map((accountsData?.items ?? []).map((a) => [a.id, a])), [accountsData])
  const sourceId = detailed?.account_id ?? null
  const destinationId = detailed?.transfer_to_account_id ?? null
  const sourceLookup = useGetAccountQuery(sourceId ?? 0, {
    skip: accountsLoading || sourceId === null || accounts.has(sourceId),
  })
  const destinationLookup = useGetAccountQuery(destinationId ?? 0, {
    skip: accountsLoading || destinationId === null || accounts.has(destinationId),
  })

  const [materialize, { isLoading: submitting }] = useMaterializeBudgetEntryMutation()
  const [materializeDue, { isLoading: postingAll }] = useMaterializeDueBudgetEntryMutation()
  const busy = submitting || postingAll
  const [submittingAction, setSubmittingAction] = useState<RecurringAction | null>(null)

  // A reopened refused draft starts blank and takes `restoreMarkPaidDraft`'s answer once the fresh data is in.
  const [restored, setRestored] = useState(restore === undefined)
  const [selectedInput, setSelectedInput] = useState<string | null>(null)
  const [dayInput, setDayInput] = useState<string | null>(null)
  // The typed amount and the currency it was typed in: a figure is never read in another currency (AC3).
  const [typedAmount, setTypedAmount] = useState<{ value: string; currency: CurrencyCode } | null>(null)
  // Pay from: the account picked for this one occurrence (null: the entry's own), and the checkbox.
  const [pickInput, setPickInput] = useState<number | null>(null)
  const [makeEntryInput, setMakeEntryInput] = useState(false)
  const [received, setReceived] = useState(restore?.draft.received ?? '')
  const [error, setError] = useState<string | null>(restore?.error ?? null)

  // The opener, read once per instance in a layout effect: that runs before the passive
  // query subscriptions, so a load can't have moved focus yet. StrictMode's replay
  // keeps the first value.
  const openerRef = useRef<Element | null>(null)
  useLayoutEffect(() => {
    openerRef.current ??= document.activeElement
  }, [])

  // Focus into the dialog, make the page behind inert, and undo both on close.
  useEffect(() => {
    const opener = openerRef.current instanceof HTMLElement ? openerRef.current : null
    const root = document.getElementById('root')
    root?.setAttribute('inert', '')
    closeRef.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      onCloseRef.current()
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      // Inert off first: an inert element can't take focus back.
      root?.removeAttribute('inert')
      if (opener?.isConnected) opener.focus()
    }
  }, [])

  const trapTab = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    // A phone sheet open over the dialog owns Tab until it closes.
    if (event.key !== 'Tab' || trapSuspended()) return
    const items = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
    const first = items[0]
    const last = items[items.length - 1]
    if (!first || !last) return
    const active = document.activeElement
    if (!dialogRef.current?.contains(active)) {
      event.preventDefault()
      first.focus()
    } else if (event.shiftKey && active === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && active === last) {
      event.preventDefault()
      first.focus()
    }
  }, [trapSuspended])

  const occurrences = useMemo(() => listing?.occurrences ?? [], [listing])
  const items = useMemo(() => selectItems(occurrences, listing?.omitted ?? 0), [occurrences, listing])
  const today = listing?.today ?? ''
  // The clicked occurrence when listed (a capped entry lists only its oldest month), else the first.
  const defaultSelected =
    occurrences.find((o) => o.occurrence_date === requested)?.occurrence_date ?? occurrences[0]?.occurrence_date ?? null
  const selected = occurrences.find((o) => o.occurrence_date === (selectedInput ?? defaultSelected)) ?? null

  const kind = listing?.kind ?? detailed?.kind ?? null
  const source = sourceId !== null ? accounts.get(sourceId) ?? sourceLookup.currentData : undefined
  const destination = destinationId !== null ? accounts.get(destinationId) ?? destinationLookup.currentData : undefined
  // Until both currencies are known, a foreign charge can't be told from a plain one.
  const accountsPending =
    (sourceId !== null && source === undefined && !sourceLookup.error) ||
    (destinationId !== null && destination === undefined && !destinationLookup.error)

  // Pay from (STU-843): open-ended expenses, for the entry's creator, on an unlinked occurrence.
  const payShown =
    detailed !== undefined &&
    source !== undefined &&
    payFromShown({
      view: detailed.view,
      entry_type: detailed.entry_type,
      transfer_to_account_id: detailed.transfer_to_account_id,
      capped: listing?.capped ?? false,
      occurrence: selected,
    })
  // Active, non-loan accounts the caller can add transactions to, and the entry's own account whatever it is.
  const payAccounts = useMemo(() => {
    const list = (accountsData?.items ?? []).filter(
      (a) => a.is_active !== false && a.account_type !== 'loan' && a.permissions.can_add_transactions,
    )
    if (source && !list.some((a) => a.id === source.id)) list.push(source)
    return list
  }, [accountsData, source])
  const payGroups = useMemo(() => accountPickerGroups(payAccounts), [payAccounts])
  // The chosen account when it is another one; the pick returns to the entry's own account as null.
  const pick = payShown && pickInput !== null && pickInput !== sourceId && payAccounts.some((a) => a.id === pickInput) ? pickInput : null
  const chosen = pick !== null ? payAccounts.find((a) => a.id === pick) : undefined
  const makeEntryAccount = pick !== null && makeEntryInput
  // Only the currency and the Charged offer read the chosen account; everything else reads the entry.
  const charge = chosen ?? source
  const chargedCurrency: CurrencyCode = charge?.currency ?? detailed?.currency ?? 'PHP'
  const needsCharged = detailed !== undefined && charge !== undefined && detailed.currency !== charge.currency
  const amountInput = typedAmount !== null && typedAmount.currency === chargedCurrency ? typedAmount.value : null
  // A pick that falls away (the entry is capped now, or the account left the list) is dropped with its checkbox, and a
  // figure typed in its currency is cleared when the entry's account charges another.
  const pickFellBack = pickInput !== null && pick === null && listing !== undefined && detailed !== undefined && source !== undefined
  useEffect(() => {
    if (!pickFellBack) return
    setPickInput(null)
    setMakeEntryInput(false)
    setTypedAmount((typed) => (typed !== null && typed.currency !== chargedCurrency ? null : typed))
  }, [pickFellBack, chargedCurrency])
  const needsReceived = destination !== undefined && destination.currency !== chargedCurrency
  const receivedCurrency: CurrencyCode = destination?.currency ?? chargedCurrency
  // A bill or an income varies: its amount is prefilled and editable. A foreign one asks for the charge instead.
  const isIncome = detailed?.entry_type === 'income'
  const editableAmount = (kind === 'bill' || isIncome) && !needsCharged
  const amountShown = markPaidAmountShown({ editableAmount, linked: selected?.linked, input: amountInput, usual: detailed?.amount })
  // A pending bill or income starts blank and keeps its recorded amount unless a figure is typed.
  const sendsAmount = markPaidSendsAmount({ needsCharged, editableAmount, linked: selected?.linked, edited: markPaidAmountEdited({ linked: selected?.linked, input: amountInput }) })
  const showsAmount = needsCharged || editableAmount

  const defaultDay = selected && today ? defaultMarkPaidDay({ kind, occurrenceDate: selected.occurrence_date, effectiveDate: selected.effective_date, today }) : ''
  const day = dayInput ?? defaultDay
  // A card installment is dated on its occurrence; another day may land it on another statement.
  const card = source?.account_type === 'credit' ? source : undefined
  const cycleWarning =
    kind === 'installment' && card && selected && day && !sameStatementCycle(card, effectiveDay(selected.occurrence_date, selected.effective_date), day)
      ? `This day falls on the statement closing ${formatEntryDate(statementCycleClose(card, day) ?? day)}, not the one closing ${formatEntryDate(statementCycleClose(card, effectiveDay(selected.occurrence_date, selected.effective_date)) ?? selected.occurrence_date)} that this installment belongs to.`
      : null

  const skippedSummary = selected && listing ? skippedBefore(listing, occurrences, selected) : null
  const skipped = skippedSummary ? skippedNotice(skippedSummary.count, skippedSummary.dates) : null

  // The range the server reports over the whole walk, not just the listed (truncated) part.
  const dueRange = listing ? postAllDueRange(listing, occurrences) : null
  const showPostAll =
    listing !== undefined &&
    detailed !== undefined &&
    source !== undefined &&
    chosen === undefined &&
    canPostAllDue({
      kind: listing.kind,
      capped: listing.capped,
      sameCurrency: detailed.currency === source.currency,
      due_unposted: listing.due_unposted,
    })

  const ambiguous = selected?.linked === 'ambiguous'
  const loadError = occurrencesError && !(include && 'status' in occurrencesError && occurrencesError.status === 422)
    ? apiErrorMessage(occurrencesError) || "Couldn't load this entry's occurrences."
    : entryLookup.error
      ? apiErrorMessage(entryLookup.error) || "Couldn't load this entry."
      : sourceLookup.error || destinationLookup.error
        ? apiErrorMessage(sourceLookup.error ?? destinationLookup.error) || "Couldn't load this entry's accounts."
        : null
  const entryRefetched = useFreshAnswer(entryLookup, entry !== undefined || restore === undefined)
  const occurrencesRefetched = useFreshAnswer(occurrencesQuery, restore === undefined)
  const accountsRefetched = useFreshAnswer(accountsQuery, restore === undefined)
  const restoreReady =
    listing !== undefined && detailed !== undefined && !accountsLoading && !accountsPending && entryRefetched && occurrencesRefetched && accountsRefetched
  const loading =
    (occurrencesQuery.isFetching && !listing) ||
    (detailed === undefined && !entryLookup.error) ||
    accountsLoading ||
    accountsPending ||
    (!restored && !loadError)
  useEffect(() => {
    if (restored || !restore || !restoreReady) return
    const currencies = new Map<number, CurrencyCode>(payAccounts.map((a) => [a.id, a.currency]))
    if (source) currencies.set(source.id, source.currency)
    const result = restoreMarkPaidDraft({
      draft: restore.draft,
      occurrences,
      offeredAccountIds: payAccounts.map((a) => a.id),
      entryAccountId: sourceId,
      currencies,
    })
    setSelectedInput(result.occurrenceDate)
    setDayInput(result.day)
    // A restored figure is in the draft's charge currency (a draft saved before Pay from: the entry account's).
    setTypedAmount(result.amount === null ? null : { value: result.amount, currency: restore.draft.charge_currency ?? chargedCurrency })
    setPickInput(result.pick)
    setMakeEntryInput(result.makeEntryAccount)
    // No occurrence of the draft survived: the normal default occurrence applies.
    if (result.occurrenceDate === null) setRequested(null)
    setRestored(true)
  }, [restored, restore, restoreReady, payAccounts, occurrences, source, sourceId, chargedCurrency])

  const canSubmit = !loading && !loadError && selected !== null && !ambiguous && !busy

  // Each button is a recurring action; the row's kind and type decide which ones, and the opener's goes first.
  const actionRow = { kind, entry_type: detailed?.entry_type ?? null, can_mark_paid: true }
  const primaryAction = action ?? defaultRecurringAction(actionRow)
  const entryOffers = recurringActionsFor(actionRow, { linked: selected?.linked })
  // Another account follows its own Charged rule: only a credit card offers it, next to the entry's own action.
  const offered: RecurringAction[] =
    chosen === undefined
      ? entryOffers
      : chosen.account_type === 'credit'
        ? entryOffers.includes('charged')
          ? entryOffers
          : [...entryOffers, 'charged']
        : entryOffers.filter((a) => a !== 'charged')
  const actions: RecurringAction[] =
    loading || offered.length === 0
      ? [primaryAction]
      : [...offered].sort((a, b) => Number(b === primaryAction) - Number(a === primaryAction))

  const handleSubmit = async (submitted: RecurringAction) => {
    if (!selected) return
    if (!day) {
      setError('Choose the date')
      return
    }
    const dateError = recordDateError(day)
    if (dateError) {
      setError(dateError)
      return
    }
    const payFrom = { shown: payShown, pick, makeEntryAccount, entryAccountId: sourceId }
    const data: BudgetEntryMaterializeInput = {
      occurrence_date: markPaidWireDate(selected.occurrence_date),
      transaction_date: markPaidWireDate(day),
      ...payFromRequestFields(payFrom),
    }
    if (submitted === 'charged') data.is_posted = false
    if (sendsAmount) {
      const amount = parseFloat(amountShown)
      if (!(amount > 0)) {
        setError(`Enter the amount ${isIncome && !needsCharged ? 'received' : 'charged'} in ${chargedCurrency}`)
        return
      }
      data.amount = amount
    }
    if (needsReceived) {
      const amount = parseFloat(received)
      if (!(amount > 0)) {
        setError(`Enter the amount received in ${receivedCurrency}`)
        return
      }
      data.received_amount = amount
    }
    setError(null)
    if (background) {
      const draft: MarkPaidDraft = buildMarkPaidDraft({
        entryId, name, occurrenceDate: selected.occurrence_date, action: submitted, day: dayInput, amount: amountInput, received, chargeCurrency: chargedCurrency, payFrom,
      })
      dispatch(outboxActions.enqueued(dueAction(DUE_ENTRY_FORM, entryId, `Recording "${name}"…`, name, `budget-entries/${entryId}/materialize`, draft, data)))
      onClose()
      return
    }
    setSubmittingAction(submitted)
    try {
      await materialize({ id: entryId, data }).unwrap()
      onPaid?.()
      onClose()
    } catch (caught) {
      // The API's reason ("Record the oldest unrecorded month first", ...) stays in the dialog.
      setError(apiErrorMessage(caught) || 'Could not record the entry. Please try again.')
    }
  }

  const handlePostAll = async () => {
    setError(null)
    if (background) {
      const draft: MarkPaidDraft = buildMarkPaidDraft({
        entryId, name, occurrenceDate: null, action: action ?? null, day: dayInput, amount: amountInput, received, chargeCurrency: chargedCurrency,
        payFrom: { shown: false, pick: null, makeEntryAccount: false, entryAccountId: sourceId },
      })
      dispatch(outboxActions.enqueued(dueAction(DUE_ENTRY_FORM, entryId, `Posting "${name}"…`, name, `budget-entries/${entryId}/materialize-due`, draft)))
      onClose()
      return
    }
    try {
      await materializeDue(entryId).unwrap()
      onPaid?.()
      onClose()
    } catch (caught) {
      setError(apiErrorMessage(caught) || 'Could not post the due occurrences. Please try again.')
    }
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[60] overflow-y-auto bg-scrim/60 px-4 py-6"
      onClick={onClose}
      data-testid="mark-paid-overlay"
    >
      <div className="flex min-h-full items-center justify-center">
        <div
          ref={dialogRef}
          className="w-full max-w-md border border-line bg-surface p-5 sm:p-6 space-y-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          data-testid="mark-paid-dialog"
          onClick={(event) => event.stopPropagation()}
          onKeyDown={trapTab}
        >
          <OverlayHostContext.Provider value={overlayHost.value}>
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 id={titleId} className="text-lg font-semibold text-ink">{recurringDialogTitle(name, actionRow)}</h2>
            </div>
            <Button variant="secondary" ref={closeRef} onClick={onClose}>
              Close
            </Button>
          </div>

          {loading && !loadError && (
            <p className="text-sm text-muted" role="status" data-testid="mark-paid-loading">Loading occurrences…</p>
          )}
          {loadError && (
            <p className="text-sm text-warn" role="alert" data-testid="mark-paid-load-error">{loadError}</p>
          )}

          {!loading && !loadError && listing && (
            <>
              {occurrences.length === 0 ? (
                <p className="text-sm text-muted" data-testid="mark-paid-none">{noOccurrenceReason(detailed)}</p>
              ) : (
                <div>
                  <label className="label" htmlFor={`${titleId}-occurrence`}>Occurrence</label>
                  <select
                    id={`${titleId}-occurrence`}
                    value={selected?.occurrence_date ?? ''}
                    onChange={(e) => {
                      setSelectedInput(e.target.value)
                      // A linked occurrence hides Pay from: the pick and the checkbox are dropped, not just unsent.
                      if (occurrences.find((o) => o.occurrence_date === e.target.value)?.linked !== null) {
                        setPickInput(null)
                        setMakeEntryInput(false)
                      }
                      setDayInput(null)
                      // A figure typed for one occurrence is not another's: each starts from its own default.
                      setTypedAmount(null)
                      setReceived('')
                      setError(null)
                    }}
                    disabled={listing.capped && occurrences.length === 1}
                    className="select-field focus-ring"
                    data-testid="mark-paid-occurrence"
                  >
                    {items.map((item) =>
                      item.type === 'gap' ? (
                        <option key={item.key} value="" disabled>
                          … {item.count} more …
                        </option>
                      ) : (
                        <option key={item.occurrence.occurrence_date} value={item.occurrence.occurrence_date}>
                          {occurrenceLabel(item.occurrence, today)}
                        </option>
                      ),
                    )}
                  </select>
                  {listing.capped && (
                    <p className="mt-1 text-xs text-muted" data-testid="mark-paid-capped-note">
                      An installment is recorded oldest month first.
                    </p>
                  )}
                  {selected?.linked === 'pending' && (
                    <p className="mt-1 text-xs text-muted" data-testid="mark-paid-linked">
                      A pending transaction stands for this occurrence; it will be posted.
                    </p>
                  )}
                  {selected?.linked === 'posted' && (
                    <p className="mt-1 text-xs text-muted" data-testid="mark-paid-linked">
                      This occurrence is already recorded; marking it paid moves the schedule on.
                    </p>
                  )}
                  {ambiguous && (
                    <p className="mt-1 text-xs text-warn" role="alert" data-testid="mark-paid-linked">
                      More than one transaction is linked to this occurrence. Resolve them on the{' '}
                      <Link to="/transactions" className="underline underline-offset-2 focus-ring">Transactions page</Link>.
                    </p>
                  )}
                </div>
              )}

              {skipped && (
                <p className="text-sm text-warn" data-testid="mark-paid-skipped">{skipped}. They stay unrecorded.</p>
              )}

              {selected && payShown && source && (
                <div>
                  <label className="label" id={`${titleId}-from-label`} htmlFor={`${titleId}-from`}>Pay from</label>
                  <AccountSelect
                    id={`${titleId}-from`}
                    groups={payGroups}
                    value={chosen?.id ?? source.id}
                    onChange={(id) => {
                      if (typeof id !== 'number') return
                      const next = id === source.id ? null : id
                      const nextCurrency = (next === null ? source : payAccounts.find((a) => a.id === next))?.currency
                      // A figure typed in one currency is not another's.
                      if (nextCurrency !== undefined && nextCurrency !== chargedCurrency) setTypedAmount(null)
                      setPickInput(next)
                      if (next === null) setMakeEntryInput(false)
                      setError(null)
                    }}
                    label="Pay from"
                    labelledBy={`${titleId}-from-label`}
                    testId="mark-paid-pay-from"
                  />
                  <p className="mt-1 text-xs text-muted" data-testid="mark-paid-pay-from-note">
                    {chosen === undefined
                      ? "The entry's account. Pick another for this payment only."
                      : makeEntryAccount
                        ? `${name} pays from ${chosen.name} from now on.`
                        : `This payment only: ${name} stays on ${source.name}.`}
                  </p>
                  {chosen !== undefined && (
                    <label className="mt-2 flex items-start gap-2 text-sm text-ink cursor-pointer">
                      <input
                        type="checkbox"
                        className="mt-0.5 h-5 w-5 border-line text-ink focus-ring"
                        checked={makeEntryAccount}
                        onChange={(e) => {
                          setMakeEntryInput(e.target.checked)
                          setError(null)
                        }}
                        data-testid="mark-paid-make-entry-account"
                      />
                      <span>Also pay future occurrences from this account</span>
                    </label>
                  )}
                </div>
              )}

              {selected && (
                <div>
                  <label className="label" htmlFor={`${titleId}-day`}>{recurringDateLabel(primaryAction)}</label>
                  <input
                    id={`${titleId}-day`}
                    type="date"
                    value={day}
                    onChange={(e) => {
                      setDayInput(e.target.value)
                      setError(null)
                    }}
                    min={RECORD_DATE_MIN}
                    max={recordDateMax()}
                    className="input-field focus-ring"
                    data-testid="mark-paid-date"
                  />
                  {cycleWarning && (
                    <p className="mt-1 text-xs text-warn" data-testid="mark-paid-cycle-warning">{cycleWarning}</p>
                  )}
                </div>
              )}

              {selected && showsAmount && (
                <div>
                  <label className="label" htmlFor={`${titleId}-amount`}>
                    {needsCharged
                      ? `Amount charged (${chargedCurrency})`
                      : isIncome
                        ? `Amount received (${chargedCurrency})`
                        : `Amount (${chargedCurrency})`}
                  </label>
                  <div className="relative">
                    <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-muted text-sm">{getCurrencySymbol(chargedCurrency)}</span>
                    <input
                      id={`${titleId}-amount`}
                      type="number"
                      step="0.01"
                      min="0"
                      value={amountShown}
                      onChange={(e) => {
                        setTypedAmount({ value: e.target.value, currency: chargedCurrency })
                        setError(null)
                      }}
                      className="input-field pl-7 focus-ring"
                      placeholder={editableAmount && selected.linked === 'pending' ? PENDING_AMOUNT_HINT : '0.00'}
                      data-testid="mark-paid-amount"
                    />
                  </div>
                  {editableAmount && (selected.linked === 'pending' || !isIncome) && (
                    <p className="mt-1 text-xs text-muted">
                      {selected.linked === 'pending' ? PENDING_AMOUNT_HINT : "Bills vary: enter this month's amount."}
                    </p>
                  )}
                </div>
              )}

              {selected && needsReceived && (
                <div>
                  <label className="label" htmlFor={`${titleId}-received`}>Amount received ({receivedCurrency})</label>
                  <div className="relative">
                    <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-muted text-sm">{getCurrencySymbol(receivedCurrency)}</span>
                    <input
                      id={`${titleId}-received`}
                      type="number"
                      step="0.01"
                      min="0"
                      value={received}
                      onChange={(e) => {
                        setReceived(e.target.value)
                        setError(null)
                      }}
                      className="input-field pl-7 focus-ring"
                      placeholder="0.00"
                      data-testid="mark-paid-received"
                    />
                  </div>
                </div>
              )}
            </>
          )}

          {error && <p className="text-sm text-danger" role="alert" data-testid="mark-paid-error">{error}</p>}

          <div className="flex flex-wrap gap-2">
            {actions.map((a, index) => (
              <Button
                key={a}
                variant={index === 0 ? 'primary' : 'secondary'}
                onClick={() => void handleSubmit(a)}
                disabled={!canSubmit}
                data-testid={a === 'charged' ? 'mark-paid-charged' : 'mark-paid-submit'}
              >
                {submitting && submittingAction === a ? 'Posting…' : RECURRING_ACTION_LABELS[a]}
              </Button>
            ))}
            {showPostAll && dueRange && (
              <Button
                variant="secondary"
                onClick={() => void handlePostAll()}
                disabled={busy}
                data-testid="mark-paid-post-all"
              >
                {postingAll
                  ? 'Posting…'
                  : `Post all ${listing.due_unposted} due (${formatEntryDate(dueRange.oldest)} – ${formatEntryDate(dueRange.latest)})`}
              </Button>
            )}
            <Button variant="quiet" onClick={onClose}>Cancel</Button>
          </div>
          <div ref={overlayHost.hostRef} className="contents" data-overlay-host="" />
          </OverlayHostContext.Provider>
        </div>
      </div>
    </div>,
    document.body,
  )
}
