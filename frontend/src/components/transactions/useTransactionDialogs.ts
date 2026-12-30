import { useGetAccountsQuery, useGetCategoriesQuery, useGetBudgetEntriesQuery, useUpdateTransactionMutation, useFetchReceiptMutation, useUploadReceiptMutation, useGetTagsQuery, accountingApi } from '../../store/api'
import { useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback } from 'react'
import { useDispatch, useSelector, useStore } from 'react-redux'
import type {
  Account,
  Transaction,
  FullBudgetEntry,
  FullTransaction,
  RecordPermissions,
  SharedFullTransaction,
} from '../../store/api'
import { entryDay, DEFAULT_SETTLEMENT, canMakeRepeat, editFormProjectedAmount, repeatFieldControl, repeatingRefusal, repeatScheduleOf, scheduleRequest, schedulePreview, scheduleState, settlementControlState, formatEntryDate, isLimited, isOwnerFull, isSharedFull, localToday, manilaToday, tagOffered, postedCycleHint, postingDateField, postingDay, recordDateError, relativeEntryDay, toTotal, transactionDate, transactionDescription, transferAccountFields, withoutError } from '@tally-trace/shared'
import { AUTOFILL_FIELDS, accountPickerGroups, autofillForm, cleanFormForType } from '@tally-trace/shared'
import { cappedPaymentDays, centavosToAmount, deferredCloses, firstChargeLabel, installmentInput, installmentScheduleDraft, statementCloseDay, statementCycleClose, toWireWallTime } from '@tally-trace/shared'
import { HELD_PAYMENT_FORM, STALE_COPY, isStaleCopy, readDueChanged, withOpenedVersion } from '@tally-trace/shared'
import type { AutofillField, DescriptionSuggestion, TypeFits } from '@tally-trace/shared'
import type { BudgetEntryInput, FieldErrors, NewOutboxEntry, OutboxEntry, OutboxKind, OutboxRequest, RepeatingTransactionInput, ScheduleContext, ScheduleDraft, StatementCycleSettings, TransactionStatus } from '@tally-trace/shared'
import { apiErrorMessage, apiErrorStatus } from '../../utils/apiError'
import { onlyReceiptChanged, readLatestToOpen, readLatestTransaction } from '../../utils/latestRead'
import { outcomeOf, useEntrySave } from './useEntrySave'
import type { SaveButton } from './useEntrySave'
import { heldReturn, onlyCloseLeft, readHeldPayment } from './heldPayment'
import type { HeldReturn } from './heldPayment'
import { amountField, amountsOnAccount, amountsOncePosted, plannedAbroad } from './entryAmount'
import { anyOrder, asFigure, useUnsaved } from '../unsaved'
import { useConfirm } from '../../hooks/useConfirm'
import { useLatestRef } from '../../hooks/useRequestGeneration'
import { useAuth } from '../../contexts/AuthContext'
import { currentSessionGeneration } from '../../store/baseQuery'
import type { AppDispatch, RootState } from '../../store'
import { newOutboxId, outboxActions } from '../../store/outbox'
import { INSTALLMENT_PLAN_FORM, INSTALLMENT_PLAN_TAGS, isNewEntry, TRANSACTION_TAGS, transactionDelete } from '../../store/outboxForms'
import type { HeldPaymentDraft } from '../../store/outboxForms'
import { formatCurrency, CurrencyCode, CURRENCY_CONFIGS } from '../../utils/currency'
import type { ScheduleFieldKey } from '../RecurringScheduleFields'
import type { RepeatErrorKey } from './RepeatSection'
import type { InstallmentDeferral, InstallmentPreview } from './InstallmentSection'
import type { InstallmentField } from './installmentField'
import type { RecentEntry, RecentUsable } from './recentEntries'
import { useRecentPicks } from '../../hooks/useRecentPicks'
import { tagIdsIfChanged, tagIdsOf } from '../../utils/tags'
import { keepsRetainedActual } from '../../utils/retainedActual'

/** A save that starts a bill, or takes its payment off: the bill may be due again, which a repeated save isn't told (STU-1043). */
const BILL_TAGS = [...TRANSACTION_TAGS, 'BudgetEntry']

// An unposted row is Pending once its day has come and Planned before; see `transactionStatus`.
export const STATUS_LABELS: Record<TransactionStatus, string> = { posted: 'Posted', pending: 'Pending', planned: 'Planned' }

export const TRANSACTION_TYPE_LABELS: Record<Transaction['transaction_type'], string> = {
  credit: 'Income',
  debit: 'Expense',
  transfer: 'Transfer',
}

type CategoryKind = 'income' | 'expense' | 'transfer'

// Each transaction type has a natural category kind: income for credit,
// expense for debit, and transfer (savings/investment contributions, card
// payments) for transfer. The picker only offers categories that match.
const TYPE_TO_KIND: Record<Transaction['transaction_type'], CategoryKind> = {
  credit: 'income',
  debit: 'expense',
  transfer: 'transfer',
}

// Tolerate categories created before `kind` existed by falling back to is_expense.
const categoryKind = (category: { kind?: CategoryKind; is_expense?: boolean }): CategoryKind =>
  category.kind ?? (category.is_expense === false ? 'income' : 'expense')

// A loan payment stores its principal as the amount and its interest as the fee;
// the form and the posting flow work with the whole payment, in whole cents.
const toPrincipal = (total: number, interest?: number | null) =>
  Math.round((total - (interest ?? 0)) * 100) / 100

// A transaction the caller sees in full or shared-full (never Limited): the only
// shapes that carry the fields an edit form, a posting or a loan check reads.
type DetailedTransaction = FullTransaction | SharedFullTransaction

// Whether the stored row is already a transfer into the account (an edit of it
// is never split by the server, see routers/transactions.py).
const paysLoan = (transaction: DetailedTransaction | null, accountId: number | undefined) =>
  transaction !== null &&
  accountId !== undefined &&
  transaction.transaction_type === 'transfer' &&
  transaction.transfer_to_account_id === accountId

// Whether a row is a loan payment: `loan` / `not_loan`, `pending` while its
// destination is being looked up, `unavailable` when that lookup found nothing.
export type LoanPaymentStatus = 'loan' | 'not_loan' | 'pending' | 'unavailable'

// Editing, posting or reverting a row waits until it is classified; a row whose destination can't be found is read-only.
export const lockedBy = (status: LoanPaymentStatus): boolean => status === 'pending' || status === 'unavailable'

const NO_PERMISSIONS: RecordPermissions = {
  can_edit: false,
  can_delete: false,
  can_post: false,
  can_revert: false,
  can_tag: false,
}

export const DESTINATION_UNAVAILABLE =
  "This transfer's destination account can't be found, so it is read-only here."

// The transaction form's inline field errors (STU-410). The dates keep their own
// `dateErrors` (STU-404); every other checked field is keyed here.
const TRANSACTION_FIELDS = [
  'description',
  'account_id',
  'transfer_to_account_id',
  'projected_amount',
  'received_amount',
  'transfer_fee',
  'amount',
] as const
export type TransactionField = (typeof TRANSACTION_FIELDS)[number]
const isTransactionField = (key: string | undefined): key is TransactionField =>
  (TRANSACTION_FIELDS as readonly string[]).includes(key ?? '')
export const fieldErrorId = (key: TransactionField) => `transaction-${key}-error`
const withoutErrors = (errors: FieldErrors<TransactionField>, keys: TransactionField[]) =>
  keys.reduce((rest, key) => withoutError(rest, key), errors)

// Repeat in Add Transaction (STU-584): the schedule the new recurring entry takes. Its first
// occurrence is the transaction's own date, so the draft holds no date.
type RepeatDraft = Omit<ScheduleDraft, 'next_occurrence'>
const createRepeatDraft = (): RepeatDraft => ({
  cadence: 'monthly',
  day: { kind: 'same_as_date' },
  end_mode: 'indefinite',
  end_date: undefined,
  max_occurrences: undefined,
  kind_choice: 'automatic',
  bank_kind: 'other',
  settlement: DEFAULT_SETTLEMENT,
})
const REPEAT_FIELD_KEYS: readonly string[] = ['day', 'day_of_month', 'end_date', 'max_occurrences'] satisfies ScheduleFieldKey[]
const isRepeatField = (key: string | undefined): key is ScheduleFieldKey => REPEAT_FIELD_KEYS.includes(key ?? '')
// Focuses a field: an open compact picker's search box; else a chip group's selected chip,
// else its first (an open picker's toggle comes first in the DOM, so it is passed over while
// there is a chip); a button group's first.
const focusField = (field: HTMLElement | null) => {
  const target =
    field?.getAttribute('role') === 'group'
      ? field.querySelector<HTMLElement>('[data-picker-panel] input[data-picker-search]') ??
        field.querySelector<HTMLElement>('button[data-selected="true"]') ??
        field.querySelector<HTMLElement>('button:not([data-picker-toggle])') ??
        field.querySelector<HTMLElement>('button')
      : field
  target?.focus()
}

/** Whether a field is inside More options while that is closed (STU-996). */
const outOfSight = (field: HTMLElement | null): boolean => field !== null && field.closest('[data-more-options][hidden]') !== null

const REPEAT_CARD_TRANSFER = "A recurring transfer can't be paid into or funded from a credit card"
// An API from before POST /transactions/repeating answers 405 during a deploy (its
// /transactions/{id} routes take no POST), or a bare 404 "Not Found" with no such route. A
// 404 with any other detail ("Account not found") is a refusal, shown on the form's line.
export const REPEAT_UNAVAILABLE = "Repeat isn't available right now; the app may be updating. Try again, or turn Repeat off to save it once."
// The same for Edit's "Make this repeat" (POST /transactions/{id}/repeat, STU-585).
export const REPEAT_EDIT_UNAVAILABLE = "Repeat isn't available right now; the app may be updating. Try again, or turn Make this repeat off to save your changes."

type TransactionFormState = {
  account_id: number
  category_id?: number
  allocation_id?: number
  budget_entry_id?: number
  amount?: number
  currency: CurrencyCode
  projected_amount?: number
  projected_currency?: CurrencyCode
  original_amount?: number
  original_currency?: CurrencyCode
  exchange_rate?: number
  // A transfer between currencies: what the destination received, in its own currency.
  received_amount?: number
  // Undefined while the field is blank: a payment into a loan then leaves the
  // principal/interest split to the server.
  transfer_fee?: number
  description: string
  transaction_type: Transaction['transaction_type']
  transaction_date: string
  posting_date?: string
  is_posted: boolean
  transfer_from_account_id?: number
  transfer_to_account_id?: number
  // The tags picked in the form; an edit sends them only when they changed.
  tag_ids: number[]
}

type PostingFigures = { amount: string; received: string; postedOn: string }
const NO_FIGURES: PostingFigures = { amount: '', received: '', postedOn: '' }

type PostingFormState = {
  visible: boolean
  amount: string
  error: string | null
  projectedAmount: number | null
  projectedCurrency: CurrencyCode
  accountCurrency: CurrencyCode
  needsConversion: boolean
  // A transfer into another currency also needs what the destination received.
  needsReceived: boolean
  destinationCurrency: CurrencyCode
  received: string
  // The caller may post but not edit (the owner resolving a creator's record): the only
  // figure sent is the one the row needs, beside `is_posted`.
  statusOnly: boolean
  // The day it posted (YYYY-MM-DD), asked for unless the caller may only post.
  postedOn: string
  /** What was in its fields as it opened. */
  opened: PostingFigures
  dateError: string | null
}

/** A transaction save as the outbox keeps it for Edit (STU-605): the form as the user left it. */
type TransactionDraft = {
  formData: TransactionFormState
  repeatOn: boolean
  repeatDraft: RepeatDraft
  /** Installment from a total (STU-631): on, with the total and months as typed. */
  installment?: InstallmentDraft
  editing: DetailedTransaction | null
  postedTouched: boolean
  /**
   * Whether the posting date was edited by hand (STU-836): an untouched one follows the transaction date. A draft
   * kept by an earlier build has none and is treated as edited, so its posting date stays as restored.
   */
  postingDateTouched?: boolean
  /**
   * Whether the planned amount's currency was picked by hand (STU-996): until then a new entry's is the account's. A
   * draft kept by an earlier build has none and is treated as picked, so its currency stays as restored.
   */
  currencyPicked?: boolean
  /** The account page the form was opened on (STU-894); absent for the Transactions page's. */
  openerAccountId?: number
}

/**
 * The Installment option as typed: the total and months are kept as text, as entered. Buy now,
 * pay later (STU-805) is `deferred`, with the chosen first-charge close (`YYYY-MM-DD`); a draft
 * saved before it has neither.
 */
type InstallmentDraft = {
  on: boolean
  total: string
  months: string
  deferred?: boolean
  firstCharge?: string | null
  basis?: DeferBasis | null
}
/**
 * What a Buy now, pay later choice was worked out from: the card, purchase day and currency the
 * user had, the card's statement cycle then (its close day is the plan's anchor) and the closes
 * offered. It is kept while those inputs stay as they were, so a background refresh of the card
 * neither moves the chosen close nor swaps the anchor the server checks (STU-805 AC6, AC14).
 */
type DeferBasis = {
  accountId: number
  purchaseDay: string
  currency: Account['currency']
  cycle: StatementCycleSettings
  choices: string[]
}
const createInstallmentDraft = (): InstallmentDraft => ({ on: false, total: '', months: '', deferred: false, firstCharge: null, basis: null })
/** Why Buy now, pay later is off and disabled: every close it could offer has passed or is out of range. */
const NO_FIRST_CHARGE = 'No first-charge dates are available for this purchase.'
/** Each section's own switch, which has the focus when the section says why a save was refused. */
const INSTALLMENT_SWITCH = '[data-testid="installment-toggle"] input'
const REPEAT_SWITCH = '[data-testid="repeat-toggle"] input'
const INSTALLMENT_UNAVAILABLE = "Installments aren't available right now; the app may be updating. Try again in a moment."

const emptyPostingForm = (currency: CurrencyCode): PostingFormState => ({
  visible: false,
  amount: '',
  error: null,
  projectedAmount: null,
  projectedCurrency: currency,
  accountCurrency: currency,
  needsConversion: false,
  needsReceived: false,
  destinationCurrency: currency,
  received: '',
  statusOnly: false,
  postedOn: '',
  opened: NO_FIGURES,
  dateError: null,
})

/**
 * What the page that opens the transaction dialogs supplies. The page keeps its own account lookups (a transfer's
 * destination may not be in the accounts list), its own day and its recent picks, which its filters share.
 */
export type TransactionDialogsOptions = {
  /** The Manila day lists are decided on: the installment's first-charge choices follow it. */
  partitionDay: string
  /** The viewer's local day: the action modal's relative dates and status. */
  today: string
  /** The form pickers' recent accounts and categories, written once a save succeeds. */
  recentAccounts: RecentPicks
  recentCategories: RecentPicks
  /** Whether a row is a loan payment; `pending` or `unavailable` locks editing, posting and reverting it. */
  loanPaymentStatus: (transaction: Transaction) => LoanPaymentStatus
  /** Asks for a transfer's destination when the accounts list lacks it, so the row can be classified. */
  lookUpDestination: (transaction: Transaction) => void
  /** Destinations looked up by id (null: not found), for the posting form's received currency. */
  resolvedDestinations: Record<number, Account | null>
  /** A row's labels as its list shows them: the action modal's amount, transfer ends and recurring entry. */
  getTransactionMeta: (transaction: Transaction) => TransactionDialogMeta
  /** A change made outside the save outbox (Mark as not posted): the opener refreshes what it lists. */
  onChanged: () => void
  /** Called once no dialog is open any more. */
  onClose?: () => void
  /** Called with the outbox client id once the form has queued a save. */
  onSaved?: (clientId: string) => void
  /**
   * The outbox form a transaction save is queued under, and whose toast Edit this opener reopens the form for
   * (`transaction`, the Transactions page's, by default).
   */
  saveForm?: string
  /**
   * The account page that opened the dialogs (STU-894), kept on each draft it saves, so the toast's Edit returns to
   * that page and only that page's opener reopens it. Undefined on the Transactions page.
   */
  openerAccountId?: number
  /**
   * Whether the page shows the dialogs now (true by default). A refused save's Edit waits for it: an account page that
   * is loading, failed to load or is no longer shared shows no form, so the draft stays in the outbox, with its Edit.
   */
  formShown?: boolean
  /**
   * The app's own opener, for new entries (STU-990): it answers Edit on what `isNewEntry` says is one, and nothing
   * else. Every other opener answers for its own changes.
   */
  newEntries?: boolean
  /**
   * Plans (STU-993): what is posted here has an outbox form of its own, is sent with the marker of the due-list row it
   * was opened from, and its message's Edit and Load the latest open the action dialog here. Every other opener leaves
   * those alone, and this one answers nothing else.
   */
  heldPayments?: boolean
  /** Another opener's form took the place of what was open here: `onClose` is not called. */
  onReplaced?: () => void
}

