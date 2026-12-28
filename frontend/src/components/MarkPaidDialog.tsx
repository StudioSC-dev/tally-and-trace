import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { Link } from '@tanstack/react-router'
import {
  amountsOwedOn,
  billVaries,
  canPostAllDue,
  confirmationFields,
  confirmedOccurrence,
  confirmLine,
  defaultMarkPaidDay,
  effectiveDay,
  entryAmountOn,
  entryDue,
  formatEntryDate,
  isForced,
  isDetailed,
  manilaToday,
  markPaidAmountEdited,
  markPaidAmountShown,
  markPaidRequestedOccurrence,
  markPaidSendsAmount,
  noOccurrenceReason,
  occurrenceForAmount,
  PENDING_AMOUNT_HINT,
  markPaidWireDate,
  accountPickerGroups,
  omittedRuns,
  payFromRequestFields,
  payFromShown,
  postAllDueRange,
  readDueChanged,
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
  shortDay,
  skippedBefore,
  skippedNotice,
  statementCycleClose,
} from '@tally-trace/shared'
import type {
  BudgetEntryMaterializeInput,
  DashboardDue,
  DueChanged,
  EntryDue,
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
import { useDueAtOpen } from '../hooks/useDueAtOpen'
import { useFreshAnswer } from '../hooks/useFreshAnswer'
import { ALREADY_PAID } from '../utils/paymentWords'
import { Button } from './Button'
import { Dialog } from './Dialog'
import { DialogHead } from './DialogHead'
import { LoadFailed } from './Kept'
import { OwedAmountPick, OwedNow } from './OwedNow'
import { AccountSelect } from './AccountSelect'
import { Select } from './Select'
import { buildMarkPaidDraft } from './markPaidDraft'
import { isLeftOverPress } from './doublePress'
import { asFigure, useUnsaved } from './unsaved'

type EditableEntry = FullBudgetEntry | SharedFullBudgetEntry

/** A refused save its form starts again from: what was typed, why, and what is owed when that had changed. */
export interface MarkPaidRestore {
  draft: MarkPaidDraft
  error: string
  changed?: DueChanged | null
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
  restore?: MarkPaidRestore
  /**
   * What the due list showed for the entry as the dialog opened, or `'read'` to read the list here (Plans' own list of
   * entries). Absent where no due list is shown: an entry that pays a card or a loan is then recorded unchecked.
   */
  due?: EntryDue | 'read'
  /** Opened to change the amount or the account: focus goes to the first of the two it has, once they are there. */
  focusAmount?: boolean
}

const NO_DUE_ROW: EntryDue = { dueMarker: null, held: [] }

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
 * offers Mark paid and income Mark received. A same-currency expense's or income's
 * amount is prefilled and editable, and a fixed one's is sent only when it was changed (STU-1020); a foreign one asks
 * for the amount charged instead. A held payment is asked for in the currency of its own account (STU-1023), and every
 * amount is sent with its currency. For a date that this person holds a payment for on another account the form says that
 * this adds a second one, and only then asks the server for it. A card expense offers Charged (one
 * pending card debit, the card balance does not move) and Posted; Charged is
 * hidden once the occurrence is already linked. A capped installment offers only its oldest
 * unrecorded month. "Post all N due" posts every due occurrence at once, for a
 * non-capped subscription or cash expense in its account's currency.
 * `transfer_fee` is never sent: a loan payment's split is the server's.
 *
 * What is recorded is confirmed (STU-993): the line under the occurrence says the day and the amount being paid, and the
 * request carries them, so the server refuses a payment of something that changed meanwhile. A refusal here starts the
 * form again from what was typed, with what is owed now above it, as Edit does after one in the background.
 */
export function MarkPaidDialog(props: Props) {
  const titleId = useId()
  const closeRef = useRef<HTMLButtonElement>(null)
  const [came] = useState(() => performance.now())
  // Each refusal in the open form starts another attempt, which reads everything afresh.
  const [refused, setRefused] = useState<{ attempt: number; restore: MarkPaidRestore } | null>(null)
  const { entry, restore, ...rest } = props
  const from = refused?.restore ?? restore
  // The form's own, which starts again under the same window after a refusal.
  const form = useRef<FormHolds>({ values: null, safe: false })
  const held = useUnsaved({
    get values() {
      return form.current.values
    },
    get safe() {
      return form.current.safe
    },
    onClose: props.onClose,
    refused: restore !== undefined,
  })
  return (
    <Dialog
      values={held}
      closesOutside
      initialFocus={closeRef}
      aria-labelledby={titleId}
      overlayTestId="mark-paid-overlay"
      data-testid="mark-paid-dialog"
    >
      <MarkPaidForm
        key={refused?.attempt ?? 0}
        {...rest}
        {...(entry && !refused ? { entry } : {})}
        {...(from ? { restore: from } : {})}
        titleId={titleId}
        came={came}
        closeRef={closeRef}
        holds={form}
        onCancel={held.close}
        inPlace={refused !== null}
        onRefused={(next) => setRefused((last) => ({ attempt: (last?.attempt ?? 0) + 1, restore: next }))}
      />
    </Dialog>
  )
}

/** While the form asks which occurrence is meant it stands on one that can still take the account picked. */
const standInFor = (occurrences: readonly EntryOccurrence[]): EntryOccurrence | null =>
  occurrences.find((o) => o.linked === null) ?? occurrences[0] ?? null

/** What the form would send, and whether that is sent or recorded. */
interface FormHolds {
  values: unknown
  safe: boolean
}

interface FormProps extends Props {
  titleId: string
  /** When the window opened. */
  came: number
  closeRef: RefObject<HTMLButtonElement | null>
  /** Where it says what it holds. */
  holds: RefObject<FormHolds>
  /** Close and Cancel. */
  onCancel: () => void
  /** Started again in the open dialog: the focus goes to what is owed now. */
  inPlace: boolean
  /** What is owed had changed: the form starts again from what it held. */
  onRefused: (restore: MarkPaidRestore) => void
}

function MarkPaidForm({ entryId, name, occurrenceDate, entry, action, onClose, onPaid, background = false, restore, due: givenDue, focusAmount = false, titleId, came, closeRef, holds, onCancel, inPlace, onRefused }: FormProps) {
  const dispatch = useDispatch<AppDispatch>()
  const changed = restore?.changed ?? null
  // A payment that was checked once is never sent again without the check.
  const wasChecked = restore?.draft.checked === true

  // The clicked occurrence is asked for explicitly; one the schedule no longer has (a 422) falls back to the plain list.
  // Opened on the entry's own next date, the first walked occurrence is asked for (an off-day semi-monthly date is not one).
  // After a refusal the refused one is, whatever the form was opened on, so a list cut short still has it.
  const refusedDay = restore?.draft.occurrenceDate ?? null
  const [requested, setRequested] = useState<string | null>(() => refusedDay ?? markPaidRequestedOccurrence(occurrenceDate, entry))
  const [include, setInclude] = useState<string | undefined>(requested ?? undefined)
  const occurrencesQuery = useGetEntryOccurrencesQuery(
    include ? { id: entryId, include } : { id: entryId },
    { refetchOnMountOrArgChange: true },
  )
  const occurrencesError = occurrencesQuery.error
  // The last one asked for that the schedule doesn't have.
  const [offSchedule, setOffSchedule] = useState<string | null>(null)
  useEffect(() => {
    if (include && occurrencesError && 'status' in occurrencesError && occurrencesError.status === 422) {
      setOffSchedule(include)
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
  // Which amount is being paid, when what is owed now has several on the occurrence's date.
  const [pickedOwed, setPickedOwed] = useState<number | null>(null)
  // Whose amount that is, when more than one occurrence on the date could cost it: the list asks, and what is chosen
  // there is what is paid, whatever amount is picked after it.
  const [askWhich, setAskWhich] = useState(false)
  const [choseOccurrence, setChoseOccurrence] = useState(false)
  // The occurrence it was for is not listed any more, after a refusal or under the open form: `askWhich`, over the
  // whole list. A form never goes on to another payment by itself.
  const [goneDay, setGoneDay] = useState<string | null>(null)
  const gone = goneDay !== null
  // The server had it recorded already, so it recorded nothing.
  const [alreadyPaid, setAlreadyPaid] = useState(false)

  const pickDue = useCallback((data: DashboardDue) => entryDue(data, entryId), [entryId])
  // After a refusal the list is read again, whatever the opener held.
  const { due, error: dueError, retry: rereadDue, retrying: rereadingDue } = useDueAtOpen({
    given: givenDue !== undefined && restore !== undefined ? 'read' : givenDue,
    afresh: restore !== undefined,
    pick: pickDue,
    none: NO_DUE_ROW,
  })

  const occurrences = useMemo(() => listing?.occurrences ?? [], [listing])
  const items = useMemo(() => selectItems(occurrences, listing?.omitted ?? 0), [occurrences, listing])
  const today = listing?.today ?? ''
  // The clicked occurrence when listed (a capped entry lists only its oldest month), else the first.
  const defaultSelected =
    occurrences.find((o) => o.occurrence_date === requested)?.occurrence_date ?? occurrences[0]?.occurrence_date ?? null
  const selected =
    occurrences.find((o) => o.occurrence_date === (selectedInput ?? defaultSelected)) ?? (gone ? standInFor(occurrences) : null)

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
  const bankBill = kind === 'cash' && detailed?.entry_type === 'expense'
  const varies = bankBill && billVaries({ kind, billing_kind: detailed.billing_kind })
  const isIncome = detailed?.entry_type === 'income'
  // A held payment is posted with the amount typed here, in the currency of the account it is on. One that the server says
  // nothing of, as an older server does, is taken to be on the entry's account, and the server checks it.
  const isHeld = selected?.linked === 'pending'
  const heldCurrency = isHeld ? selected.held_currency ?? undefined : undefined
  // Only the currency and the Charged offer read the chosen account; everything else reads the entry.
  const charge = heldCurrency ?? (chosen ?? source)?.currency
  const chargedCurrency: CurrencyCode = charge ?? detailed?.currency ?? 'PHP'
  // A bill that varies or an income is always asked for its amount.
  const asksAmount = isIncome || varies || kind === 'bill'
  // Otherwise the held payment of an entry in its account's currency is posted as it is, whatever currency that one is in.
  const keepsHeld = isHeld && !asksAmount && (source === undefined || detailed?.currency === source.currency)
  const needsCharged = detailed !== undefined && charge !== undefined && detailed.currency !== charge && !keepsHeld
  // An income that nothing is held for is asked what it was charged in another currency, as it always was.
  const isReceived = isIncome && (isHeld || !needsCharged)
  const amountInput = typedAmount !== null && typedAmount.currency === chargedCurrency ? typedAmount.value : null
  // A pick that falls away (the entry is capped now, or the account left the list) is dropped with its checkbox.
  const pickFellBack = pickInput !== null && pick === null && selected !== null && detailed !== undefined && source !== undefined
  useEffect(() => {
    if (!pickFellBack) return
    setPickInput(null)
    setMakeEntryInput(false)
  }, [pickFellBack])
  const needsReceived = destination !== undefined && destination.currency !== chargedCurrency
  const receivedCurrency: CurrencyCode = destination?.currency ?? chargedCurrency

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
    !varies &&
    !occurrences.some((o) => o.due && o.held_elsewhere) &&
    canPostAllDue({
      kind: listing.kind,
      capped: listing.capped,
      sameCurrency: detailed.currency === source.currency,
      due_unposted: listing.due_unposted,
    })

  // What the payment confirms: the occurrence's day and amount, and for one into a card or a loan the due list's marker.
  // Two are sent unchecked, as before: a payment into a debt the list has no marker for, and an occurrence that is
  // recorded already, which only moves the schedule on.
  const paysDebt = destination?.account_type === 'credit' || destination?.account_type === 'loan'
  const dueMarker = paysDebt ? due?.dueMarker ?? null : null
  const uncheckable = paysDebt && due !== null && dueMarker === null
  const onlyAdvances = selected?.linked === 'posted' && !wasChecked
  const shownOccurrence =
    selected !== null && detailed !== undefined && due !== null && !onlyAdvances && !uncheckable
      ? confirmedOccurrence({ entry: detailed, occurrence: selected, occurrences, held: due.held })
      : null
  // After a refusal over the entry itself the amount is the server's, not worked out here again.
  const owedAmounts = shownOccurrence !== null && changed?.source === 'budget_entry' ? amountsOwedOn(changed, shownOccurrence.dueDate) : []
  const mustPick = owedAmounts.length > 1 && pickedOwed === null
  const confirmed =
    shownOccurrence === null || mustPick || askWhich ? null : { ...shownOccurrence, amount: pickedOwed ?? owedAmounts[0] ?? shownOccurrence.amount }

  // A bill or an income varies: its amount is prefilled and editable. A foreign one asks for the charge instead. So is a
  // fixed bill's on a bank account while nothing stands for the date, which is then paid what it costs unless that is changed.
  const isFixed = bankBill && !varies && selected?.linked === null && source !== undefined && !needsCharged
  const editableAmount = (asksAmount || isFixed) && !needsCharged
  // On a bank account that is the amount of the date, so the last payment's own.
  const usual =
    bankBill && selected !== null
      ? confirmed?.amount ?? shownOccurrence?.amount ?? entryAmountOn(detailed, selected.occurrence_date)
      : detailed?.amount
  const amountShown = markPaidAmountShown({ editableAmount, linked: selected?.linked, input: amountInput, usual })
  // A pending bill or income starts blank and keeps its recorded amount unless a figure is typed.
  // A fixed bill's is the server's too, until it is another one.
  const typed = isFixed && amountInput !== null && amountInput.trim() !== '' && Number(amountInput) === usual ? null : amountInput
  const edited = markPaidAmountEdited({ linked: selected?.linked, input: typed })
  const sendsAmount = isFixed ? edited : markPaidSendsAmount({ needsCharged, editableAmount, linked: selected?.linked, edited })
  const showsAmount = needsCharged || editableAmount
  holds.current = {
    values: [askWhich ? null : selected?.occurrence_date, day, showsAmount ? asFigure(amountShown) : null, needsReceived ? received : null, pick, makeEntryAccount, pickedOwed],
    safe: busy || alreadyPaid,
  }

  /** Whether an occurrence is due on the day the picked amount is for. */
  const isOnDate = (occurrenceDate: string) =>
    occurrences.some((o) => o.occurrence_date === occurrenceDate && effectiveDay(o.occurrence_date, o.effective_date) === shownOccurrence?.dueDate)

  // Still on the schedule, so its request was answered: an installment lists its oldest month alone, now an older one.
  const olderFirst = gone && include === goneDay

  const ambiguous = selected?.linked === 'ambiguous'
  // This person holds a payment for the date on another account, which the schedule doesn't count (STU-1023). Only while
  // the form says so may it record a second one.
  const addsSecond = selected?.held_elsewhere === true && !askWhich
  // A reopened payment waits for the accounts as they are now, so it can't go on without them. Otherwise the entry's own
  // accounts are looked up one by one.
  const accountsError = restored ? undefined : accountsQuery.error
  const loadError = occurrencesError && !(include && 'status' in occurrencesError && occurrencesError.status === 422)
    ? apiErrorMessage(occurrencesError) || "Couldn't load this entry's occurrences."
    : entryLookup.error
      ? apiErrorMessage(entryLookup.error) || "Couldn't load this entry."
      : accountsError
        ? apiErrorMessage(accountsError) || "Couldn't load your accounts."
        : sourceLookup.error || destinationLookup.error
          ? apiErrorMessage(sourceLookup.error ?? destinationLookup.error) || "Couldn't load this entry's accounts."
          : paysDebt
            ? dueError
            : null
  const failedReads = [occurrencesQuery, entryLookup, sourceLookup, destinationLookup, ...(accountsError ? [accountsQuery] : [])].filter((q) => q.error !== undefined)
  const retryLoad = () => {
    for (const q of failedReads) void q.refetch()
    if (dueError !== null) rereadDue()
  }
  const retryingLoad = rereadingDue || failedReads.some((q) => q.isFetching)
  const entryRefetched = useFreshAnswer(entryLookup, entry !== undefined || restore === undefined)
  const occurrencesFresh = useFreshAnswer(occurrencesQuery, false)
  const occurrencesRefetched = restore === undefined || occurrencesFresh
  const accountsRefetched = useFreshAnswer(accountsQuery, restore === undefined)
  const restoreReady =
    listing !== undefined && detailed !== undefined && !accountsLoading && !accountsPending && entryRefetched && occurrencesRefetched && accountsRefetched && due !== null
  // A list from before, without the one asked for, is waited out: what the form shows first is what it is then for.
  const opensOnCached =
    restored && selectedInput === null && occurrences.length > 0 && !occurrencesFresh && !occurrences.some((o) => o.occurrence_date === requested)
  const loading =
    (occurrencesQuery.isFetching && !listing) ||
    opensOnCached ||
    (detailed === undefined && !entryLookup.error) ||
    accountsLoading ||
    accountsPending ||
    due === null ||
    (!restored && !loadError)
  useEffect(() => {
    if (restored || !restore || !restoreReady) return
    const currencies = new Map<number, CurrencyCode>(payAccounts.map((a) => [a.id, a.currency]))
    if (source) currencies.set(source.id, source.currency)
    // The refused occurrence is not listed. Its day may have moved, or someone else paid it, which the list doesn't say:
    // whatever the refusal was, what was typed waits for the person to say which one they are paying.
    const unlisted = refusedDay !== null && !occurrences.some((o) => o.occurrence_date === refusedDay)
    const asks = unlisted && occurrences.length > 0
    const result = restoreMarkPaidDraft({
      draft: unlisted ? { ...restore.draft, occurrenceDate: standInFor(occurrences)?.occurrence_date ?? null } : restore.draft,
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
    setAskWhich(asks)
    setGoneDay(asks ? refusedDay : null)
    setRestored(true)
  }, [restored, restore, refusedDay, restoreReady, payAccounts, occurrences, source, sourceId, chargedCurrency])

  // Nothing more can be sent: it is paid, nothing is owed, or what was checked can't be checked any more.
  const nothingOwed = changed !== null && changed.items.length === 0
  const onlyClose = alreadyPaid || nothingOwed || (wasChecked && uncheckable && !loading && !loadError)
  useEffect(() => {
    if (alreadyPaid) closeRef.current?.focus()
  }, [alreadyPaid, closeRef])

  // The occurrence shown is held, so a list read again under the open form can't put what was typed on another one.
  const heldDay = selectedInput
  useEffect(() => {
    if (restored && !loading && selected !== null && heldDay === null) setSelectedInput(selected.occurrence_date)
  }, [restored, loading, selected, heldDay])
  const lost =
    restored && !loading && !occurrencesQuery.isFetching && !busy && !onlyClose && !gone && heldDay !== null && occurrences.length > 0 && selected === null
  useEffect(() => {
    if (!lost) return
    // A list cut short may only lack it: it is asked for by name first.
    if (include !== heldDay && offSchedule !== heldDay) {
      setInclude(heldDay)
      return
    }
    setGoneDay(heldDay)
    setAskWhich(true)
    setPickedOwed(null)
  }, [lost, include, heldDay, offSchedule])

  const canSubmit = !loading && !loadError && selected !== null && !ambiguous && !busy

  const toFocus = useRef(focusAmount)
  const fieldsShown = !loading && !loadError && selected !== null
  // A figure is for the currency it was typed in. Once another one is asked for it is gone, and doesn't come back when that
  // changes back. It waits while the currency isn't known: during a read, after a failed one, and until the person has said
  // which date they are paying.
  const currencyKnown = fieldsShown && !askWhich && charge !== undefined
  useEffect(() => {
    if (currencyKnown && typedAmount !== null && typedAmount.currency !== chargedCurrency) setTypedAmount(null)
  }, [currencyKnown, typedAmount, chargedCurrency])
  useEffect(() => {
    if (!toFocus.current || !fieldsShown) return
    toFocus.current = false
    // Not when the person has gone on to something else meanwhile.
    if (document.activeElement !== closeRef.current) return
    const field = ['amount', 'from', 'day'].map((id) => document.getElementById(`${titleId}-${id}`)).find((el) => el !== null)
    field?.focus()
  }, [fieldsShown, closeRef, titleId])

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
    if (askWhich) {
      setError('Choose the occurrence you are paying')
      return
    }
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
    const checks = submitted !== 'charged' && shownOccurrence !== null
    if (submitted === 'charged') data.is_posted = false
    if (addsSecond) data.second_payment = true
    if (checks) {
      if (confirmed === null) {
        setError('Choose the amount you are paying')
        return
      }
      Object.assign(data, confirmationFields(confirmed, dueMarker))
    }
    if (sendsAmount) {
      const amount = parseFloat(amountShown)
      if (!(amount > 0)) {
        // In another currency the field asks for what was charged in it, and says which.
        setError(needsCharged ? `Enter the amount ${isReceived ? 'received' : 'charged'} in ${chargedCurrency}` : 'Enter an amount greater than zero.')
        return
      }
      data.amount = amount
      data.amount_currency = chargedCurrency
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
    const draft: MarkPaidDraft = buildMarkPaidDraft({
      entryId, name, occurrenceDate: selected.occurrence_date, action: submitted, day: dayInput, amount: typed, received, chargeCurrency: chargedCurrency, payFrom, checked: checks,
    })
    if (background) {
      dispatch(outboxActions.enqueued(dueAction(DUE_ENTRY_FORM, entryId, `Recording "${name}"…`, name, `budget-entries/${entryId}/materialize`, draft, data, { onlyAdvances })))
      onClose()
      return
    }
    setSubmittingAction(submitted)
    try {
      const { outcome } = await materialize({ id: entryId, data }).unwrap()
      onPaid?.()
      if (outcome === 'already_posted' && !onlyAdvances) setAlreadyPaid(true)
      else onClose()
    } catch (caught) {
      const owed = readDueChanged(caught)
      if (owed) {
        onRefused({ draft, error: owed.message, changed: owed })
        return
      }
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

  return (
    <>
      <DialogHead>
        <div>
          <h2 id={titleId} className="text-lg font-semibold text-ink">{recurringDialogTitle(name, actionRow)}</h2>
        </div>
        <Button variant="secondary" ref={closeRef} onClick={onCancel}>
          Close
        </Button>
      </DialogHead>

      {alreadyPaid && (
        <p className="text-sm font-semibold text-ink" role="status" data-testid="mark-paid-already">{ALREADY_PAID}</p>
      )}
      {changed && !alreadyPaid && <OwedNow changed={changed} today={manilaToday()} takesFocus={inPlace} />}

      {loading && !loadError && !onlyClose && (
        <p className="text-sm text-muted" role="status" data-testid="mark-paid-loading">Loading occurrences…</p>
      )}
      {loadError && !onlyClose && (
        <LoadFailed message={loadError} onRetry={retryLoad} retrying={retryingLoad} stays testId="mark-paid-load-error" />
      )}

      {!loading && !loadError && !onlyClose && listing && (
        <>
          {occurrences.length === 0 ? (
            <p className="text-sm text-muted" data-testid="mark-paid-none">{noOccurrenceReason(detailed)}</p>
          ) : (
            <div>
              <Select
                label="Occurrence"
                labelClassName="label"
                id={`${titleId}-occurrence`}
                value={askWhich ? '' : selected?.occurrence_date ?? ''}
                choices={[
                  ...(askWhich ? [{ value: '', label: 'Choose the one you are paying', disabled: true }] : []),
                  ...items.map((item) =>
                    item.type === 'gap'
                      ? { value: '', label: `… ${item.count} more …`, disabled: true }
                      : { value: item.occurrence.occurrence_date, label: occurrenceLabel(item.occurrence, today) },
                  ),
                ]}
                onChange={(picked) => {
                  setSelectedInput(picked)
                  setChoseOccurrence(true)
                  setAskWhich(false)
                  setGoneDay(null)
                  // A linked occurrence hides Pay from: the pick and the checkbox are dropped, not just unsent.
                  if (occurrences.find((o) => o.occurrence_date === picked)?.linked !== null) {
                    setPickInput(null)
                    setMakeEntryInput(false)
                  }
                  // The answer to which one is being paid: what was typed is for that one.
                  if (gone || (askWhich && isOnDate(picked))) {
                    if (gone) setPickedOwed(null)
                    setError(null)
                    return
                  }
                  setDayInput(null)
                  // A figure typed for one occurrence is not another's: each starts from its own default.
                  setTypedAmount(null)
                  setReceived('')
                  setPickedOwed(null)
                  setError(null)
                }}
                disabled={listing.capped && occurrences.length === 1 && !askWhich}
                className="select-field focus-ring"
                data-testid="mark-paid-occurrence"
              />
              {askWhich && (gone || shownOccurrence) && (
                <p className="mt-1 text-sm text-ink" role="status" data-testid="mark-paid-which">
                  {olderFirst
                    ? 'An older payment has to be recorded before the one you were making'
                    : gone || !shownOccurrence
                      ? 'The payment you were making is no longer listed'
                      : `More than one payment is due ${shortDay(shownOccurrence.dueDate, today)}`}. Choose the one you are paying.
                </p>
              )}
              {listing.capped && (
                <p className="mt-1 text-xs text-muted" data-testid="mark-paid-capped-note">
                  An installment is recorded oldest month first.
                </p>
              )}
              {selected?.linked === 'pending' && !askWhich && (
                <p className="mt-1 text-xs text-muted" data-testid="mark-paid-linked">
                  A pending transaction stands for this occurrence; it will be posted.
                </p>
              )}
              {selected?.linked === 'posted' && !gone && (
                <p className="mt-1 text-xs text-muted" data-testid="mark-paid-linked">
                  This occurrence is already recorded{onlyAdvances ? '; marking it paid moves the schedule on' : ''}.
                </p>
              )}
              {confirmed && detailed && actions.some((a) => a !== 'charged') && (
                <p className="mt-1 text-sm text-ink tabular-nums" data-testid="mark-paid-confirms">
                  {confirmLine(confirmed, detailed.currency, today)}
                </p>
              )}
              {ambiguous && !gone && (
                <p className="mt-1 text-xs text-warn" role="alert" data-testid="mark-paid-linked">
                  More than one transaction is linked to this occurrence. Resolve them on the{' '}
                  <Link to="/transactions" className="underline underline-offset-2 focus-ring">Activity page</Link>.
                </p>
              )}
            </div>
          )}

          {selected && detailed && owedAmounts.length > 1 && !gone && (
            <OwedAmountPick
              amounts={owedAmounts}
              value={pickedOwed}
              currency={detailed.currency}
              onChange={(amount) => {
                setPickedOwed(amount)
                const paid = choseOccurrence ? selected : occurrenceForAmount({ entry: detailed, occurrences, held: due?.held ?? [], chosen: selected, amount })
                if (paid) setSelectedInput(paid.occurrence_date)
                setAskWhich(paid === null)
                setError(null)
              }}
            />
          )}

          {addsSecond && (
            <p className="text-sm text-warn" role="status" data-testid="mark-paid-second">
              You already have a payment for this date on another account. It isn't posted yet. Recording this one adds a second.
            </p>
          )}

          {skipped && !gone && (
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
              {cycleWarning && !gone && (
                <p className="mt-1 text-xs text-warn" data-testid="mark-paid-cycle-warning">{cycleWarning}</p>
              )}
            </div>
          )}

          {selected && showsAmount && (
            <div>
              <label className="label" htmlFor={`${titleId}-amount`}>
                {`Amount ${isReceived ? 'received ' : needsCharged ? 'charged ' : ''}(${chargedCurrency})`}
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
              {editableAmount && !isFixed && (selected.linked === 'pending' || !isIncome) && (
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

      {error && !(onlyClose && (alreadyPaid || changed)) && (
        <p className="text-sm text-danger" role="alert" data-testid="mark-paid-error">{error}</p>
      )}

      {!onlyClose && (
        <div className="flex flex-wrap gap-2">
          {actions.map((a, index) => (
            <Button
              key={a}
              variant={index === 0 ? 'primary' : 'secondary'}
              onClick={() => {
                if (!isLeftOverPress(came)) void handleSubmit(a)
              }}
              disabled={!canSubmit && !(submitting && submittingAction === a)}
              pending={submitting && submittingAction === a}
              pendingLabel="Posting…"
              data-testid={a === 'charged' ? 'mark-paid-charged' : 'mark-paid-submit'}
            >
              {RECURRING_ACTION_LABELS[a]}
            </Button>
          ))}
          {showPostAll && dueRange && !changed && !gone && !(isFixed && edited) && (
            <Button
              variant="secondary"
              onClick={() => {
                if (!isLeftOverPress(came)) void handlePostAll()
              }}
              disabled={busy}
              data-testid="mark-paid-post-all"
            >
              {postingAll
                ? 'Posting…'
                : `Post all ${listing.due_unposted} due (${formatEntryDate(dueRange.oldest)} – ${formatEntryDate(dueRange.latest)})`}
            </Button>
          )}
          <Button variant="quiet" onClick={onCancel}>Cancel</Button>
        </div>
      )}
    </>
  )
}