type RecentPicks = ReturnType<typeof useRecentPicks>

/** What the form held when it was sent. */
interface SentForm {
  formData: TransactionFormState
  repeatOn: boolean
  repeatDraft: RepeatDraft
  installment: InstallmentDraft
}

/** What of it a save sends: a closed Repeat or Installment, an end that isn't chosen and the card's cycle are not. */
const entryValues = ({ formData, repeatOn, repeatDraft, installment }: SentForm) => ({
  ...formData,
  tag_ids: anyOrder(formData.tag_ids),
  repeat: repeatOn
    ? {
        ...repeatDraft,
        end_date: repeatDraft.end_mode === 'on_date' ? repeatDraft.end_date : null,
        max_occurrences: repeatDraft.end_mode === 'after_occurrences' ? repeatDraft.max_occurrences : null,
      }
    : null,
  installment: installment.on ? { ...installment, basis: null } : null,
})

/** Whether two values of the form, all plain data, hold the same. */
const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b)

/** A typed total as a number, or undefined while it is blank or not one. */
function toFigure(typed: string): number | undefined {
  const plain = typed.trim().replace(/,/g, '')
  const figure = Number(plain)
  return plain === '' || Number.isNaN(figure) ? undefined : figure
}

/** What the form needs of a refused save to show why. */
const refusalOf = (entry: OutboxEntry) => ({
  error: entry.error?.raw,
  repeat: entry.kind === 'repeat',
  plan: entry.form === INSTALLMENT_PLAN_FORM,
  superseded: entry.error?.superseded === true,
})

/** Puts away what each opener on screen has open. What a toast reopens in one takes the place of what another shows. */
const openers = new Set<() => void>()

/** What the action modal reads of a row's list labels (`getTransactionMeta`). */
export type TransactionDialogMeta = {
  amountLabel: string
  amountClass: string
  sourceLabel: string
  destinationLabel: string
  transferFeeLabel: string | null
  categoryName: string | null
  projectedLabel: string | null
  budgetEntry: FullBudgetEntry | undefined
}

/**
 * The Transaction actions modal and the Add/Edit transaction form, as one opener's state: which is open and for
 * which row, the form's fields, errors, Repeat and Installment, the receipt, the posting form, and every save, which
 * goes through the save outbox (STU-605). Open a row with `openTransaction` (the form when it can be edited, else the
 * actions modal), `openActionModal` or `handleEdit`, a new entry with `openNew`, and render `TransactionActionsModal`
 * and `TransactionFormModal` with what this returns.
 */
export function useTransactionDialogs(options: TransactionDialogsOptions) {
  const {
    partitionDay,
    today,
    recentAccounts,
    recentCategories,
    loanPaymentStatus,
    lookUpDestination,
    resolvedDestinations,
    getTransactionMeta,
    saveForm = 'transaction',
    openerAccountId,
    formShown = true,
    newEntries = false,
    heldPayments = false,
  } = options
  const onChangedRef = useLatestRef(options.onChanged)
  const onCloseRef = useLatestRef(options.onClose)
  const onSavedRef = useLatestRef(options.onSaved)
  const onReplacedRef = useLatestRef(options.onReplaced)
  const { user, isAuthenticated } = useAuth()
  const fallbackCurrency = (user?.default_currency as CurrencyCode) || 'PHP'
  // The same reads as the page that opens the dialogs (one cache entry each, so no second request).
  const { data: accountsData, isLoading: isAccountsLoading, refetch: refetchAccounts } = useGetAccountsQuery(
    { is_active: true, limit: 100, forSelector: true },
    { skip: !isAuthenticated }
  )
  const { data: categoriesData, isLoading: isCategoriesLoading } = useGetCategoriesQuery({ is_active: true }, { skip: !isAuthenticated })
  const { data: budgetEntriesData, isFetching: budgetEntriesLoading } = useGetBudgetEntriesQuery({ is_active: true, limit: 200 }, { skip: !isAuthenticated })
  const accounts = useMemo(() => accountsData?.items ?? [], [accountsData])
  const categories = useMemo(() => categoriesData ?? [], [categoriesData])
  const outbox = useSelector((state: RootState) => state.outbox)

  // A posted entry's posting date starts at its transaction date (STU-836), unless the caller names one (an Edit
  // passes the stored day, or none).
  const createInitialFormState = (overrides: Partial<TransactionFormState> = {}): TransactionFormState => {
    const state: TransactionFormState = {
      account_id: 0,
      category_id: undefined,
      allocation_id: undefined,
      budget_entry_id: undefined,
      amount: undefined,
      currency: fallbackCurrency,
      projected_amount: undefined,
      projected_currency: fallbackCurrency,
      original_amount: undefined,
      original_currency: undefined,
      exchange_rate: undefined,
      received_amount: undefined,
      transfer_fee: undefined,
      description: '',
      transaction_type: 'debit',
      transaction_date: localToday(),
      posting_date: undefined,
      is_posted: true,
      transfer_from_account_id: undefined,
      transfer_to_account_id: undefined,
      tag_ids: [],
      ...overrides,
    }
    return 'posting_date' in overrides || !state.is_posted ? state : { ...state, posting_date: state.transaction_date }
  }

  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false)
  const [editingTransaction, setEditingTransaction] = useState<DetailedTransaction | null>(null)
  const [isActionModalOpen, setIsActionModalOpen] = useState(false)
  const [actionTransaction, setActionTransaction] = useState<Transaction | null>(null)
  const [fetchReceipt, { isLoading: isReceiptLoading }] = useFetchReceiptMutation()
  const [receipt, setReceipt] = useState<{ url: string; type: string; transactionId: number } | null>(null)
  const [receiptError, setReceiptError] = useState<string | null>(null)
  // Uploading a receipt from the action modal: the chosen file, a refusal, and the
  // input's key (bumped to clear it after an upload).
  const [uploadReceipt, { isLoading: isReceiptUploading }] = useUploadReceiptMutation()
  const [receiptFile, setReceiptFile] = useState<File | null>(null)
  const [receiptUploadError, setReceiptUploadError] = useState<string | null>(null)
  const [receiptUploaded, setReceiptUploaded] = useState(false)
  const [receiptInputKey, setReceiptInputKey] = useState(0)
  // True once the user changes the date or the posted box in this dialog session. The
  // future-date note waits for it, so Edit never shows it for a row as loaded.
  const [postedTouched, setPostedTouched] = useState(false)
  // True once the user edits or clears the posting date (STU-836). Until then a posted entry's posting date follows
  // its transaction date. Ticking "Mark as posted" sets it to the transaction date and starts following again.
  const [postingDateTouched, setPostingDateTouched] = useState(false)
  // True once the user picks the planned amount's currency. Until then a new entry's is its account's (STU-996).
  const [currencyPicked, setCurrencyPicked] = useState(false)
  const [dateErrors, setDateErrors] = useState<{ transaction_date?: string | undefined; posting_date?: string | undefined }>({})
  const transactionDateInput = useRef<HTMLInputElement>(null)
  const postingDateInput = useRef<HTMLInputElement>(null)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<TransactionField>>({})
  // A failed action from the action modal (mark not posted, a status-only post) shows here.
  const [actionError, setActionError] = useState<string | null>(null)
  // Mark as not posted from an outdated dialog (STU-973): the warning shows with Load the latest, off while it reads.
  const [actionOutdated, setActionOutdated] = useState(false)
  const [actionLoadingLatest, setActionLoadingLatest] = useState(false)
  // The marker of the due-list row the action modal was opened from. It is kept as it was then: a payment says what the
  // person was looking at.
  const dueMarker = useRef<string | null>(null)
  // The action modal is open for a held payment that came back.
  const [heldBack, setHeldBack] = useState<HeldReturn | null>(null)
  // Names the action modal's current opening: an answer that lands after it closed changes nothing.
  const actionOpening = useRef(0)
  const askConfirm = useConfirm()

  const [formError, setFormError] = useState<string | null>(null)
  // Repeat (Add, and Edit's "Make this repeat"): the toggle, its schedule, its fields' errors, a refusal the section
  // shows on its own line, and an API that does not have the endpoint yet (Retry).
  const [repeatOn, setRepeatOn] = useState(false)
  const [repeatDraft, setRepeatDraft] = useState<RepeatDraft>(createRepeatDraft)
  const [repeatErrors, setRepeatErrors] = useState<FieldErrors<RepeatErrorKey>>({})
  const [repeatError, setRepeatError] = useState<string | null>(null)
  const [repeatUnavailable, setRepeatUnavailable] = useState(false)
  // Installment from a total (Add only, an expense on a credit card, STU-631): the toggle, the
  // total and months as typed, their errors and a refusal shown on the section's own line.
  const [installment, setInstallment] = useState<InstallmentDraft>(createInstallmentDraft)
  const [installmentErrors, setInstallmentErrors] = useState<Partial<Record<InstallmentField, string>>>({})
  const [installmentError, setInstallmentError] = useState<string | null>(null)
  // An empty form that was asked for, not a refused entry opened again: recent entries are offered in it (STU-996).
  const [openedNew, setOpenedNew] = useState(false)
  // True while the future-date confirmation (STU-836) is open: the form is frozen at what was submitted, so a late
  // description autofill is dropped instead of changing it behind the dialog, and nothing else submits.
  const confirmingDate = useRef(false)
  // Names the form's current opening: an answer to that question which comes after the form has gone is not this form's.
  const opening = useRef(0)
  useEffect(() => () => void (opening.current += 1), [])
  // A save is queued in the save outbox (STU-605), and the form answers for it until the reply or for 400 ms (STU-1004).
  const entrySave = useEntrySave({
    close: () => closeForm(),
    clear: () => clearSent(),
    changedSince: () => changedSinceSent(),
    // As the toast's Edit shows a refusal, but over what is still in the form.
    onRefused: (entry) => {
      setNotice(null)
      setPendingRefusal(refusalOf(entry))
    },
    onRefusedAfterChange: () => {
      setNotice(null)
      setReopened(false)
      if (sent.current !== null) heldEntry.restart(entryValues(sent.current))
    },
  })
  // What the form held at the last Save, to tell what has been changed since.
  const sent = useRef<SentForm | null>(null)
  // The form holds a refused save that its toast gave back (STU-998).
  const [reopened, setReopened] = useState(false)
  const dispatch = useDispatch<AppDispatch>()
  const store = useStore<RootState>()
  // Read from the store itself: a second press can come before the first one's render.
  const rowIsLocked = (id: number) => store.getState().outbox.lockedRows.includes(id)
  // The line that follows the last "Save and add another", for as long as the form is open.
  const [notice, setNotice] = useState<{ id: string; name: string } | null>(null)
  const noticeOutcome = useSelector((state: RootState) => (notice === null ? 'gone' : outcomeOf(state, notice.id)))
  // `selector`: a refused save's field, focused once its form has reopened (the toast's Edit).
  const [focusRequest, setFocusRequest] = useState<{ n: number; to: 'submitter' | { selector: string } | { field: HTMLElement } } | null>(null)
  const focusSeq = useRef(0)
  const focusHandled = useRef(0)
  // The submit button the current attempt was made with.
  const submitterRef = useRef<HTMLElement | null>(null)
  // A refused save reopened by the toast's Edit: its error is shown once the form has rendered.
  const [pendingRefusal, setPendingRefusal] = useState<ReturnType<typeof refusalOf> | null>(null)
  // A refused plan reopened by Edit fetches the card's close settings again: until they are
  // applied, neither the buttons nor Enter submit (the stale anchor would be sent again). The ref
  // names the refresh in flight (0: none); a reset form drops it.
  const [deferRefreshing, setDeferRefreshing] = useState(false)
  const deferRefresh = useRef(0)
  const deferRefreshSeq = useRef(0)
  const transactionForm = useRef<HTMLFormElement>(null)
  // More options (STU-996). Closed, what it holds is only out of sight, so the browser still checks it.
  const [moreOpen, setMoreOpen] = useState(false)
  // The controls the browser flagged in one submit attempt, in tree order.
  const invalidControls = useRef<Array<HTMLInputElement | HTMLTextAreaElement>>([])
  const receiptFor = useRef<number | null>(null)
  // The object URL is owned here, not by `receipt` state, so one accepted
  // before its state commits is still revoked.
  const receiptUrl = useRef<string | null>(null)
  const releaseReceiptUrl = useCallback(() => {
    if (receiptUrl.current) URL.revokeObjectURL(receiptUrl.current)
    receiptUrl.current = null
  }, [])
  /** The file that is being uploaded, or was. */
  const receiptSent = useRef<File | null>(null)
  // A result that lands after the page unmounts must find no pending request.
  useEffect(() => () => {
    receiptFor.current = null
    releaseReceiptUrl()
  }, [releaseReceiptUrl])
  const [postingFormState, setPostingFormState] = useState<PostingFormState>(emptyPostingForm(fallbackCurrency))

  // What the action modal holds that can be lost (STU-998): what was changed in its posting form, and a receipt that was
  // chosen and not sent. A payment that came back is nowhere else.
  const heldDetails = useUnsaved({
    get values() {
      const { visible, opened, amount, received, postedOn } = postingFormState
      const figures = (one: PostingFigures) => ({ ...one, amount: asFigure(one.amount), received: asFigure(one.received) })
      const posting = visible && !same(figures({ amount, received, postedOn }), figures(opened)) ? { amount, received, postedOn } : null
      const unsent = receiptFile === receiptSent.current ? null : receiptFile
      return { posting, receipt: unsent && [unsent.name, unsent.size] }
    },
    from: { posting: null, receipt: null },
    onClose: () => closeActionModal(),
    onLeave: () => putAway.current(),
    refused: heldBack !== null && heldBack.error !== null,
  })
  const resetPostingFormState = useCallback(() => {
    setPostingFormState(emptyPostingForm(fallbackCurrency))
  }, [fallbackCurrency])

  const [formData, setFormData] = useState<TransactionFormState>(() => createInitialFormState())
  // What the form holds that can be lost (STU-998). While it stays open for a save, that is what isn't in what was sent.
  const heldEntry = useUnsaved({
    values: entryValues({ formData, repeatOn, repeatDraft, installment }),
    onClose: () => closeForm(),
    onLeave: () => putAway.current(),
    get sent() {
      return entrySave.save?.stays && sent.current !== null ? entryValues(sent.current) : undefined
    },
    safe: entrySave.save !== null && !entrySave.save.stays,
    refused: reopened,
  })
  // Description autofill (STU-626): the fields the user changed in this form, which autofill
  // never overwrites, and a key the Description field drops its suggestions on. Both reset with
  // the form, and on "Save and add another".
  const changedFields = useRef<Set<AutofillField>>(new Set())
  const markChanged = (...fields: AutofillField[]) => {
    for (const field of fields) changedFields.current.add(field)
  }
  const [autofillResetKey, setAutofillResetKey] = useState(0)
  const pendingSuggestion = useRef<DescriptionSuggestion | null>(null)
  const resetAutofill = () => {
    pendingSuggestion.current = null
    changedFields.current = new Set()
    setAutofillResetKey((n) => n + 1)
  }
  const currencyOptions = useMemo(() => Object.keys(CURRENCY_CONFIGS) as CurrencyCode[], [])

  const [updateTransaction] = useUpdateTransactionMutation()

  // The form's account pickers offer only accounts the caller may add transactions to
  // (a viewer's shared account can be read and filtered by, never written to).
  const writableAccounts = useMemo(
    () => accounts.filter((account) => account.permissions.can_add_transactions),
    [accounts]
  )

  // The form's account dropdowns, grouped by account type.
  const writableAccountGroups = useMemo(() => accountPickerGroups(writableAccounts), [writableAccounts])

  // Only the caller's own entries can be linked to a transaction: a shared or limited
  // entry belongs to someone else, whose category and allocation the caller can't use.
  const budgetEntries = useMemo(() => (budgetEntriesData?.items ?? []).filter(isOwnerFull), [budgetEntriesData])

  // The picks each queued save will record as recent once it succeeds, by client id. A refused
  // or discarded save records nothing.
  const recentsOnSave = useRef(
    new Map<string, { accounts: Array<number | null | undefined>; categories: Array<number | null | undefined> | null }>(),
  )
  const pushRecentAccounts = recentAccounts.push
  const pushRecentCategories = recentCategories.push
  useEffect(() => {
    const waiting = recentsOnSave.current
    if (waiting.size === 0) return
    for (const completion of outbox.completions) {
      const picks = waiting.get(completion.clientId)
      if (!picks) continue
      waiting.delete(completion.clientId)
      pushRecentAccounts(picks.accounts)
      if (picks.categories) pushRecentCategories(picks.categories)
    }
    // A save discarded from its toast settles without a completion.
    const queued = new Set(outbox.entries.map((entry) => entry.clientId))
    for (const clientId of waiting.keys()) {
      if (!queued.has(clientId)) waiting.delete(clientId)
    }
  }, [outbox.completions, outbox.entries, pushRecentAccounts, pushRecentCategories])

  useEffect(() => {
    if (!isActionModalOpen) {
      resetPostingFormState()
    }
  }, [isActionModalOpen, resetPostingFormState])

  const transferDestinationOptions = useMemo(
    () =>
      writableAccounts.filter(
        (account) =>
          account.id !== (formData.transfer_from_account_id ?? formData.account_id) && account.id !== 0
      ),
    [writableAccounts, formData.account_id, formData.transfer_from_account_id]
  )
  const transferDestinationGroups = useMemo(() => accountPickerGroups(transferDestinationOptions), [transferDestinationOptions])

  const matchingBudgetEntries = useMemo(() => {
    if (formData.transaction_type === 'transfer') {
      return []
    }
    const targetType = formData.transaction_type === 'credit' ? 'income' : 'expense'
    return budgetEntries.filter((entry) => entry.is_active && entry.entry_type === targetType)
  }, [budgetEntries, formData.transaction_type])

  const selectedBudgetEntry = formData.budget_entry_id
    ? budgetEntries.find((entry) => entry.id === formData.budget_entry_id)
    : undefined

  // What the form shows none of, and the person's own stored row has: a save says so with a null, since a key left out
  // keeps what is stored (STU-1030). A transfer has no Recurring entry field, so its stored link is left alone.
  const storedOwn = editingTransaction && isOwnerFull(editingTransaction) ? editingTransaction : null
  const categoryTakenOff = !!storedOwn?.category_id && formData.category_id === undefined
  const linkTakenOff = !!storedOwn?.budget_entry_id && formData.budget_entry_id === undefined && formData.transaction_type !== 'transfer'
  const unlinked = linkTakenOff ? budgetEntries.find((entry) => entry.id === storedOwn?.budget_entry_id) : undefined
  const unlinkNote = !linkTakenOff
    ? null
    : !unlinked
      ? 'Once saved, this is no longer linked to its recurring entry.'
      : `Once saved, this no longer counts as ${unlinked.entry_type === 'income' ? 'income from' : 'a payment for'} ${unlinked.name}.`

  // Only offer categories whose kind matches the current type; a transfer now
  // gets its own (savings/investment/contribution) categories.
  const categoryKindForType = TYPE_TO_KIND[formData.transaction_type]
  const visibleCategories = useMemo(
    () => categories.filter((category) => categoryKind(category) === categoryKindForType),
    [categories, categoryKindForType]
  )

  // What a recent entry can be filled in with now (STU-996).
  const recentUsable = useMemo<RecentUsable>(
    () => ({
      accounts: new Map(writableAccounts.map((account) => [account.id, account.currency])),
      categories: new Set(categories.filter((category) => categoryKind(category) === 'expense').map((category) => category.id)),
    }),
    [writableAccounts, categories],
  )

  const selectedFormAccount = useMemo(
    () => accounts.find((account) => account.id === formData.account_id),
    [accounts, formData.account_id]
  )
  // A posted day that puts a card row on another statement than its own day says so; saving is never blocked.
  const editFormHint =
    selectedFormAccount?.account_type === 'credit' && formData.is_posted && formData.transaction_date && formData.posting_date
      ? postedCycleHint(selectedFormAccount, formData.transaction_date, formData.posting_date)
      : null
  const postingFormRow = actionTransaction && !isLimited(actionTransaction) ? actionTransaction : null
  const postingFormCard = accounts.find((account) => account.id === postingFormRow?.account_id)
  const postingFormHint =
    postingFormRow && postingFormCard?.account_type === 'credit' && postingFormState.postedOn
      ? postedCycleHint(postingFormCard, postingFormRow.transaction_date, postingFormState.postedOn)
      : null
  const destinationFormAccount = useMemo(
    () => accounts.find((account) => account.id === formData.transfer_to_account_id),
    [accounts, formData.transfer_to_account_id]
  )

  // Repeat: the entry this transaction would start, read through the recurring form's rules
  // with the transaction's date fixed as its first occurrence (scheduleDraft.ts).
  const repeatTransferTo = formData.transaction_type === 'transfer' ? formData.transfer_to_account_id : undefined
  const repeatBlockedReason =
    formData.transaction_type === 'transfer' &&
    (selectedFormAccount?.account_type === 'credit' || destinationFormAccount?.account_type === 'credit')
      ? REPEAT_CARD_TRANSFER
      : null
  // A blocked pair turns Repeat off for good: picking a pair Repeat can use again leaves it off.
  if (repeatOn && repeatBlockedReason !== null) setRepeatOn(false)
  // Edit offers it only on the owner's own unlinked, non-transfer row (STU-585): the stored row
  // decides, so picking "None" in the link select of a linked row does not reveal it.
  const offerRepeat = !editingTransaction || canMakeRepeat(editingTransaction, formData.transaction_type)
  const repeatActive = repeatOn && offerRepeat && repeatBlockedReason === null
  const repeatSchedule: ScheduleDraft = { ...repeatDraft, next_occurrence: `${formData.transaction_date}T00:00` }
  const repeatContext: ScheduleContext = {
    stored: null,
    entryType: formData.transaction_type === 'credit' ? 'income' : 'expense',
    transferToAccountId: repeatTransferTo,
    account: selectedFormAccount,
    accountId: formData.account_id,
    dateFixed: true,
  }
  const repeatState = scheduleState(repeatSchedule, repeatContext)
  const repeatPreview = repeatActive ? schedulePreview(repeatSchedule, repeatContext) : null
  // The entry's currency is the transaction's face: a posted row's account currency unless a
  // foreign projected figure was typed, else the projected currency (as the save sends it).
  const repeatAccountCurrency = selectedFormAccount?.currency ?? fallbackCurrency
  const repeatFaceCurrency =
    formData.is_posted &&
    (editingTransaction
      ? !((formData.projected_amount ?? 0) > 0)
      : plannedAbroad(formData.projected_amount, formData.projected_currency, repeatAccountCurrency) === undefined)
      ? repeatAccountCurrency
      : formData.projected_currency ?? repeatAccountCurrency
  const repeatSettlement = settlementControlState({
    entryType: repeatContext.entryType,
    transferToAccountId: repeatTransferTo,
    account: selectedFormAccount,
    currency: repeatFaceCurrency,
    isActive: true,
  })
  const changeRepeat = (update: (prev: ScheduleDraft) => ScheduleDraft) => {
    setRepeatErrors({})
    setRepeatError(null)
    setRepeatDraft((prev) => {
      // The date stays the transaction's: only the schedule is kept.
      const next: RepeatDraft & Partial<Pick<ScheduleDraft, 'next_occurrence'>> = update({
        ...prev,
        next_occurrence: `${formData.transaction_date}T00:00`,
      })
      delete next.next_occurrence
      return next
    })
  }
  // Installment from a total: an expense on a credit card, in Add only. It is the same card
  // installment Repeat starts, with the first payment as this transaction (STU-658: the last
  // payment absorbs the rounding difference).
  const offerInstallment =
    !editingTransaction && formData.transaction_type === 'debit' && selectedFormAccount?.account_type === 'credit'
  const installmentActive = installment.on && offerInstallment
  // The currency the save sends the payments in: the account's when posted (the amount
  // field is hidden, so no projected figure is sent), else the Currency select's.
  const installmentCurrency = formData.is_posted ? repeatAccountCurrency : formData.projected_currency ?? repeatAccountCurrency
  const installmentInputState = installmentActive ? installmentInput(installment.total, installment.months) : null
  // Buy now, pay later (STU-805): on a card with a statement cycle, for a total in the card's
  // currency, the first charge can land on one of the closes after the purchase's own. Only
  // the plan is saved then. The choices follow the purchase date, the card and the currency.
  // A choice keeps the card settings it was made with (`DeferBasis`) until the user edits the
  // purchase date, card, currency or toggle; only then are the choices worked out from the
  // card as fetched now.
  const freshDeferCard =
    installmentActive && selectedFormAccount && statementCloseDay(selectedFormAccount) !== null && installmentCurrency === selectedFormAccount.currency
      ? selectedFormAccount
      : null
  const freshDeferBasis: DeferBasis | null = freshDeferCard
    ? {
        accountId: freshDeferCard.id,
        purchaseDay: formData.transaction_date,
        currency: freshDeferCard.currency,
        cycle: {
          billing_cycle_start: freshDeferCard.billing_cycle_start,
          statement_closes: freshDeferCard.statement_closes,
          due_date: freshDeferCard.due_date,
          days_until_due_date: freshDeferCard.days_until_due_date,
        },
        choices: deferredCloses(freshDeferCard, formData.transaction_date, partitionDay),
      }
    : null
  const storedBasis = installment.basis ?? null
  const keptDeferBasis =
    storedBasis &&
    installmentActive &&
    selectedFormAccount?.id === storedBasis.accountId &&
    formData.transaction_date === storedBasis.purchaseDay &&
    installmentCurrency === storedBasis.currency
      ? storedBasis
      : null
  if (installment.deferred ? keptDeferBasis === null : storedBasis !== null && keptDeferBasis === null) {
    // The inputs the choice was made from changed (or a refused draft's settings were dropped):
    // the choices are the card's as fetched now. Hidden or disabled, the choice is cleared (a save
    // is then today's); a close no longer offered gives way to the earliest one.
    const fresh = freshDeferBasis
    if (installment.deferred && fresh && fresh.choices.length > 0) {
      setInstallment((prev) => ({
        ...prev,
        basis: fresh,
        firstCharge: fresh.choices.includes(prev.firstCharge ?? '') ? prev.firstCharge : fresh.choices[0],
      }))
    } else {
      setInstallment((prev) => ({ ...prev, deferred: false, firstCharge: null, basis: null }))
    }
  }
  const deferBasis = keptDeferBasis ?? freshDeferBasis
  const deferChoices = deferBasis?.choices ?? []
  const deferUsable = deferChoices.length > 0
  if (installment.deferred && keptDeferBasis && deferUsable && !deferChoices.includes(installment.firstCharge ?? '')) {
    setInstallment((prev) => ({ ...prev, firstCharge: deferChoices[0] }))
  }
  const firstCharge =
    installment.deferred && keptDeferBasis && deferUsable
      ? deferChoices.includes(installment.firstCharge ?? '') ? (installment.firstCharge as string) : deferChoices[0]
      : null
  const installmentDeferral: InstallmentDeferral | null = deferBasis
    ? {
        on: firstCharge !== null,
        disabledReason: deferUsable ? null : NO_FIRST_CHARGE,
        choices: deferChoices.map((day) => ({ day, label: firstChargeLabel(day, partitionDay) })),
        selected: firstCharge,
        onToggle: (on) =>
          changeInstallment(
            on && deferBasis.choices.length > 0
              ? { deferred: true, firstCharge: deferBasis.choices[0], basis: deferBasis }
              : { deferred: false, firstCharge: null, basis: null },
          ),
        onSelect: (day) => changeInstallment({ firstCharge: day }),
      }
    : null
  const installmentPreview: InstallmentPreview | null = (() => {
    if (!installmentInputState?.ok) return null
    const { split } = installmentInputState
    // A deferred plan's payments start on the chosen close; otherwise this transaction is the first.
    const draft = installmentScheduleDraft(`${firstCharge ?? formData.transaction_date}T00:00`, split.months)
    // A deferred plan is shown on the card's cycle the choice was made with, as it is saved.
    const context: ScheduleContext =
      firstCharge !== null && keptDeferBasis && selectedFormAccount
        ? { ...repeatContext, account: { ...selectedFormAccount, ...keptDeferBasis.cycle } }
        : repeatContext
    const days = cappedPaymentDays(draft, context)
    if (!days || days.length !== split.months) return null
    return {
      first: formatCurrency(centavosToAmount(split.first), installmentCurrency),
      monthly: formatCurrency(centavosToAmount(split.monthly), installmentCurrency),
      last: split.months > 1 && split.last !== split.monthly ? formatCurrency(centavosToAmount(split.last), installmentCurrency) : null,
      months: split.months,
      days,
      onClose: scheduleState(draft, context).chargedOnClose,
      deferred: firstCharge !== null,
    }
  })()
  const changeInstallment = (update: Partial<InstallmentDraft>) => {
    if (entrySave.isLocked()) return
    setInstallmentErrors({})
    setInstallmentError(null)
    setInstallment((prev) => ({ ...prev, ...update }))
  }
  // The amount box, as typed. It holds the purchase total while Installment is on (STU-656), which is the same number
  // as the amount it stands for, so whichever of the two shows next shows that number (STU-996).
  const typeAmount = (typed: string) => {
    const field = amountField(formData.is_posted)
    if (installment.on) changeInstallment({ total: typed })
    setFormData((prev) => ({ ...prev, [field]: toFigure(typed) }))
    setFieldErrors((prev) => withoutError(prev, field))
  }
  const totalOf = (amount: number | undefined): string => (amount === undefined ? '' : String(amount))
  const toggleInstallment = (on: boolean) => {
    changeInstallment({ on, total: on ? totalOf(formData[amountField(formData.is_posted)]) : '' })
    if (on) {
      // One new entry at a time, and a transaction that starts its own entry links to no other.
      setRepeatOn(false)
      setFormData((prev) => ({ ...prev, budget_entry_id: undefined }))
    }
  }
  const resetInstallment = () => {
    setInstallment(createInstallmentDraft())
    setInstallmentErrors({})
    setInstallmentError(null)
  }
  const toggleRepeat = (on: boolean) => {
    if (on) changeInstallment({ on: false, total: '' })
    setRepeatOn(on)
    setRepeatErrors({})
    setRepeatError(null)
    setRepeatUnavailable(false)
    // A transaction that starts its own entry links to no other.
    if (on) setFormData((prev) => ({ ...prev, budget_entry_id: undefined }))
  }
  const resetRepeat = () => {
    setRepeatOn(false)
    setRepeatDraft(createRepeatDraft())
    setRepeatErrors({})
    setRepeatError(null)
    setRepeatUnavailable(false)
  }

  const isLoanPayment = (transaction: Transaction) => loanPaymentStatus(transaction) === 'loan'
  // Editing, posting or reverting a row waits until it is classified; a row
  // whose destination can't be found is read-only.
  const actionLoanStatus: LoanPaymentStatus = actionTransaction
    ? loanPaymentStatus(actionTransaction)
    : 'not_loan'
  // The row is being changed outside the queue (Mark as not posted, a receipt upload): every action waits for it.
  const actionBusy = actionTransaction !== null && outbox.lockedRows.includes(actionTransaction.id)
  // The row whose Mark as not posted is out: its button says so, not one that only waits for a receipt.
  const [revertingId, setRevertingId] = useState<number | null>(null)
  const actionReverting = actionBusy && revertingId === actionTransaction.id
  const actionLocked = lockedBy(actionLoanStatus) || actionBusy || (heldBack !== null && heldBack.phase !== 'ready')
  const actionOnlyClose = heldBack !== null && onlyCloseLeft(heldBack)
  // Every control follows the row's server-computed flags, never its view kind.
  const actionPermissions = actionTransaction?.permissions ?? NO_PERMISSIONS

  useEffect(() => {
    for (const transaction of [actionTransaction, editingTransaction]) {
      if (transaction) {
        lookUpDestination(transaction)
      }
    }
  }, [actionTransaction, editingTransaction, lookUpDestination])

  // The fee once `account` is picked as the destination of the form's transfer.
  const destinationTransferFee = (account: Account, fee: number | undefined) => {
    // Back to the row's stored destination: its stored fee again.
    if (paysLoan(editingTransaction, account.id)) {
      return editingTransaction?.transfer_fee ?? 0
    }
    // Newly paying a loan: the fee becomes the interest, left blank so the
    // server splits the amount at the loan's rate.
    if (account.account_type === 'loan') {
      return undefined
    }
    // A legacy (unmarked) loan payment moved to a non-loan account: the amount
    // stays the whole payment and nothing else leaves the source.
    if (
      editingTransaction !== null &&
      !editingTransaction.loan_payment_kind &&
      isLoanPayment(editingTransaction)
    ) {
      return 0
    }
    return fee
  }

  // A transfer into a loan is a loan payment: its fee is the interest. The
  // stored destination of the row being edited is classified like the row.
  const transferIntoLoan =
    formData.transaction_type === 'transfer' &&
    (destinationFormAccount?.account_type === 'loan' ||
      (editingTransaction !== null &&
        formData.transfer_to_account_id === editingTransaction.transfer_to_account_id &&
        isLoanPayment(editingTransaction)))

  // Each of these says so when it is set and out of sight, and whatever sets one by itself opens More options.
  const moreSet = [
    !formData.is_posted,
    formData.is_posted && !!formData.posting_date && formData.posting_date !== formData.transaction_date,
    formData.transaction_type === 'transfer' && (formData.transfer_fee ?? 0) > 0,
    repeatActive,
    installmentActive,
    formData.budget_entry_id !== undefined,
  ].filter(Boolean).length
  useLayoutEffect(() => {
    if (transferIntoLoan) setMoreOpen(true)
  }, [transferIntoLoan, formData.transfer_to_account_id])
  // `opensSet`: the form has just opened with an entry or a draft in it.
  const [opensSet, setOpensSet] = useState(false)
  if (opensSet) {
    setOpensSet(false)
    if (moreSet > 0) setMoreOpen(true)
  }

  // Account-type-aware nudge toward the correct dual-perspective framing.
  const contextHint = useMemo<{ text: string; suggestTransfer: boolean } | null>(() => {
    const type = formData.transaction_type
    if (type !== 'transfer') {
      if (selectedFormAccount?.account_type === 'savings' && type === 'debit') {
        return {
          text: 'Taking money out of savings is usually a transfer to another account, not an expense, so record it as a Transfer so your net worth stays accurate.',
          suggestTransfer: true,
        }
      }
      if (selectedFormAccount?.account_type === 'savings' && type === 'credit') {
        return {
          text: 'Interest earned? Income is correct. But if you are moving your own money into savings, use a Transfer so it does not count as income.',
          suggestTransfer: true,
        }
      }
      if (selectedFormAccount?.account_type === 'credit' && type === 'debit') {
        return {
          text: 'This records a new charge on the card and increases what you owe. Paying the card off later is a Transfer from your funding account.',
          suggestTransfer: false,
        }
      }
      return null
    }
    if (destinationFormAccount?.account_type === 'credit') {
      return { text: 'Card payment: this reduces the balance you owe on the destination card.', suggestTransfer: false }
    }
    if (destinationFormAccount?.account_type === 'savings') {
      return { text: 'Savings contribution: the amount leaves the source account and lands in savings. Net worth is unchanged.', suggestTransfer: false }
    }
    return null
  }, [formData.transaction_type, selectedFormAccount, destinationFormAccount])

  // A transfer between currencies sends one figure and receives another.
  const crossCurrencyTransfer =
    formData.transaction_type === 'transfer' &&
    selectedFormAccount !== undefined &&
    destinationFormAccount !== undefined &&
    selectedFormAccount.currency !== destinationFormAccount.currency
  const destinationCurrency = (destinationFormAccount?.currency as CurrencyCode | undefined) ?? formData.currency
  const accountCurrencyOf = (form: TransactionFormState): CurrencyCode =>
    (accounts.find((account) => account.id === form.account_id)?.currency as CurrencyCode | undefined) ?? (editingTransaction ? form.currency : fallbackCurrency)
  const formCurrency = accountCurrencyOf(formData)
  // What the number in the amount box is in.
  const amountCurrency = formData.is_posted ? formCurrency : formData.projected_currency ?? formCurrency
  // The form on another account: its currency is the one it records in, and the amounts follow by the rule (entryAmount.ts).
  const onAccount = (prev: TransactionFormState, accountId: number): TransactionFormState => {
    const next = { ...prev, account_id: accountId }
    const to = accountId === 0 ? fallbackCurrency : accountCurrencyOf(next)
    return { ...next, currency: to, ...amountsOnAccount(prev, { from: accountCurrencyOf(prev), to, follows: !editingTransaction && !currencyPicked }) }
  }

  const pickCurrency = (currency: CurrencyCode) => {
    setCurrencyPicked(true)
    setFormData((prev) => ({ ...prev, projected_currency: currency }))
  }

  const handleAccountSelect = (value: number) => {
    const accountId = Number.isNaN(value) ? 0 : value
    setFieldErrors((prev) => withoutError(prev, 'account_id'))
    setFormData((prev) => ({
      ...onAccount(prev, accountId),
      transfer_from_account_id:
        prev.transaction_type === 'transfer' ? accountId || prev.transfer_from_account_id : prev.transfer_from_account_id,
      transfer_to_account_id:
        prev.transaction_type === 'transfer' && prev.transfer_to_account_id === accountId
          ? undefined
          : prev.transfer_to_account_id,
    }))
  }

  // Description autofill (STU-626): the latest transaction with this description fills the
  // fields the user has not changed, with what they can still use. Add only; never the amount.
  // Read only while the form is open, as the tag picker in it does (the same cached read): opening the page sends none (STU-636).
  const tagsQuery = useGetTagsQuery(undefined, { skip: !isAuthenticated || !isCreateModalOpen })
  const tagOptions = tagsQuery.data ?? []
  // A suggestion picked before the tags have answered waits for them, so none of its tags is dropped as unknown.
  const tagsSettled = tagsQuery.isSuccess || tagsQuery.isError
  // What a suggestion would fill has been sent already, or is about to be.
  const autofillIsLate = () => confirmingDate.current || entrySave.isLocked() || (entrySave.isSaving() && formData.description === sent.current?.formData.description)
  const applyAutofill = (suggestion: DescriptionSuggestion) => {
    if (editingTransaction || autofillIsLate()) return
    if (!tagsSettled) {
      pendingSuggestion.current = suggestion
      return
    }
    fillFromSuggestion(suggestion)
  }
  const fillFromSuggestion = (suggestion: DescriptionSuggestion) => {
    const changed = new Set(changedFields.current)
    setFormData((prev) => {
      // A type change runs the type-button clean-up first (cleanFormForType), then fills.
      const next = autofillForm(prev, suggestion, changed, {
        account: (id) => writableAccounts.some((account) => account.id === id),
        category: (id, type) =>
          categories.some((category) => category.id === id && categoryKind(category) === TYPE_TO_KIND[type]),
        // A suggestion's archived tag is skipped, as the picker does not offer it.
        tag: (id) => tagOptions.some((tag) => tag.id === id && tagOffered(tag, manilaToday())),
      }, typeFits)
      // The account's currency is the form's recording currency, as a manual pick sets it.
      if (next.account_id === prev.account_id) return next
      const { currency, projected_currency, amount, projected_amount } = onAccount(prev, next.account_id)
      return { ...next, currency, projected_currency, amount, projected_amount }
    })
    setFieldErrors((prev) => withoutErrors(prev, ['account_id', 'transfer_to_account_id']))
  }

  // What still fits a transaction of a type: the one clean-up for a type click and for autofill.
  const typeFits: TypeFits = {
    budgetEntry: (id, type) => {
      const entry = budgetEntries.find((e) => e.id === id)
      return !!entry && entry.entry_type === (type === 'credit' ? 'income' : 'expense')
    },
    category: (id, type) => {
      const category = categories.find((c) => c.id === id)
      return !!category && categoryKind(category) === TYPE_TO_KIND[type]
    },
  }

  useEffect(() => {
    if (!tagsSettled || !pendingSuggestion.current) return
    const suggestion = pendingSuggestion.current
    pendingSuggestion.current = null
    if (autofillIsLate()) return
    fillFromSuggestion(suggestion)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once the tags have answered
  }, [tagsSettled])

  const handleTypeChange = (nextType: Transaction['transaction_type']) => {
    // The type that is already chosen changes nothing: the clean-up would drop what a list that isn't here holds (STU-1030).
    if (nextType === formData.transaction_type) return
    // The destination, fee and received figure come and go with the type.
    setFieldErrors((prev) => withoutErrors(prev, ['transfer_to_account_id', 'transfer_fee', 'received_amount']))
    setFormData((prev) => cleanFormForType(prev, nextType, typeFits))
  }

  const clearActionErrors = () => {
    setActionError(null)
    setActionOutdated(false)
    setActionLoadingLatest(false)
  }

  const openActionModal = (transaction: Transaction) => {
    resetPostingFormState()
    releaseReceiptUrl()
    setReceipt(null)
    setReceiptError(null)
    resetReceiptUpload()
    receiptFor.current = transaction.id
    clearActionErrors()
    dueMarker.current = !heldPayments || isLimited(transaction) ? null : transaction.due_marker ?? null
    setHeldBack(null)
    actionOpening.current += 1
    setActionTransaction(transaction)
    setIsActionModalOpen(true)
  }

  const closeActionModal = () => {
    setIsActionModalOpen(false)
    setActionTransaction(null)
    releaseReceiptUrl()
    setReceipt(null)
    setReceiptError(null)
    resetReceiptUpload()
    receiptFor.current = null
    clearActionErrors()
    dueMarker.current = null
    setHeldBack(null)
    actionOpening.current += 1
    resetPostingFormState()
  }

  const resetReceiptUpload = () => {
    setReceiptFile(null)
    setReceiptUploadError(null)
    setReceiptUploaded(false)
    setReceiptInputKey((key) => key + 1)
  }

  // Uploads the chosen file as the transaction's receipt. A refused upload shows the
  // server's reason and leaves the stored receipt as it was; an accepted one replaces it,
  // so a shown preview of the old one is dropped.
  const handleUploadReceipt = async (transactionId: number) => {
    if (!receiptFile) {
      setReceiptUploadError('Choose a file to upload.')
      return
    }
    if (rowIsLocked(transactionId)) return
    dispatch(outboxActions.rowLocked(transactionId))
    receiptSent.current = receiptFile
    setReceiptUploadError(null)
    setReceiptUploaded(false)
    const generation = currentSessionGeneration()
    try {
      const result = await uploadReceipt({ transaction_id: transactionId, file: receiptFile }).unwrap()
      if (receiptFor.current !== transactionId || generation !== currentSessionGeneration()) return
      releaseReceiptUrl()
      setReceipt(null)
      setReceiptError(null)
      // The upload is a change of the row, and its reply has no version (STU-973): the row is read again, so the
      // next change from this dialog is not taken for one made from an outdated copy. A row that also changed
      // elsewhere is not taken over: what is shown and typed here is from the old copy, which keeps its version, so
      // the next change gets the warning.
      const latest = await readLatestTransaction(dispatch, transactionId)
      if (receiptFor.current !== transactionId || generation !== currentSessionGeneration()) return
      setActionTransaction((prev) =>
        prev && prev.id === transactionId && isOwnerFull(prev)
          ? 'transaction' in latest && onlyReceiptChanged(prev, latest.transaction)
            ? latest.transaction
            : { ...prev, receipt_url: result.file_url }
          : prev,
      )
      onChangedRef.current()
      setReceiptFile(null)
      setReceiptInputKey((key) => key + 1)
      setReceiptUploaded(true)
    } catch (error) {
      receiptSent.current = null
      if (receiptFor.current === transactionId) {
        setReceiptUploadError(apiErrorMessage(error) || 'Could not upload the receipt.')
      }
    } finally {
      dispatch(outboxActions.rowUnlocked(transactionId))
    }
  }

  // The receipt is fetched with the auth header and shown from an object URL,
  // revoked when it is replaced, the modal closes or the page unmounts.
  const handleViewReceipt = async (transactionId: number) => {
    setReceiptError(null)
    const generation = currentSessionGeneration()
    try {
      const result = await fetchReceipt(transactionId).unwrap()
      if (receiptFor.current !== transactionId || generation !== currentSessionGeneration()) {
        URL.revokeObjectURL(result.url)
        return
      }
      releaseReceiptUrl()
      receiptUrl.current = result.url
      setReceipt({ ...result, transactionId })
    } catch (error) {
      if (receiptFor.current === transactionId) {
        setReceiptError(apiErrorMessage(error) || 'Could not load the receipt.')
      }
    }
  }

  // The Posted switch and a future date share this: the amount box is another field from then on, by the rule in
  // entryAmount.ts. Turning it on sets the posting date to the transaction date, which it then follows (STU-836).
  const setPostedState = (checked: boolean) => {
    setFieldErrors((prev) => withoutErrors(prev, ['amount', 'projected_amount', 'received_amount']))
    if (checked) setPostingDateTouched(false)
    const sameCurrency = (formData.projected_currency ?? formCurrency) === formCurrency
    const amounts = amountsOncePosted(formData, checked, sameCurrency)
    // As typed, unless the box has another number now.
    if (installment.on && !sameCurrency) changeInstallment({ total: totalOf(amounts[amountField(checked)]) })
    setFormData((prev) => ({ ...prev, ...amounts, posting_date: checked ? prev.transaction_date : undefined }))
  }

  const resetForm = () => {
    setFormData(createInitialFormState())
    resetAutofill()
    setEditingTransaction(null)
    setPostedTouched(false)
    setPostingDateTouched(false)
    setCurrencyPicked(false)
    setDateErrors({})
    setFieldErrors({})
    setFormError(null)
    setNotice(null)
    setReopened(false)
    heldEntry.restart()
    entrySave.letGo()
    opening.current += 1
    resetRepeat()
    resetInstallment()
    deferRefresh.current = 0
    setDeferRefreshing(false)
    setFocusRequest(null)
    setMoreOpen(false)
    setOpenedNew(false)
  }

  // Each request is applied once; a submitter's focus is dropped if the user has put focus
  // somewhere meanwhile.
  useEffect(() => {
    if (!focusRequest || focusRequest.n === focusHandled.current) return
    if (typeof focusRequest.to === 'object') {
      const field = 'field' in focusRequest.to ? focusRequest.to.field : transactionForm.current?.querySelector<HTMLElement>(focusRequest.to.selector) ?? null
      // One inside a closed More options opens it, and has the focus once it shows.
      if (outOfSight(field)) return setMoreOpen(true)
      focusHandled.current = focusRequest.n
      focusField(field)
      return
    }
    focusHandled.current = focusRequest.n
    const active = document.activeElement
    if (active === null || active === document.body) submitterRef.current?.focus()
  }, [focusRequest, moreOpen])

  // Whatever refuses a save has the focus, so it is never out of sight.
  const showField = (field: HTMLElement | null | undefined) => {
    if (field && outOfSight(field)) setFocusRequest({ n: ++focusSeq.current, to: { field } })
    else focusField(field ?? null)
  }
  const fieldAt = (selector: string) => transactionForm.current?.querySelector<HTMLElement>(selector)

  // One inline error per attempt, on the first invalid field, which takes focus. A chip
  // group focuses its selected chip, else its first (an open picker's toggle comes first
  // in the DOM, so it is passed over while there is a chip).
  const fail = (key: TransactionField, message: string) => {
    setDateErrors({})
    setRepeatErrors({})
    setInstallmentErrors({})
    setFieldErrors({ [key]: message })
    showField(fieldAt(`[data-field="${key}"]`))
  }

  // The Repeat control a field's error is shown on, while it is on screen.
  const repeatControl = (key: RepeatErrorKey) =>
    transactionForm.current?.querySelector<HTMLElement>(`[data-testid="repeat-fields"] [data-field="${key}"]`) ?? null

  // A Repeat control's error, shown under it, with focus (a group's first button).
  const failRepeat = (key: RepeatErrorKey, message: string) => {
    setDateErrors({})
    setFieldErrors({})
    setInstallmentErrors({})
    setRepeatErrors({ [key]: message })
    showField(repeatControl(key))
  }

  // An Installment field's error, shown under it, with focus.
  const failInstallment = (key: InstallmentField, message: string) => {
    setDateErrors({})
    setFieldErrors({})
    setRepeatErrors({})
    setInstallmentErrors({ [key]: message })
    // The total is the Amount box's.
    const selector = key === 'installment_total' ? '[data-installment-total]' : `[data-field="${key}"]`
    showField(fieldAt(selector))
  }

  // A refused save's field takes focus once its form has reopened.
  const focusAfterSave = (selector: string) => setFocusRequest({ n: ++focusSeq.current, to: { selector } })
  const showInstallmentError = (message: string) => {
    setInstallmentError(message)
    focusAfterSave(INSTALLMENT_SWITCH)
  }
  const showRepeatUnavailable = () => {
    setRepeatUnavailable(true)
    focusAfterSave('[data-testid="repeat-retry"]')
  }

  // The app's own words for an empty required field, where it has them.
  const valueMissingCopy = (key: string | undefined): string | undefined => {
    switch (key) {
      case 'projected_amount':
      case 'amount':
        return 'Enter an amount greater than zero.'
      case 'received_amount':
        return `Please enter the amount received in ${destinationCurrency}.`
      default:
        return undefined
    }
  }

  // The browser keeps every required, min, max and step check; only its bubble is
  // replaced. The invalid events fire in tree order during the submit's check, so the
  // first one is shown inline once they have all fired. A task, not a microtask: on a
  // real click the microtask queue drains between one invalid event and the next.
  // Any invalid control has its bubble suppressed. One that is not wired to a field
  // error (no known `data-field`) falls back to the form's own error line, with focus.
  const handleInvalidCapture = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const control = event.target
    if (!(control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement)) return
    invalidControls.current.push(control)
    if (invalidControls.current.length > 1) return
    window.setTimeout(() => {
      const first = invalidControls.current[0]
      invalidControls.current = []
      if (!first) return
      const key = first.dataset.field
      const message = (first.validity.valueMissing ? valueMissingCopy(key) : undefined) || first.validationMessage
      setFormError(null)
      setNotice(null)
      if (key === 'transaction_date' || key === 'posting_date') {
        setFieldErrors({})
        setDateErrors({ [key]: message })
        showField(first)
      } else if (isTransactionField(key)) {
        fail(key, message)
      } else if (isRepeatField(key) && first.closest('[data-testid="repeat-fields"]')) {
        failRepeat(key, message)
      } else {
        setFieldErrors({})
        setDateErrors({})
        setFormError(message)
        showField(first)
      }
    }, 0)
  }

  // A refused repeating save: an API without the endpoint (405, or a bare 404 "Not Found")
  // gets the Repeat section's Retry; a field the API names (`body.transaction.<field>`,
  // `body.repeat.<field>`) shows its error inline on that field, a Repeat field with no control
  // on screen on the Repeat section's line. Anything else, such as a 404 "Account not found",
  // is left to the form's own error line (false).
  const showRepeatRefusal = (error: unknown): boolean => {
    const status = apiErrorStatus(error)
    const detail = (error as { data?: { detail?: unknown } } | undefined)?.data?.detail
    if (status === 405 || (status === 404 && detail === 'Not Found')) {
      if (installment.on) showInstallmentError(INSTALLMENT_UNAVAILABLE)
      else showRepeatUnavailable()
      return true
    }
    const refusal = repeatingRefusal(detail)
    if (!refusal || refusal.part === null || !refusal.message) return false
    // Installment from a total: the schedule and the split amounts are the section's, so a
    // refusal of them, or of the first payment's amount, is shown there.
    if (installment.on && (refusal.part === 'repeat' || refusal.field === 'amount' || refusal.field === 'projected_amount')) {
      showInstallmentError(refusal.message)
      return true
    }
    if (refusal.part === 'repeat') {
      const control = repeatFieldControl(refusal.field)
      if (control && repeatControl(control)) {
        failRepeat(control, refusal.message)
        focusAfterSave(`[data-testid="repeat-fields"] [data-field="${control}"]`)
      } else {
        setRepeatError(refusal.message)
        focusAfterSave(REPEAT_SWITCH)
      }
      return true
    }
    const field = refusal.field
    if (field === 'transaction_date' || field === 'posting_date') {
      setDateErrors({ [field]: refusal.message })
      focusAfterSave(`[data-field="${field}"]`)
      return true
    }
    // The face amount is the one input the form shows: the posted amount, or the planned one.
    const shown = field === 'amount' || field === 'projected_amount' ? (formData.is_posted ? 'amount' : 'projected_amount') : field
    if (shown !== null && isTransactionField(shown)) {
      fail(shown, refusal.message)
      focusAfterSave(`[data-field="${shown}"]`)
      return true
    }
    return false
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    // The question about a future date is still open, or a refused plan's card settings are still being fetched again.
    if (confirmingDate.current || deferRefresh.current !== 0) return
    // The button pressed picks the path, so the browser's own checks run the same for both.
    const submitter = (e.nativeEvent as SubmitEvent).submitter
    const button: SaveButton = !editingTransaction && submitter?.dataset.testid === 'save-and-add-another' ? 'another' : 'save'
    if (!entrySave.isSaving()) submitterRef.current = submitter
    // One press, one entry: the last save is still under way, or this press sent it again.
    if (!entrySave.takesPress(button)) return
    setFormError(null)
    setFieldErrors({})
    setNotice(null)
    setRepeatErrors({})
    setRepeatError(null)
    setRepeatUnavailable(false)
    setInstallmentErrors({})
    setInstallmentError(null)
    if (editingTransaction && loanPaymentStatus(editingTransaction) === 'pending') {
      setFormError('Still checking this transfer\'s destination account. Try again in a moment.')
      return
    }
    if (editingTransaction && loanPaymentStatus(editingTransaction) === 'unavailable') {
      setFormError(DESTINATION_UNAVAILABLE)
      return
    }
    try {
      const transactionDateError = recordDateError(formData.transaction_date)
      // A deferred plan sends no transaction, so its posting date is not checked (it is kept for the toggle off).
      const postingDateError =
        formData.is_posted && formData.posting_date && firstCharge === null ? recordDateError(formData.posting_date) : null
      if (transactionDateError || postingDateError) {
        setDateErrors({
          ...(transactionDateError ? { transaction_date: transactionDateError } : {}),
          ...(postingDateError ? { posting_date: postingDateError } : {}),
        })
        showField((transactionDateError ? transactionDateInput : postingDateInput).current)
        return
      }
      setDateErrors({})
      if ((repeatActive || installmentActive) && !formData.description.trim()) {
        fail('description', 'Please enter a description: it names the recurring entry.')
        return
      }
      if (!formData.account_id) {
        fail('account_id', 'Please select an account for this transaction.')
        return
      }
      if (formData.transaction_type === 'transfer' && !formData.transfer_to_account_id) {
        fail('transfer_to_account_id', 'Please select a destination account for this transfer.')
        return
      }

      // Installment from a total: the total and months are checked, and this transaction is the
      // first payment, in place of the amount field it hides (the whole total over one month).
      const installmentSplit = installmentActive ? installmentInput(installment.total, installment.months) : null
      if (installmentSplit && !installmentSplit.ok) {
        // The total is the Amount box's, so left empty it says what an empty amount says.
        const empty = installmentSplit.field === 'installment_total' && !installment.total.trim()
        failInstallment(installmentSplit.field, empty ? 'Enter an amount greater than zero.' : installmentSplit.message)
        return
      }
      const firstPayment = installmentSplit?.ok ? centavosToAmount(installmentSplit.split.first) : undefined
      const formAmount = firstPayment !== undefined && formData.is_posted ? firstPayment : formData.amount
      const selectedAccount = accounts.find((account) => account.id === formData.account_id)
      const accountCurrency = (selectedAccount?.currency as CurrencyCode) || fallbackCurrency
      // A new posted row says what it was planned at only when that was typed in another currency. Any other earlier
      // number, and the hidden select's value, must not ride into a bare actual (STU-996).
      const newPosted = formData.is_posted && !editingTransaction
      const planned = newPosted
        ? plannedAbroad(formData.projected_amount, formData.projected_currency, accountCurrency)
        : formData.projected_amount
      const formProjected = firstPayment === undefined ? planned : formData.is_posted ? undefined : firstPayment
      // With no planned amount the posted number is sent for it too, so it is in the account's currency. The one an
      // edited row was planned in would make 2,900 pesos read $2,900 (STU-996).
      const noPlan = formData.is_posted && !((formProjected ?? 0) > 0)
      const projectedCurrency = noPlan ? accountCurrency : (formData.projected_currency ?? accountCurrency)
      const destinationAccount = accounts.find((account) => account.id === formData.transfer_to_account_id)
      const crossing =
        formData.transaction_type === 'transfer' &&
        destinationAccount !== undefined &&
        destinationAccount.currency !== accountCurrency
      if (crossing && formData.is_posted && !(formData.received_amount !== undefined && formData.received_amount > 0)) {
        fail('received_amount', `Please enter the amount received in ${destinationAccount.currency}.`)
        return
      }

      let projectedAmount = formProjected
      if (!formData.is_posted) {
        if (!projectedAmount || projectedAmount <= 0) {
          fail('projected_amount', 'Enter an amount greater than zero.')
          return
        }
      }

      let actualAmount = formAmount
      if (formData.is_posted) {
        if (actualAmount === undefined || actualAmount <= 0) {
          fail('amount', 'Enter an amount greater than zero.')
          return
        }
        if (!projectedAmount || projectedAmount <= 0) {
          projectedAmount = actualAmount
        }
      } else {
        actualAmount = projectedAmount
      }

      // For a transfer into a loan the amount entered is the whole payment; the
      // stored amount is its principal, so interest is taken out of it. Blank
      // interest on a row newly paying the loan is left out so the server splits
      // the amount; on a row already paying it the server never splits, so blank
      // is sent as 0 and the payment stays the amount entered.
      let principal = actualAmount
      let transferFee: number | undefined =
        formData.transaction_type === 'transfer' ? formData.transfer_fee ?? 0 : 0
      if (transferIntoLoan) {
        if (formData.transfer_fee === undefined) {
          transferFee = paysLoan(editingTransaction, formData.transfer_to_account_id)
            ? 0
            : undefined
        } else {
          if (actualAmount !== undefined) {
            if (formData.transfer_fee > actualAmount) {
              fail('transfer_fee', 'The interest cannot be more than the payment amount.')
              return
            }
            principal = toPrincipal(actualAmount, formData.transfer_fee)
          }
        }
      }

      const payload: Record<string, unknown> = {
        account_id: formData.account_id,
        amount: principal,
        currency: accountCurrency,
        description: formData.description,
        transaction_type: formData.transaction_type,
        transaction_date: new Date(formData.transaction_date).toISOString(),
        posting_date: postingDateField(
          formData.is_posted,
          formData.posting_date,
          editingTransaction
            ? { isPosted: editingTransaction.is_posted, postingDate: editingTransaction.posting_date }
            : null,
          formData.transaction_date,
        ),
        is_posted: formData.is_posted,
        transfer_fee: transferFee,
        // Any other type sends both as null, so an edit away from a transfer clears them.
        ...transferAccountFields(
          formData.transaction_type,
          formData.transfer_from_account_id ?? formData.account_id,
          formData.transfer_to_account_id,
        ),
        category_id: formData.category_id,
        allocation_id: formData.transaction_type === 'transfer' ? undefined : formData.allocation_id,
        budget_entry_id: formData.transaction_type === 'transfer' ? undefined : formData.budget_entry_id,
        // An edit sends the tags only when they changed; omitting them keeps them.
        ...(editingTransaction
          ? tagIdsIfChanged(formData.tag_ids, tagIdsOf(editingTransaction.tags))
          : { tag_ids: formData.tag_ids }),
        projected_amount: projectedAmount ?? undefined,
        projected_currency: projectedCurrency,
        // Only a transfer between currencies carries what the destination received.
        ...(crossing ? { received_amount: formData.received_amount ?? null } : {}),
      }

      if (categoryTakenOff) payload.category_id = null
      if (linkTakenOff) payload.budget_entry_id = null

      // Someone else's transaction on a shared account keeps its creator's category,
      // allocation and schedule link: the server refuses an edit that sends them.
      if (editingTransaction && isSharedFull(editingTransaction)) {
        delete payload.category_id
        delete payload.allocation_id
        delete payload.budget_entry_id
      }

      if (formData.is_posted) {
        if (projectedAmount && projectedAmount > 0) {
          payload.exchange_rate =
            projectedCurrency !== accountCurrency || actualAmount !== projectedAmount
              ? (actualAmount as number) / projectedAmount
              : 1
        } else {
          payload.exchange_rate = undefined
        }
      } else {
        payload.exchange_rate = undefined
      }

      // A foreign pending row keeps its retained actual figure: only the projected figure
      // is edited here, so no amount, currency or rate is sent.
      if (
        editingTransaction &&
        keepsRetainedActual({
          editing: true,
          sameAccount: editingTransaction.account_id === formData.account_id,
          isPosted: formData.is_posted,
          transactionType: formData.transaction_type,
          accountCurrency,
          faceCurrency: projectedCurrency,
        })
      ) {
        delete payload.amount
        delete payload.currency
        delete payload.exchange_rate
      }

      // Repeat: the same transaction, sent with the schedule of the entry it starts, in one
      // request that commits both or neither. It links to no other entry. In Edit the row
      // itself becomes the first occurrence: POST /transactions/{id}/repeat replaces the PUT.
      let repeatBody: RepeatingTransactionInput | null = null
      // Buy now, pay later (STU-805): no transaction. One card installment holds every payment,
      // the first on the chosen close, sent with the card's close day as its anchor; the last
      // payment absorbs the rounding difference (STU-658). One month is a one-payment plan.
      // The anchor is the close day the choice was made with, even if the card was fetched again
      // since: a changed close day is the server's to refuse (AC6), and a removed cycle still saves
      // the plan on the chosen close (AC14).
      let planBody: BudgetEntryInput | null = null
      const planCloseDay = firstCharge !== null && deferBasis ? statementCloseDay(deferBasis.cycle) : null
      if (installmentSplit?.ok && firstCharge !== null && deferBasis && planCloseDay !== null) {
        // The page's Manila day can lag behind the clock: the chosen close must still be after
        // Manila's today now. If it is not, nothing is saved; the choices are worked out again.
        const liveChoices = deferredCloses(deferBasis.cycle, formData.transaction_date, manilaToday())
        if (!liveChoices.includes(firstCharge)) {
          const basis = deferBasis
          setInstallment((prev) => ({
            ...prev,
            basis: { ...basis, choices: liveChoices },
            deferred: liveChoices.length > 0,
            firstCharge: liveChoices[0] ?? null,
          }))
          showInstallmentError(
            liveChoices.length > 0
              ? `The first charge can no longer be on ${formatEntryDate(firstCharge)}: that statement has closed. ${formatEntryDate(liveChoices[0])} is selected now. Save again to use it.`
              : `The first charge can no longer be on ${formatEntryDate(firstCharge)}: that statement has closed. ${NO_FIRST_CHARGE}`,
          )
          return
        }
        const { split } = installmentSplit
        planBody = {
          name: formData.description.trim(),
          entry_type: 'expense',
          amount: centavosToAmount(split.monthly),
          final_amount: centavosToAmount(split.last),
          currency: deferBasis.currency,
          cadence: 'monthly',
          next_occurrence: toWireWallTime(`${firstCharge}T00:00`),
          anchor_day: planCloseDay,
          end_mode: 'after_occurrences',
          max_occurrences: split.months,
          account_id: deferBasis.accountId,
          category_id: formData.category_id,
          allocation_id: formData.allocation_id,
          tag_ids: formData.tag_ids,
        }
      } else if (installmentSplit?.ok && installmentSplit.split.months > 1) {
        // The card installment Repeat starts, for all the months: the server links this
        // transaction as the first payment, the entry's amount is each later payment and its
        // final_amount the last (STU-658). One month is the transaction alone, with no entry.
        const { split } = installmentSplit
        const schedule = scheduleRequest(installmentScheduleDraft(`${formData.transaction_date}T00:00`, split.months), repeatContext)
        if (!schedule.ok) {
          if (schedule.field === 'next_occurrence') {
            setDateErrors({ transaction_date: schedule.message })
            transactionDateInput.current?.focus()
          } else {
            showInstallmentError(schedule.message)
          }
          return
        }
        const transaction = { ...payload }
        delete transaction.budget_entry_id
        repeatBody = {
          transaction,
          repeat: {
            ...repeatScheduleOf(schedule.fields, 'manual'),
            amount: centavosToAmount(split.monthly),
            final_amount: centavosToAmount(split.last),
          },
        }
      } else if (installmentSplit?.ok) {
        // One month: the purchase is this one transaction, linked to no entry.
        delete payload.budget_entry_id
      } else if (repeatActive) {
        const schedule = scheduleRequest(repeatSchedule, repeatContext)
        if (!schedule.ok) {
          if (schedule.field === 'next_occurrence') {
            setDateErrors({ transaction_date: schedule.message })
            transactionDateInput.current?.focus()
          } else {
            failRepeat(schedule.field, schedule.message)
          }
          return
        }
        const transaction = { ...payload }
        delete transaction.budget_entry_id
        const settlement =
          repeatSettlement.shown && repeatSettlement.disabledReason === null ? repeatDraft.settlement : 'manual'
        repeatBody = { transaction, repeat: repeatScheduleOf(schedule.fields, settlement) }
      }

      // The entered figure, not the server's principal (a loan payment's differs).
      const figure = planBody && installmentSplit?.ok
        ? formatCurrency(centavosToAmount(installmentSplit.split.payments.reduce((sum, payment) => sum + payment, 0)), accountCurrency)
        : formData.is_posted
          ? formatCurrency(formAmount ?? 0, accountCurrency)
          : formatCurrency(projectedAmount ?? 0, projectedCurrency)
      const accountName = selectedAccount?.name ?? 'the account'
      const description = formData.description.trim() || `${TRANSACTION_TYPE_LABELS[formData.transaction_type]} ${figure}`

      // A posted transaction dated after today is confirmed before anything is queued (STU-836). The day shown is the
      // later of the two dates, the one a card statement places the row on. A deferred plan sends no transaction.
      let formGone = false
      if (!planBody && formData.is_posted) {
        const placedOn =
          formData.posting_date && formData.posting_date > formData.transaction_date ? formData.posting_date : formData.transaction_date
        if (placedOn > localToday()) {
          const onTransactionDate = placedOn === formData.transaction_date
          const close = selectedAccount?.account_type === 'credit' ? statementCycleClose(selectedAccount, placedOn) : null
          const opened = opening.current
          confirmingDate.current = true
          const saveAnyway = await askConfirm({
            title: 'Save with a future date?',
            message:
              `The ${onTransactionDate ? 'transaction date' : 'posting date'} of "${description}" is ${formatEntryDate(placedOn)}, after today.` +
              (close ? ` It goes on the statement closing ${formatEntryDate(close)}.` : ''),
            confirmLabel: 'Save anyway',
            cancelLabel: 'Fix the date',
            tone: 'default',
          })
          confirmingDate.current = false
          formGone = opening.current !== opened
          if (!saveAnyway) {
            // Every value stays. Focus goes to the date shown, once the confirm dialog has closed and handed focus back.
            focusAfterSave(`[data-field="${onTransactionDate ? 'transaction_date' : 'posting_date'}"]`)
            return
          }
        }
      }

      // The save is queued in the outbox now, so nothing can lose it (STU-605), and a "Saving…" row shows it in the list.
      // What the form does until the reply is useEntrySave's. Once the form has let go, a toast follows the save, and a
      // refusal's Edit reopens this form.
      const editingRow = editingTransaction
      const kind: OutboxKind = repeatBody ? 'repeat' : editingRow ? 'update' : 'create'
      const request: OutboxRequest = planBody
        ? { method: 'POST', url: 'budget-entries/', body: planBody }
        : editingRow
        ? repeatBody
          ? { method: 'POST', url: `transactions/${editingRow.id}/repeat`, body: repeatBody }
          : { method: 'PUT', url: `transactions/${editingRow.id}`, body: payload }
        : repeatBody
          ? { method: 'POST', url: 'transactions/repeating', body: repeatBody }
          : { method: 'POST', url: 'transactions/', body: payload }
      const leavesBill = !!storedOwn?.budget_entry_id && payload.budget_entry_id !== undefined && payload.budget_entry_id !== storedOwn.budget_entry_id
      const clientId = newOutboxId()
      const draft: TransactionDraft = {
        formData,
        repeatOn: repeatActive,
        repeatDraft,
        installment: { ...installment, on: installmentActive, deferred: firstCharge !== null, firstCharge },
        editing: editingRow,
        postedTouched,
        postingDateTouched,
        currencyPicked,
        ...(openerAccountId !== undefined ? { openerAccountId } : {}),
      }
      const queued: NewOutboxEntry = {
        clientId,
        kind,
        // A plan has its own form: no transaction row, View or Undo, and Edit reopens this dialog.
        form: planBody ? INSTALLMENT_PLAN_FORM : saveForm,
        draft,
        ...(editingRow ? { targetId: editingRow.id } : {}),
        label: planBody ? `Saving the installment plan for ${figure} on ${accountName}…` : `Saving ${figure} to ${accountName}…`,
        description,
        request,
        // Every POST here is an idempotent create (PERF-9); an edit gets its key with its version.
        ...(request.method === 'POST' ? { idempotencyKey: clientId } : {}),
        tags: planBody ? INSTALLMENT_PLAN_TAGS : repeatBody || leavesBill ? BILL_TAGS : TRANSACTION_TAGS,
        ...(editingRow || planBody
          ? {}
          : {
              display: {
                date: formData.transaction_date,
                description,
                amount: figure,
                account: accountName,
                transactionType: formData.transaction_type,
              },
            }),
        viewable: !planBody,
        undoable: kind === 'create' && !planBody,
      }
      // Recorded as recent picks once the save succeeds (the effect on completions below).
      // The source account ends up newest, then the destination.
      recentsOnSave.current.set(clientId, {
        accounts: [
          formData.account_id || undefined,
          formData.transaction_type === 'transfer' ? formData.transfer_to_account_id : undefined,
        ],
        categories: 'category_id' in payload ? [formData.category_id] : null,
      })
      onSavedRef.current?.(clientId)
      const save = editingRow ? withOpenedVersion(queued, editingRow) : queued
      if (formGone) {
        dispatch(outboxActions.enqueued(save))
        return
      }
      const name = `${formData.description} ${figure}`
      sent.current = { formData, repeatOn, repeatDraft, installment }
      entrySave.begin(save, name, button)
      if (button === 'another') setNotice({ id: clientId, name })
    } catch (error) {
      console.error('Error saving transaction:', error)
      setFormError(apiErrorMessage(error) || 'Could not save the transaction. Please try again.')
    }
  }

  // Whether what was just sent has been changed in the form since.
  const changedSinceSent = () => sent.current !== null && !same({ formData, repeatOn, repeatDraft, installment }, sent.current)

  // "Save and add another" has its reply, or waited long enough: the form is ready for the next entry. Per-entry fields
  // clear to the fresh dialog's values, but for one changed since the press. The account, type, category, date, posted
  // mode and transfer accounts are kept.
  const clearSent = () => {
    if (sent.current === null) return
    const { formData: was, ...before } = sent.current
    const changedSince = changedSinceSent()
    sent.current = null
    const fresh = createInitialFormState()
    // The amount moves between these three as Posted and Installment are switched: where it is now, it is still the old one.
    const figures = [was.amount, was.projected_amount, toFigure(before.installment.total)]
    const amountKept = (amount: number | undefined) => amount !== undefined && !figures.includes(amount)
    const postingDateKept = postingDateTouched && formData.posting_date !== was.posting_date
    const cleared = (prev: TransactionFormState, postingDateKept: boolean): TransactionFormState => {
      const next = { ...prev }
      const clear = <K extends keyof TransactionFormState>(...keys: K[]) => {
        for (const key of keys) if (same(prev[key], was[key])) next[key] = fresh[key]
      }
      clear('description', 'received_amount', 'transfer_fee', 'tag_ids', 'budget_entry_id', 'allocation_id', 'exchange_rate', 'original_amount', 'original_currency')
      if (!amountKept(prev.amount)) next.amount = fresh.amount
      if (!amountKept(prev.projected_amount)) next.projected_amount = fresh.projected_amount
      // A manual posting date is cleared: a posted entry's follows the kept transaction date again (STU-836).
      if (!postingDateKept) next.posting_date = prev.is_posted ? prev.transaction_date : undefined
      // Its select is hidden once posted: a foreign currency must not ride along
      // unseen into the next posted entry. A pending run keeps its visible choice.
      if (prev.is_posted) next.projected_currency = accountCurrencyOf(prev)
      return next
    }
    setFormData((prev) => cleared(prev, postingDateKept))
    // What was changed since the press is the next entry's, and only here.
    setReopened(false)
    heldEntry.restart(changedSince ? entryValues({ ...before, formData: cleared(was, false), repeatOn: false, installment: createInstallmentDraft() }) : undefined)
    if (formData.is_posted) setCurrencyPicked(false)
    if (!postingDateKept) setPostingDateTouched(false)
    // Repeat and its schedule reset with the form, unless they were changed since.
    if (!repeatOn || (before.repeatOn && same(repeatDraft, before.repeatDraft))) resetRepeat()
    if (!installment.on || same(installment, before.installment)) resetInstallment()
    else if (!amountKept(toFigure(installment.total))) setInstallment((prev) => ({ ...prev, total: '' }))
    // So does what the user changed (STU-626): the kept account, type and category are the next entry's to autofill.
    const changed = AUTOFILL_FIELDS.filter((field) => changedFields.current.has(field) && !same(formData[field], was[field]))
    if (same(formData.description, was.description)) resetAutofill()
    changedFields.current = new Set(changed)
    setDateErrors({})
    setFieldErrors({})
    setFormError(null)
    focusAfterSave('#transaction-amount')
  }

  // The toast's Edit on a refused transaction save: the form reopens with what the user typed,
  // and the refusal is shown on its field as the dialog showed it before saves went background.
  const ownOpener = useRef<(() => void) | null>(null)
  const replaceOthers = () => {
    for (const putAwayThere of openers) if (putAwayThere !== ownOpener.current) putAwayThere()
  }
  const editRequest = useSelector((state: RootState) => state.outbox.editRequest)
  const editEntry = useSelector((state: RootState) =>
    state.outbox.editRequest === null ? undefined : state.outbox.entries.find((e) => e.clientId === state.outbox.editRequest),
  )
  useEffect(() => {
    if (editRequest === null || !editEntry || editEntry.draft === null) return
    // This opener's own saves only: a new entry is the app's, and a change is the page's it was made on.
    const ours = newEntries
      ? isNewEntry(editEntry)
      : !isNewEntry(editEntry) &&
        editEntry.form === saveForm &&
        (editEntry.draft as TransactionDraft).openerAccountId === openerAccountId
    if (!ours) return
    if (!formShown || isAccountsLoading || isCategoriesLoading) return
    const draft = editEntry.draft as TransactionDraft
    dispatch(outboxActions.editHandled(editEntry.clientId))
    replaceOthers()
    resetForm()
    closeActionModal()
    setEditingTransaction(draft.editing)
    setFormData(draft.formData)
    // What the user had in the form is theirs: autofill leaves it alone.
    markChanged(...AUTOFILL_FIELDS)
    setPostedTouched(draft.postedTouched)
    setPostingDateTouched(draft.postingDateTouched ?? true)
    setCurrencyPicked(draft.currencyPicked ?? true)
    if (draft.repeatOn) {
      setRepeatOn(true)
      setRepeatDraft(draft.repeatDraft)
    }
    if (draft.installment?.on) {
      const { total } = draft.installment
      setInstallment(draft.installment)
      // A draft kept by an earlier build has the total apart from the amount.
      setFormData((prev) => ({ ...prev, [amountField(prev.is_posted)]: toFigure(total) }))
    }
    setOpensSet(true)
    setIsCreateModalOpen(true)
    setReopened(true)
    setPendingRefusal(refusalOf(editEntry))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per request; the form setters are stable
  }, [editRequest, editEntry, isAccountsLoading, isCategoriesLoading, dispatch, saveForm, openerAccountId, formShown, newEntries])
  useEffect(() => {
    if (!pendingRefusal || !isCreateModalOpen) return
    setPendingRefusal(null)
    if (pendingRefusal.superseded) {
      // Not a refusal: a newer change to this row was made after it. Saving now applies these values.
      setFormError('This transaction was changed again after this edit. Saving applies these values over that change.')
      setFocusRequest({ n: ++focusSeq.current, to: 'submitter' })
      return
    }
    if (pendingRefusal.repeat && showRepeatRefusal(pendingRefusal.error)) return
    if (pendingRefusal.plan) {
      // A refused plan (such as a close day changed since the form opened) is the Installment
      // section's: its error shows there, and the card's close settings are fetched again, so the
      // First charge choices are worked out anew. Nothing is sent until Save.
      showInstallmentError(apiErrorMessage(pendingRefusal.error) || 'Could not save the installment plan. Please try again.')
      const refresh = ++deferRefreshSeq.current
      deferRefresh.current = refresh
      setDeferRefreshing(true)
      const applyRefresh = () => {
        if (deferRefresh.current !== refresh) return
        // The draft's settings are dropped, so the choices are worked out from the card as fetched now.
        setInstallment((prev) => ({ ...prev, basis: null }))
        deferRefresh.current = 0
        setDeferRefreshing(false)
        setFocusRequest({ n: ++focusSeq.current, to: 'submitter' })
      }
      refetchAccounts().then(applyRefresh, applyRefresh)
      return
    }
    setFormError(apiErrorMessage(pendingRefusal.error) || 'Could not save the transaction. Please try again.')
    setFocusRequest({ n: ++focusSeq.current, to: 'submitter' })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- applied once, after the reopened form renders
  }, [pendingRefusal, isCreateModalOpen])

  /** Opens an empty form for a new entry, dated the day it is opened on. */
  const openNew = () => {
    resetForm()
    setOpenedNew(true)
    setIsCreateModalOpen(true)
  }

  /** Fills in an entry from one made before (STU-996). It counts as typed, so a suggestion doesn't change it later. */
  const fillFromRecent = ({ description, amount, categoryId, accountId }: RecentEntry) => {
    markChanged('transaction_type', 'account_id', 'category_id')
    pendingSuggestion.current = null
    setAutofillResetKey((n) => n + 1)
    setCurrencyPicked(false)
    resetInstallment()
    setFieldErrors((prev) => withoutErrors(prev, ['description', 'amount', 'account_id']))
    setFormData((prev) => {
      const next = onAccount(prev, accountId)
      return { ...next, description, amount, category_id: categoryId, projected_amount: undefined, projected_currency: next.currency }
    })
  }

  /** Closes the form and drops what is typed in it. */
  const closeForm = () => {
    setIsCreateModalOpen(false)
    resetForm()
  }

  const handleEdit = (transaction: Transaction) => {
    // A Limited row has no fields to edit.
    if (isLimited(transaction)) {
      return
    }
    setEditingTransaction(transaction)
    setReopened(false)
    heldEntry.restart()
    setPostedTouched(false)
    // A posted row keeps its stored posting day, or none: a transaction date change never moves it (STU-836).
    setPostingDateTouched(transaction.is_posted)
    setCurrencyPicked(true)
    setMoreOpen(false)
    setOpenedNew(false)
    setOpensSet(true)
    setDateErrors({})
    setFieldErrors({})
    setFormError(null)
    // "Make this repeat" starts off, with a fresh schedule, for every row opened.
    resetRepeat()
    // A loan payment's form amount is the whole payment (principal + interest).
    const intoLoan = isLoanPayment(transaction)
    const total = intoLoan
      ? toTotal(transaction.amount, transaction.transfer_fee)
      : transaction.amount
    setFormData(
      createInitialFormState({
      account_id: transaction.account_id,
        // A shared-full row has no category, allocation or schedule link to edit.
        category_id: isOwnerFull(transaction) ? transaction.category_id ?? undefined : undefined,
        allocation_id: isOwnerFull(transaction) ? transaction.allocation_id ?? undefined : undefined,
        budget_entry_id: isOwnerFull(transaction) ? transaction.budget_entry_id ?? undefined : undefined,
        // With Posted off the box is the planned amount. The stored one isn't shown when it goes on: for an entry that
        // was never posted it is the planned number itself, in the account's currency (STU-996).
        amount: transaction.is_posted ? total : undefined,
        currency: (transaction.currency as CurrencyCode) || fallbackCurrency,
        projected_amount: editFormProjectedAmount(transaction, intoLoan),
        projected_currency:
          (transaction.projected_currency as CurrencyCode) ||
          (transaction.currency as CurrencyCode) ||
          fallbackCurrency,
        original_amount: transaction.original_amount ?? undefined,
        original_currency: (transaction.original_currency as CurrencyCode) ?? undefined,
        exchange_rate: transaction.exchange_rate ?? undefined,
        received_amount: transaction.received_amount ?? undefined,
        transfer_fee: transaction.transfer_fee ?? 0,
      description: transaction.description || '',
      transaction_type: transaction.transaction_type,
      transaction_date: entryDay(transaction.transaction_date),
        posting_date: transaction.posting_date
          ? postingDay(transaction.posting_date) ?? undefined
          : undefined,
        is_posted: transaction.is_posted,
        transfer_from_account_id: transaction.transaction_type === 'transfer'
          ? transaction.transfer_from_account_id ?? transaction.account_id
          : undefined,
        transfer_to_account_id: transaction.transaction_type === 'transfer'
          ? transaction.transfer_to_account_id ?? undefined
          : undefined,
        tag_ids: tagIdsOf(transaction.tags),
      })
    )
    setIsCreateModalOpen(true)
  }

  // The delete runs from the in-app dialog, so a refusal stays there with the server's reason.
  const handleDelete = async (transaction: Transaction) => {
    const description = transactionDescription(transaction)
    const deleted = await askConfirm({
      title: 'Delete transaction?',
      message: description ? `Delete the transaction "${description}"?` : 'Delete this transaction?',
      confirmLabel: 'Delete transaction',
    })
    if (!deleted) return
    if (actionTransaction?.id === transaction.id) {
      closeActionModal()
    }
    // In the background (STU-605): the row is dimmed until the delete settles.
    dispatch(
      outboxActions.enqueued(
        withOpenedVersion(
          {
            ...transactionDelete(transaction.id, description?.trim() || 'Untitled transaction'),
            // Only an entry that is read in full says whether it pays a bill.
            ...(isOwnerFull(transaction) && !transaction.budget_entry_id ? {} : { tags: BILL_TAGS }),
            ...(openerAccountId !== undefined ? { openerAccountId } : {}),
          },
          transaction,
        ),
      ),
    )
  }

  // Posting a row (the action modal's form, and the Due card's Post, which opens it) goes
  // through the save outbox: the modal closes and the row reads "Saving…" until it settles.
  const queuePost = (transaction: Transaction, data: Record<string, unknown>) => {
    const description = transactionDescription(transaction)?.trim() || 'Untitled transaction'
    const marker = dueMarker.current
    const { visible, amount, received, postedOn } = postingFormState
    const draft: HeldPaymentDraft = {
      transaction,
      posting: visible ? { amount, received, postedOn } : null,
      ...(marker !== null ? { checked: true } : {}),
    }
    dispatch(
      outboxActions.enqueued(
        withOpenedVersion(
          {
            clientId: newOutboxId(),
            kind: 'due-action',
            targetId: transaction.id,
            ...(heldPayments ? { form: HELD_PAYMENT_FORM, draft } : { form: 'transaction', draft: null }),
            label: `Posting "${description}"…`,
            description,
            request: { method: 'PUT', url: `transactions/${transaction.id}`, body: marker === null ? data : { ...data, due_marker: marker } },
            tags: TRANSACTION_TAGS,
            viewable: true,
            ...(openerAccountId !== undefined ? { openerAccountId } : {}),
          },
          transaction,
        ),
      ),
    )
    closeActionModal()
  }

  const handleMarkPostedFromModal = async (
    transaction: Transaction,
    actualAmount: number,
    postedOn: string,
    exchangeRate?: number,
    receivedAmount?: number,
  ) => {
    if (isLimited(transaction)) {
      return
    }
    const account = accounts.find((item) => item.id === transaction.account_id)
    const accountCurrency = (account?.currency as CurrencyCode) || fallbackCurrency
    // A loan payment's posted amount is the whole payment; its interest is kept.
    const amount = isLoanPayment(transaction)
      ? toPrincipal(actualAmount, transaction.transfer_fee)
      : actualAmount
    const payload: Record<string, unknown> = {
      is_posted: true,
      // UTC midnight of the chosen day, as the edit form sends a posting date.
      posting_date: new Date(postedOn).toISOString(),
      amount,
      currency: accountCurrency,
      exchange_rate: exchangeRate,
      // A transfer between currencies posts with what the destination received.
      ...(receivedAmount !== undefined ? { received_amount: receivedAmount } : {}),
    }
    queuePost(transaction, payload)
  }

  // Posting or reverting a record the caller may not edit (the account owner resolving
  // a record whose creator lost access) sends the status alone: the API refuses any
  // other field from them.
  // The one figure the row needs besides the status goes with it: `amount` for a foreign
  // pending debit or credit, `received_amount` for a transfer between currencies.
  const handlePostStatusOnly = async (
    transaction: Transaction,
    figure: { amount: number } | { received_amount: number } | null = null,
  ): Promise<string | null> => {
    queuePost(transaction, { is_posted: true, ...(figure ?? {}) })
    return null
  }

  const handleRevertPostedFromModal = async (transaction: Transaction) => {
    // A second press while one is being saved would be refused as made from an outdated copy.
    if (isLimited(transaction) || rowIsLocked(transaction.id)) {
      return
    }
    const account = accounts.find((item) => item.id === transaction.account_id)
    const accountCurrency = (account?.currency as CurrencyCode) || fallbackCurrency
    // A foreign debit or credit keeps its actual figure on revert: the API re-estimates the
    // plan from `projected_amount`, so no amount, currency or rate is sent.
    const face = (transaction.projected_currency as CurrencyCode | undefined) ?? (transaction.currency as CurrencyCode)
    const isForeignFlow = transaction.transaction_type !== 'transfer' && face !== accountCurrency
    const payload: Record<string, unknown> = !transaction.permissions.can_edit || isForeignFlow
      ? { is_posted: false }
      : {
          is_posted: false,
          posting_date: undefined,
          // A loan payment's projected amount is the whole payment; its interest is kept.
          amount:
            transaction.projected_amount != null && isLoanPayment(transaction)
              ? toPrincipal(transaction.projected_amount, transaction.transfer_fee)
              : transaction.projected_amount ?? transaction.amount,
          currency: accountCurrency,
          exchange_rate: undefined,
        }
    // Sent straight away, with no key: the version is the dialog's.
    if (transaction.updated_at !== undefined) payload.expected_updated_at = transaction.updated_at
    clearActionErrors()
    setRevertingId(transaction.id)
    dispatch(outboxActions.rowLocked(transaction.id))
    // The dialog may have closed since, or shown another row, whose own state is left alone.
    const isShown = () => receiptFor.current === transaction.id
    let updatedTransaction: Transaction
    try {
      updatedTransaction = await updateTransaction({ id: transaction.id, data: payload }).unwrap()
    } catch (error) {
      setRevertingId((id) => (id === transaction.id ? null : id))
      dispatch(outboxActions.rowUnlocked(transaction.id))
      if (isStaleCopy(error)) {
        if (!isShown()) return
        setActionOutdated(true)
        setActionError(STALE_COPY)
        return
      }
      console.error('Error reverting transaction:', error)
      if (isShown()) setActionError(apiErrorMessage(error) || 'Could not mark the transaction as not posted. Please try again.')
      return
    }
    // Only this dialog moves on to the new version, with the row it belongs to. Any other copy still reads as posted, and
    // saving it would post the row again, so its next change gets the warning.
    if (isShown()) {
      setActionTransaction(updatedTransaction)
      resetPostingFormState()
    }
    setRevertingId((id) => (id === transaction.id ? null : id))
    dispatch(outboxActions.rowUnlocked(transaction.id))
    onChangedRef.current()
  }

  // The outdated dialog's Load the latest: the row as it is now, in the same dialog. A failed read is said there, and
  // Load the latest stays.
  const handleLoadLatestInModal = async (transaction: Transaction) => {
    const opening = actionOpening.current
    setActionLoadingLatest(true)
    const latest = await readLatestToOpen(dispatch, store, transaction.id)
    if (actionOpening.current !== opening) return
    setActionLoadingLatest(false)
    if ('error' in latest) {
      setActionError(latest.error)
      return
    }
    clearActionErrors()
    setActionTransaction(latest.transaction)
    resetPostingFormState()
    refreshOutdatedLists()
  }

  // What is listed behind an outdated copy is outdated too: read again, as after Mark as not posted.
  const refreshOutdatedLists = () => {
    dispatch(accountingApi.util.invalidateTags(TRANSACTION_TAGS as Parameters<typeof accountingApi.util.invalidateTags>[0]))
    onChangedRef.current()
  }

  /** The posting form a row opens with, or null for one whose status is all there is to send. */
  const postingFormOf = (transaction: DetailedTransaction): PostingFormState | null => {
    const account = accounts.find((item) => item.id === transaction.account_id)
    const accountCurrency = (account?.currency as CurrencyCode) || fallbackCurrency
    const destinationId = transaction.transaction_type === 'transfer' ? transaction.transfer_to_account_id : null
    const destinationCurrency =
      destinationId != null
        ? ((accounts.find((item) => item.id === destinationId) ?? resolvedDestinations[destinationId])?.currency as CurrencyCode | undefined)
        : undefined
    const needsReceived = destinationCurrency !== undefined && destinationCurrency !== accountCurrency
    // Only the status may change: the row's one missing figure is asked for, if it has one.
    if (!transaction.permissions.can_edit) {
      const face = (transaction.projected_currency as CurrencyCode | undefined) ?? (transaction.currency as CurrencyCode)
      const needsAmount = transaction.transaction_type !== 'transfer' && face !== accountCurrency
      const needsStoredReceived = needsReceived && !(transaction.received_amount != null && transaction.received_amount > 0)
      if (!needsAmount && !needsStoredReceived) return null
      return {
        ...emptyPostingForm(accountCurrency),
        visible: true,
        projectedAmount: transaction.projected_amount ?? null,
        projectedCurrency: face,
        needsConversion: needsAmount,
        needsReceived: needsStoredReceived,
        destinationCurrency: destinationCurrency ?? accountCurrency,
        statusOnly: true,
      }
    }
    // A loan payment is posted for its whole amount (principal + interest).
    const projectedAmount =
      transaction.projected_amount ??
      (isLoanPayment(transaction)
        ? toTotal(transaction.amount, transaction.transfer_fee)
        : transaction.amount) ??
      null
    const projectedCurrency =
      (transaction.projected_currency as CurrencyCode) ??
      (transaction.currency as CurrencyCode) ??
      accountCurrency
    const needsConversion = projectedCurrency !== accountCurrency
    const opened: PostingFigures = {
      amount:
        !needsConversion && projectedAmount && projectedAmount > 0
          ? String(projectedAmount)
          : '',
      received: needsReceived && transaction.received_amount != null ? String(transaction.received_amount) : '',
      // Read now, not from the page's cached day, which can lag Manila midnight by a poll.
      postedOn: manilaToday(),
    }
    return {
      ...emptyPostingForm(accountCurrency),
      ...opened,
      opened,
      visible: true,
      error: null,
      projectedAmount,
      projectedCurrency,
      accountCurrency,
      needsConversion,
      needsReceived,
      destinationCurrency: destinationCurrency ?? accountCurrency,
      statusOnly: false,
    }
  }

  const handleInitPostingForm = (transaction: Transaction) => {
    if (isLimited(transaction)) {
      return
    }
    const form = postingFormOf(transaction)
    if (form !== null) {
      setPostingFormState(form)
      return
    }
    setActionError(null)
    void handlePostStatusOnly(transaction).then((message) => {
      if (message) setActionError(message)
    })
  }

  const handleSavePostingForm = async () => {
    if (!actionTransaction) {
      return
    }
    // A status-only post asks for just the one figure the row needs.
    const askAmount = !postingFormState.statusOnly || postingFormState.needsConversion
    const parsed = parseFloat(postingFormState.amount)
    if (askAmount && (Number.isNaN(parsed) || parsed <= 0)) {
      setPostingFormState((prev) => ({
        ...prev,
        error: prev.needsConversion
          ? `Enter the amount in ${prev.accountCurrency} to post this foreign purchase`
          : 'Enter an amount greater than zero.',
      }))
      return
    }
    const received = parseFloat(postingFormState.received)
    if (postingFormState.needsReceived && (Number.isNaN(received) || received <= 0)) {
      setPostingFormState((prev) => ({
        ...prev,
        error: `Enter the amount received in ${prev.destinationCurrency}.`,
      }))
      return
    }
    if (!postingFormState.statusOnly) {
      const dateError =
        postingFormState.postedOn === '' ? 'Choose the date it posted.' : recordDateError(postingFormState.postedOn)
      if (dateError) {
        setPostingFormState((prev) => ({ ...prev, dateError }))
        return
      }
    }
    try {
      if (postingFormState.statusOnly) {
        const message = await handlePostStatusOnly(
          actionTransaction,
          postingFormState.needsConversion ? { amount: parsed } : { received_amount: received },
        )
        if (message) setPostingFormState((prev) => ({ ...prev, error: message }))
        return
      }
      const projectedAmount = postingFormState.projectedAmount
      const exchangeRate =
        projectedAmount && projectedAmount > 0 ? parsed / projectedAmount : undefined
      await handleMarkPostedFromModal(
        actionTransaction,
        parsed,
        postingFormState.postedOn,
        exchangeRate,
        postingFormState.needsReceived ? received : undefined,
      )
      resetPostingFormState()
    } catch (error) {
      // The API's reason ("Enter the amount received", ...) stays in the form.
      setPostingFormState((prev) => ({
        ...prev,
        error: apiErrorMessage(error) || 'Could not mark the transaction as posted. Please try again.',
      }))
    }
  }

  const handleCancelPostingForm = () => {
    resetPostingFormState()
  }

  // A held payment that came back: its action dialog opens at once with the row as it was sent, and waits while the row
  // and its marker are read again. What is pressed next is sent with those.
  const bringBackHeld = async (sent: Transaction, back: Parameters<typeof heldReturn>[0]) => {
    replaceOthers()
    resetForm()
    setIsCreateModalOpen(false)
    openActionModal(sent)
    setHeldBack(heldReturn(back))
    await readHeldBack(sent.id, back.checked)
  }
  const readHeldBack = async (id: number, checked: boolean) => {
    const opening = actionOpening.current
    const read = await readHeldPayment(dispatch, store, id, checked)
    if (actionOpening.current !== opening) return
    if ('error' in read) {
      setHeldBack((prev) => prev && { ...prev, failure: read.error, retrying: false })
      return
    }
    dueMarker.current = read.marker
    setActionTransaction(read.transaction)
    setHeldBack((prev) => prev && { ...prev, phase: 'read', marked: read.marker !== null, failure: null, retrying: false })
  }
  const handleRetryHeldBack = () => {
    if (heldBack === null || actionTransaction === null) return
    setHeldBack({ ...heldBack, retrying: true })
    void readHeldBack(actionTransaction.id, heldBack.checked)
  }
  useEffect(() => {
    if (!heldPayments || editEntry?.form !== HELD_PAYMENT_FORM || editEntry.draft === null) return
    if (isAccountsLoading || isCategoriesLoading) return
    const { transaction, posting, checked = false } = editEntry.draft as HeldPaymentDraft
    const refused = editEntry.error
    dispatch(outboxActions.editHandled(editEntry.clientId))
    void bringBackHeld(transaction, {
      posting,
      checked,
      error: refused?.superseded
        ? 'This payment was changed again after this. Posting it applies these values over that change.'
        : apiErrorMessage(refused?.raw) || refused?.message || 'Could not mark the transaction as posted. Please try again.',
      changed: readDueChanged(refused?.raw),
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per request; the openers are read as they are
  }, [editEntry, isAccountsLoading, isCategoriesLoading, dispatch, heldPayments])
  // Once the row is read and classified, the posting form opens on it with what was typed.
  useEffect(() => {
    if (heldBack?.phase !== 'read' || actionTransaction === null || actionLoanStatus === 'pending') return
    setHeldBack({ ...heldBack, phase: 'ready' })
    if (actionOnlyClose || isLimited(actionTransaction) || actionTransaction.is_posted || !actionTransaction.permissions.can_post) return
    const form = postingFormOf(actionTransaction)
    if (form === null) {
      setActionError(heldBack.error)
      return
    }
    const typed = heldBack.posting
    setPostingFormState({
      ...form,
      ...(typed ? { amount: typed.amount, received: typed.received, postedOn: typed.postedOn || form.postedOn } : {}),
      error: heldBack.error,
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each payment brought back
  }, [heldBack, actionTransaction, actionLoanStatus])

  const openEditFromModal = (transaction: Transaction) =>
    heldDetails.ask(() => {
      closeActionModal()
      handleEdit(transaction)
    })

  // Opens a row as a `?edit=<id>` link does: its form when the caller may edit it and it is classified, else its
  // action modal, which locks a pending or unavailable loan destination, or a row being changed outside the queue, and
  // shows only the permitted actions.
  const openTransaction = (transaction: Transaction) => {
    const status = loanPaymentStatus(transaction)
    // `handleEdit` itself refuses only a Limited row, so the edit right is checked here.
    if (
      !isLimited(transaction) &&
      transaction.permissions.can_edit &&
      !rowIsLocked(transaction.id) &&
      (status === 'loan' || status === 'not_loan')
    ) {
      handleEdit(transaction)
    } else {
      openActionModal(transaction)
    }
  }

  // The toast's Load the latest (STU-973): the row just read opens here, on the page the outdated change was made on,
  // and that change is dropped.
  const latestRequest = useSelector((state: RootState) => {
    const request = state.outbox.latestRequest
    // Sent again or superseded before a page could open it: there is nothing to open.
    return request && state.outbox.entries.some((e) => e.clientId === request.clientId && e.error?.stale) ? request : null
  })
  // A held payment posted on Plans is opened there; its account pages' and Activity's openers leave it alone.
  const latestHeld = useSelector((state: RootState) =>
    latestRequest === null ? undefined : state.outbox.entries.find((e) => e.clientId === latestRequest.clientId && e.form === HELD_PAYMENT_FORM),
  )
  useEffect(() => {
    if (latestRequest === null || newEntries || (latestRequest.accountId ?? undefined) !== openerAccountId) return
    if ((latestHeld !== undefined) !== heldPayments || isAccountsLoading || isCategoriesLoading) return
    if (latestHeld !== undefined) {
      const { checked = false } = latestHeld.draft as HeldPaymentDraft
      dispatch(outboxActions.latestHandled(latestRequest.clientId))
      void bringBackHeld(latestRequest.transaction, { posting: null, checked, error: null, changed: null })
      refreshOutdatedLists()
      return
    }
    if (!formShown) return
    dispatch(outboxActions.latestHandled(latestRequest.clientId))
    replaceOthers()
    resetForm()
    setIsCreateModalOpen(false)
    closeActionModal()
    openTransaction(latestRequest.transaction)
    refreshOutdatedLists()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per request; the openers are read as they are
  }, [latestRequest, latestHeld, isAccountsLoading, isCategoriesLoading, dispatch, openerAccountId, formShown, newEntries, heldPayments])

  const actionModalMeta = useMemo(() => {
    if (!actionTransaction) {
      return null
    }
    const date = transactionDate(actionTransaction)
    // A Limited row has no posting date; its status alone says whether it is posted.
    const postingDate = isLimited(actionTransaction) ? undefined : actionTransaction.posting_date
    // A posting date reads as its Manila day, whatever the browser's zone.
    const postedDay = postingDate ? postingDay(postingDate) : null
    return {
      transactionDate: formatEntryDate(date),
      transactionRelative: relativeEntryDay(date, today),
      postingDate: postingDate
        ? postedDay
          ? formatEntryDate(postedDay)
          : 'Invalid date'
        : isLimited(actionTransaction) && actionTransaction.is_posted
        ? 'Posted'
        : 'Not posted',
      postingRelative: postedDay ? relativeEntryDay(postedDay, today) : null,
      typeLabel: TRANSACTION_TYPE_LABELS[actionTransaction.transaction_type],
    }
  }, [actionTransaction, today])

  const actionMeta = useMemo(() => (actionTransaction ? getTransactionMeta(actionTransaction) : null), [actionTransaction, getTransactionMeta])

  const actionTransferMeta = useMemo(() => {
    if (!actionTransaction || actionTransaction.transaction_type !== 'transfer') {
      return null
    }
    return getTransactionMeta(actionTransaction)
  }, [actionTransaction, getTransactionMeta])

  const actionSchedule = actionMeta?.budgetEntry ?? null

  const handleBudgetEntrySelect = (entry: FullBudgetEntry | undefined) => {
    if (!entry) {
      setFormData((prev) => ({
        ...prev,
        budget_entry_id: undefined,
      }))
      return
    }

    // A link to an existing entry and Repeat or Installment (a new entry) exclude each other.
    setRepeatOn(false)
    setInstallment((prev) => ({ ...prev, on: false, total: '' }))
    setFormData((prev) => {
      const updated: TransactionFormState = { ...onAccount(prev, entry.account_id ?? prev.account_id), budget_entry_id: entry.id }

      if (entry.category_id) {
        updated.category_id = entry.category_id
      }
      if (entry.allocation_id) {
        updated.allocation_id = entry.allocation_id
      }
      if (!prev.description && entry.description) {
        updated.description = entry.description
      }
      // The next occurrence's own amount (the last of an installment bills its final_amount), from the API.
      // It fills an empty box, and only one in its own currency: a number never changes its meaning (STU-996).
      const occurrenceAmount = entry.next_occurrence_amount ?? entry.amount
      const field = amountField(prev.is_posted)
      const boxCurrency = prev.is_posted ? updated.currency : updated.projected_currency
      if (occurrenceAmount && !((prev[field] ?? 0) > 0) && (entry.currency || boxCurrency) === boxCurrency) updated[field] = occurrenceAmount
      return updated
    })
  }

  // `onClose`: once no dialog is open any more. Swapping the action modal for the form (Edit transaction) is not a close.
  const anyDialogOpen = isCreateModalOpen || isActionModalOpen
  const dialogWasOpen = useRef(anyDialogOpen)
  useEffect(() => {
    if (dialogWasOpen.current && !anyDialogOpen) onCloseRef.current?.()
    dialogWasOpen.current = anyDialogOpen
  }, [anyDialogOpen, onCloseRef])

  // One form at a time, whoever opens it: what a toast reopens elsewhere puts away what is open here.
  const putAway = useLatestRef(() => {
    if (!anyDialogOpen) return
    onReplacedRef.current?.()
    // Not a close: whoever took its place has the focus, and the page stays as it is.
    dialogWasOpen.current = false
    closeForm()
    closeActionModal()
  })
  useEffect(() => {
    const opener = () => putAway.current()
    ownOpener.current = opener
    openers.add(opener)
    return () => void openers.delete(opener)
  }, [putAway])

  // While the form takes no changes its fields stay enabled, so the focus and a phone's keyboard stay. What they ask for
  // goes nowhere, and they show what was sent.
  const unlessLocked = <A extends unknown[]>(change: (...args: A) => void) => (...args: A): void => {
    if (!entrySave.isLocked()) change(...args)
  }
  const noticeSays = { waiting: 'Saving', saved: 'Saved', unanswered: 'Not confirmed:', refused: 'Not saved:', changed: 'Not saved:', gone: null }[noticeOutcome]
  // After no answer the form says so in its error line.
  const shownNotice =
    notice === null || noticeSays === null || entrySave.save?.step === 'unanswered'
      ? null
      : { text: `${noticeSays} "${notice.name}"${noticeOutcome === 'waiting' ? '…' : ''}`, failed: noticeOutcome !== 'waiting' && noticeOutcome !== 'saved' }

  return {
    isCreateModalOpen,
    openNew,
    closeForm,
    editingTransaction,
    isActionModalOpen,
    actionTransaction,
    isReceiptLoading,
    receipt,
    receiptError,
    isReceiptUploading,
    receiptFile,
    setReceiptFile,
    receiptUploadError,
    setReceiptUploadError,
    receiptUploaded,
    setReceiptUploaded,
    receiptInputKey,
    postedTouched,
    setPostedTouched: unlessLocked(setPostedTouched),
    postingDateTouched,
    setPostingDateTouched: unlessLocked(setPostingDateTouched),
    dateErrors,
    setDateErrors: unlessLocked(setDateErrors),
    transactionDateInput,
    postingDateInput,
    fieldErrors,
    setFieldErrors: unlessLocked(setFieldErrors),
    actionError,
    actionOutdated,
    actionLoadingLatest,
    formError,
    repeatErrors,
    repeatError,
    repeatUnavailable,
    installment,
    installmentErrors,
    installmentError,
    entrySave: entrySave.save,
    notice: shownNotice,
    submitterRef,
    deferRefreshing,
    transactionForm,
    moreOpen,
    setMoreOpen,
    moreSet,
    openedNew,
    recentUsable,
    fillFromRecent: unlessLocked(fillFromRecent),
    postingFormState,
    setPostingFormState,
    formData,
    setFormData: unlessLocked(setFormData),
    markChanged: unlessLocked(markChanged),
    autofillResetKey,
    currencyOptions,
    writableAccounts,
    writableAccountGroups,
    // What the form holds that can be lost, for its window.
    heldEntry,
    transferDestinationOptions,
    transferDestinationGroups,
    matchingBudgetEntries,
    budgetEntriesLoading,
    selectedBudgetEntry,
    unlinkNote,
    visibleCategories,
    editFormHint,
    postingFormHint,
    repeatBlockedReason,
    offerRepeat,
    repeatActive,
    repeatSchedule,
    repeatState,
    repeatPreview,
    repeatSettlement,
    changeRepeat: unlessLocked(changeRepeat),
    offerInstallment,
    installmentActive,
    firstCharge,
    installmentDeferral,
    installmentPreview,
    changeInstallment,
    toggleInstallment: unlessLocked(toggleInstallment),
    toggleRepeat: unlessLocked(toggleRepeat),
    actionLoanStatus,
    actionLocked,
    actionBusy,
    actionReverting,
    actionPermissions,
    heldBack,
    heldDetails,
    actionOnlyClose,
    handleRetryHeldBack,
    destinationTransferFee,
    transferIntoLoan,
    contextHint,
    crossCurrencyTransfer,
    destinationCurrency,
    formCurrency,
    amountCurrency,
    typeAmount: unlessLocked(typeAmount),
    pickCurrency: unlessLocked(pickCurrency),
    handleAccountSelect: unlessLocked(handleAccountSelect),
    applyAutofill,
    handleTypeChange: unlessLocked(handleTypeChange),
    openActionModal,
    handleUploadReceipt,
    handleViewReceipt,
    setPostedState: unlessLocked(setPostedState),
    handleInvalidCapture,
    handleSubmit,
    handleEdit,
    handleDelete,
    handleRevertPostedFromModal,
    handleLoadLatestInModal,
    handleInitPostingForm,
    handleSavePostingForm,
    handleCancelPostingForm,
    openEditFromModal,
    actionModalMeta,
    actionMeta,
    actionTransferMeta,
    actionSchedule,
    handleBudgetEntrySelect: unlessLocked(handleBudgetEntrySelect),
    openTransaction,
    today,
    recentAccounts,
    recentCategories,
  }
}

/** What `useTransactionDialogs` returns: the openers, and the state the dialog components render from. */
export type TransactionDialogs = ReturnType<typeof useTransactionDialogs>
