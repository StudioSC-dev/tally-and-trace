import { createFileRoute, useCanGoBack, useNavigate, useRouter } from '@tanstack/react-router'
import { useLazyGetTransactionsQuery, useGetAccountsQuery, useLazyGetAccountQuery, useGetCategoriesQuery, useGetBudgetEntriesQuery, useGetTransactionQuery, useUpdateTransactionMutation, useFetchReceiptMutation, useUploadReceiptMutation, useGetTagsQuery } from '../store/api'
import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import type {
  Account,
  Transaction,
  FullBudgetEntry,
  FullTransaction,
  RecordPermissions,
  SharedFullTransaction,
} from '../store/api'
import { ordinalDay, entryDay, DEFAULT_SETTLEMENT, canMakeRepeat, formatCadenceLabel, editFormProjectedAmount, fieldErrorProps, repeatFieldControl, repeatingRefusal, repeatScheduleOf, scheduleRequest, schedulePreview, scheduleState, settlementControlState, formatEntryDate, isLimited, isOwnerFull, isSharedFull, listBounds, localToday, manilaToday, pageWindow, scheduledRange, postedCycleHint, postingDateField, postingDay, RECORD_DATE_MIN, recordDateError, recordDateMax, relativeEntryDay, rowAmount, toTotal, transactionDate, transactionDescription, transactionStatus, transferAccountFields, withoutError, completionShown, pendingTargets } from '@tally-trace/shared'
import { AUTOFILL_FIELDS, accountPickerGroups, autofillForm, cleanFormForType } from '@tally-trace/shared'
import { cappedPaymentDays, centavosToAmount, deferredCloses, firstChargeLabel, installmentInput, installmentScheduleDraft, statementCloseDay, statementCycleClose, toWireWallTime } from '@tally-trace/shared'
import type { AutofillField, DescriptionSuggestion, TypeFits } from '@tally-trace/shared'
import type { BudgetEntryInput, FieldErrors, ListRange, OutboxKind, OutboxRequest, RepeatingTransactionInput, ScheduleContext, ScheduleDraft, StatementCycleSettings, TransactionStatus } from '@tally-trace/shared'
import { apiErrorMessage, apiErrorStatus } from '../utils/apiError'
import { useConfirm } from '../hooks/useConfirm'
import { useToast } from '../hooks/useToast'
import { useLatestRef, useRequestGeneration } from '../hooks/useRequestGeneration'
import { useManilaDay } from '../hooks/useManilaDay'
import { useToday } from '../hooks/useToday'
import { useAuth } from '../contexts/AuthContext'
import { createdByLabel, foldFacts, isSharedAccount, viewerDisplayName } from '../utils/createdBy'
import { currentSessionGeneration } from '../store/baseQuery'
import type { AppDispatch, RootState } from '../store'
import { newOutboxId, outboxActions } from '../store/outbox'
import { INSTALLMENT_PLAN_FORM, INSTALLMENT_PLAN_TAGS, TRANSACTION_TAGS, transactionDelete } from '../store/outboxForms'
import { formatCurrency, getCurrencySymbol, CurrencyCode, CURRENCY_CONFIGS } from '../utils/currency'
import { amountClass, formatAmount } from '../utils/amount'
import type { AmountKind } from '../utils/amount'
import { SpendingBreakdownDialog } from '../components/SpendingBreakdownDialog'
import { ListSheet } from '../components/ListSheet'
import { PageHeader } from '../components/PageHeader'
import { Row } from '../components/Row'
import { TagFilter } from '../components/TagFilter'
import { TagPicker } from '../components/TagPicker'
import type { ScheduleFieldKey } from '../components/RecurringScheduleFields'
import { RepeatSection } from '../components/transactions/RepeatSection'
import { DescriptionAutofillInput } from '../components/transactions/DescriptionAutofillInput'
import type { RepeatErrorKey } from '../components/transactions/RepeatSection'
import { InstallmentSection, InstallmentFieldError } from '../components/transactions/InstallmentSection'
import type { InstallmentDeferral, InstallmentPreview } from '../components/transactions/InstallmentSection'
import { installmentErrorProps } from '../components/transactions/installmentField'
import type { InstallmentField } from '../components/transactions/installmentField'
import { CategoryPicker } from '../components/GroupedPicker'
import { AccountMultiSelect } from '../components/AccountMultiSelect'
import { AccountSelect } from '../components/AccountSelect'
import { OverlayHostContext, useOverlayHostSurface } from '../components/OverlayHost'
import { useRecentPicks } from '../hooks/useRecentPicks'
import { DueAndOverdueSection } from '../components/transactions/DueAndOverdueSection'
import type { TransactionOffer } from '../components/transactions/DueAndOverdueSection'
import { ScheduledView } from '../components/transactions/ScheduledView'
import { tagIdsIfChanged, tagIdsOf } from '../utils/tags'
import { keepsRetainedActual } from '../utils/retainedActual'
import { SlowReload, Spinner } from '../components/Loading'
import { Segment, SegmentedControl } from '../components/SegmentedControl'
import { withSelection } from '../utils/selection'
import { isLatestPeriod, periodRange, shownYear, stepPeriod, switchPeriod } from '../utils/period'
import type { Period } from '../utils/period'
import { Button } from '../components/Button'
import { Icon } from '../components/Icon'
import { RowAccountMark } from '../components/bankLogo/BankMark'
import { hasRowMark } from '../components/bankLogo/banks'
import { StatusText } from '../components/StatusText'
import type { StatusTone } from '../components/StatusText'

/**
 * What a lookup for a card network logo (STU-813) failed under: no answer of the Due card's read. The first answer the
 * Due card checks that account under, as a transfer's destination, takes the failure as its own and asks no more, so
 * an account is asked for once until the Due card's next answer (or the lists' refresh).
 */
const LOGO_LOOKUP: unique symbol = Symbol('logo lookup')
type LookupAnswer = string | undefined | typeof LOGO_LOOKUP

/**
 * The accounts a row shows the caller (STU-813): a Limited row's visible references (a redacted one has no id), every
 * other row's account and its transfer's ends.
 */
const rowAccountIds = (transaction: Transaction): (number | null | undefined)[] =>
  isLimited(transaction)
    ? [transaction.account?.id, transaction.counterpart?.id]
    : [transaction.account_id, transaction.transfer_from_account_id, transaction.transfer_to_account_id]

const TRANSACTION_TYPE_LABELS: Record<Transaction['transaction_type'], string> = {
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

// The API takes at most this many category names per request.
const MAX_CATEGORY_NAMES = 50

// A receipt or invoice given as an external link: an http(s) URL only, so a stored
// upload (shown as `/api/...`) or any other scheme is never rendered as a link.
const externalLink = (value: string | null | undefined): string | null => {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
  } catch {
    return null
  }
}

const formatDateWithOrdinal = (date: Date) => {
  if (Number.isNaN(date.getTime())) {
    return 'Invalid date'
  }
  const month = new Intl.DateTimeFormat('en-US', { month: 'short' }).format(date)
  const day = date.getDate()
  const year = date.getFullYear()
  return `${month} ${ordinalDay(day)}, ${year}`
}

// An unposted row is Pending once its day has come and Planned before; see `transactionStatus`.
const STATUS_LABELS: Record<TransactionStatus, string> = { posted: 'Posted', pending: 'Pending', planned: 'Planned' }
const STATUS_TEXT_CLASSES: Record<TransactionStatus, string> = { posted: 'text-ok', pending: 'text-warn', planned: 'text-muted' }
/** A row's status as a dot and a word: Posted is done (ok); Pending and Planned stay quiet captions (STU-743). */
const ROW_STATUS_TONES: Record<TransactionStatus, StatusTone> = { posted: 'ok', pending: 'muted', planned: 'muted' }

/**
 * On a phone, a row that shows an account mark lays its meta out across the row's full width under the title and the
 * amount (`Row`'s `wideMeta`), so a wide amount never cuts the date, and puts its marks and names on a line of their
 * own after the date and before any tags (STU-815). From `sm` up they stay on the meta line.
 */
const MARKED_LINE = 'max-sm:basis-full'

const PAGE_SIZES = [25, 50, 100] as const
type PageSize = (typeof PAGE_SIZES)[number]
const PAGE_SIZE_STORAGE_KEY = 'transactions.pageSize'
const SEARCH_DEBOUNCE_MS = 450

const readStoredPageSize = (): PageSize => {
  try {
    const stored = Number(localStorage.getItem(PAGE_SIZE_STORAGE_KEY))
    return PAGE_SIZES.find((size) => size === stored) ?? PAGE_SIZES[0]
  } catch {
    return PAGE_SIZES[0]
  }
}

type TransactionQuery = {
  account_ids?: number[]
  category_names?: string[]
  uncategorized?: boolean
  entered_by?: 'me'
  transaction_types?: string[]
  start_date?: string
  end_date?: string
  search?: string
  tag?: number
  limit?: number
  offset?: number
}

/** A list range as the API's date filters; an open end sends nothing. */
const rangeParams = (range: ListRange): TransactionQuery => ({
  ...(range.start !== undefined ? { start_date: range.start } : {}),
  ...(range.end !== undefined ? { end_date: range.end } : {}),
})

/** Page numbers to show, with 0 standing for a gap: 1 … 4 5 6 … 12. */
const pageItems = (pages: number, page: number): number[] => {
  const wanted = new Set([1, pages, page - 1, page, page + 1])
  const shown = [...wanted].filter((value) => value >= 1 && value <= pages).sort((a, b) => a - b)
  const items: number[] = []
  shown.forEach((value, index) => {
    const previous = shown[index - 1]
    if (previous !== undefined && value - previous > 1) {
      items.push(0)
    }
    items.push(value)
  })
  return items
}

const getMonthStart = (date: Date) => new Date(date.getFullYear(), date.getMonth(), 1)

const getMonthEnd = (date: Date) => new Date(date.getFullYear(), date.getMonth() + 1, 0)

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
type LoanPaymentStatus = 'loan' | 'not_loan' | 'pending' | 'unavailable'

// Editing, posting or reverting a row waits until it is classified; a row whose destination can't be found is read-only.
const lockedBy = (status: LoanPaymentStatus): boolean => status === 'pending' || status === 'unavailable'

const NO_PERMISSIONS: RecordPermissions = {
  can_edit: false,
  can_delete: false,
  can_post: false,
  can_revert: false,
  can_tag: false,
}

const DESTINATION_UNAVAILABLE =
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
type TransactionField = (typeof TRANSACTION_FIELDS)[number]
const isTransactionField = (key: string | undefined): key is TransactionField =>
  (TRANSACTION_FIELDS as readonly string[]).includes(key ?? '')
const fieldErrorId = (key: TransactionField) => `transaction-${key}-error`
const withoutErrors = (errors: FieldErrors<TransactionField>, keys: TransactionField[]) =>
  keys.reduce((rest, key) => withoutError(rest, key), errors)

function FieldErrorText({ field, message }: { field: TransactionField; message: string | undefined }) {
  if (!message) return null
  return (
    <p id={fieldErrorId(field)} className="mt-1 text-xs text-danger" role="alert" data-testid={`field-error-${field}`}>
      {message}
    </p>
  )
}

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

const REPEAT_CARD_TRANSFER = "A recurring transfer can't be paid into or funded from a credit card"
// An API from before POST /transactions/repeating answers 405 during a deploy (its
// /transactions/{id} routes take no POST), or a bare 404 "Not Found" with no such route. A
// 404 with any other detail ("Account not found") is a refusal, shown on the form's line.
const REPEAT_UNAVAILABLE = "Repeat isn't available right now; the app may be updating. Try again, or turn Repeat off to save it once."
// The same for Edit's "Make this repeat" (POST /transactions/{id}/repeat, STU-585).
const REPEAT_EDIT_UNAVAILABLE = "Repeat isn't available right now; the app may be updating. Try again, or turn Make this repeat off to save your changes."

const formatMonthYear = (date: Date) =>
  date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })

const formatDateInput = (date: Date) => {
  const year = date.getFullYear()
  const month = `${date.getMonth() + 1}`.padStart(2, '0')
  const day = `${date.getDate()}`.padStart(2, '0')
  return `${year}-${month}-${day}`
}

const parseDateInput = (value: string) => {
  const [year, month, day] = value.split('-').map(Number)
  return new Date(year, (month || 1) - 1, day || 1)
}

export const Route = createFileRoute('/transactions')({
  component: TransactionsPage,
  // `?edit=<id>` opens that transaction; `from=dashboard` goes back there when it closes.
  // `?view=scheduled` lists what is coming after today instead of the month, so a reload or a link keeps it.
  validateSearch: (search: Record<string, unknown>): { edit?: number; from?: 'dashboard'; view?: 'scheduled' } => {
    const edit = Number(search.edit)
    return {
      edit: Number.isInteger(edit) && edit > 0 ? edit : undefined,
      from: search.from === 'dashboard' ? 'dashboard' : undefined,
      view: search.view === 'scheduled' ? 'scheduled' : undefined,
    }
  },
})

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
const INSTALLMENT_UNAVAILABLE = "Installments aren't available right now; the app may be updating. Try again in a moment."

/** A display-only "Saving…" row in the main list: built from what was typed, it feeds no total. */
type PendingListRow = {
  key: string
  date: string
  description: string
  amount: string
  account: string
  /** `failed`: refused or not confirmed; a refusal's row reopens its form on click. */
  state: 'saving' | 'failed'
  editClientId: string | null
}

/**
 * Tailwind's `sm` query, as the layout's `sm:` classes read it. Below `sm` is its exact complement, never a max-width
 * query: at a fractional width the two can disagree with each other.
 */
const SM = '(min-width: 640px)'

/** Whether the viewport is below `sm` now, kept current: on a phone the period switch moves to the top row (STU-825, D9). */
function useBelowSm(): boolean {
  const [below, setBelow] = useState(() => typeof window.matchMedia === 'function' && !window.matchMedia(SM).matches)
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const media = window.matchMedia(SM)
    const update = () => setBelow(!media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  return below
}

/**
 * Places the "Saving…" rows among a date-descending page of rows: before the first row dated
 * earlier. A row dated before the whole page goes at its end only on the last page, and one
 * dated after it only on page 1, so it shows on the page it will land on.
 */
function withPendingRows(rows: Transaction[], pending: PendingListRow[], page: number, lastPage: boolean) {
  type Item = { kind: 'row'; row: Transaction } | { kind: 'pending'; row: PendingListRow }
  const items: Item[] = rows.map((row) => ({ kind: 'row', row }))
  const firstDay = rows.length > 0 ? transactionDate(rows[0]) : null
  for (const p of pending) {
    if (firstDay !== null && p.date > firstDay && page !== 1) continue
    const at = items.findIndex((item) => item.kind === 'row' && transactionDate(item.row) < p.date)
    if (at === -1) {
      if (lastPage || rows.length === 0) items.push({ kind: 'pending', row: p })
      continue
    }
    items.splice(at, 0, { kind: 'pending', row: p })
  }
  return items
}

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
  dateError: null,
})

export function TransactionsPage() {
  const { user, isAuthenticated, isLoading: authLoading } = useAuth()
  const navigate = useNavigate()
  const fallbackCurrency = (user?.default_currency as CurrencyCode) || 'PHP'

  useEffect(() => {
    if (!authLoading && !isAuthenticated) {
      navigate({ to: '/login', search: { message: undefined } })
    }
  }, [isAuthenticated, authLoading, navigate])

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
  const [dateErrors, setDateErrors] = useState<{ transaction_date?: string | undefined; posting_date?: string | undefined }>({})
  const transactionDateInput = useRef<HTMLInputElement>(null)
  const postingDateInput = useRef<HTMLInputElement>(null)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<TransactionField>>({})
  // A failed action from the action modal (mark not posted, a status-only post) shows here.
  const [actionError, setActionError] = useState<string | null>(null)
  const askConfirm = useConfirm()
  const showToast = useToast()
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
  // A save is queued in the save outbox (STU-605) and runs in the background: the dialog closes
  // at once, or clears for the next entry. The ref guards a second submit in the same tick.
  const saveInFlight = useRef(false)
  // True while the future-date confirmation (STU-836) is open: the form is frozen at what was submitted, so a late
  // description autofill is dropped instead of changing it behind the dialog.
  const confirmingDate = useRef(false)
  const dispatch = useDispatch<AppDispatch>()
  // The line confirming the last "Save and add another".
  const [savedNotice, setSavedNotice] = useState<string | null>(null)
  // `selector`: a refused save's field, focused once its form has reopened (the toast's Edit).
  const [focusRequest, setFocusRequest] = useState<{ n: number; to: 'description' | 'submitter' | { selector: string } } | null>(null)
  const focusSeq = useRef(0)
  const focusHandled = useRef(0)
  // The submit button the current attempt was made with.
  const submitterRef = useRef<HTMLElement | null>(null)
  // A refused save reopened by the toast's Edit: its error is shown once the form has rendered.
  const [pendingRefusal, setPendingRefusal] = useState<{ error: unknown; repeat: boolean; plan: boolean; superseded: boolean } | null>(null)
  // A refused plan reopened by Edit fetches the card's close settings again: until they are
  // applied, neither the buttons nor Enter submit (the stale anchor would be sent again). The ref
  // names the refresh in flight (0: none); a reset form drops it.
  const [deferRefreshing, setDeferRefreshing] = useState(false)
  const deferRefresh = useRef(0)
  const deferRefreshSeq = useRef(0)
  const transactionForm = useRef<HTMLFormElement>(null)
  // The controls the browser flagged in one submit attempt, in tree order.
  const invalidControls = useRef<Array<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>>([])
  const receiptFor = useRef<number | null>(null)
  // The object URL is owned here, not by `receipt` state, so one accepted
  // before its state commits is still revoked.
  const receiptUrl = useRef<string | null>(null)
  const releaseReceiptUrl = useCallback(() => {
    if (receiptUrl.current) URL.revokeObjectURL(receiptUrl.current)
    receiptUrl.current = null
  }, [])
  // A result that lands after the page unmounts must find no pending request.
  useEffect(() => () => {
    receiptFor.current = null
    releaseReceiptUrl()
  }, [releaseReceiptUrl])
  const [postingFormState, setPostingFormState] = useState<PostingFormState>(emptyPostingForm(fallbackCurrency))
  const [searchTerm, setSearchTerm] = useState('')
  const [showFilters, setShowFilters] = useState(false)
  const [isBreakdownOpen, setIsBreakdownOpen] = useState(false)
  const [selectedAccountIds, setSelectedAccountIds] = useState<number[]>([])
  const [selectedCategoryNames, setSelectedCategoryNames] = useState<string[]>([])
  const [filterUncategorized, setFilterUncategorized] = useState(false)
  const [enteredBy, setEnteredBy] = useState<'everyone' | 'me'>('everyone')
  const [selectedTypes, setSelectedTypes] = useState<Transaction['transaction_type'][]>([])
  const [selectedTag, setSelectedTag] = useState<number | undefined>(undefined)
  // The Scheduled view's own range: empty means the default (tomorrow, through a year ahead).
  const { view } = Route.useSearch()
  // The day every list membership is decided on: Manila's, the server's day. The main list
  // ends on it, the Due card keeps it and earlier and its Upcoming tab starts after it, so an
  // item is in one section whatever the viewer's time zone. A new Manila day refetches.
  const partitionDay = useManilaDay()
  const isScheduled = view === 'scheduled'
  const [scheduledFrom, setScheduledFrom] = useState('')
  const [scheduledThrough, setScheduledThrough] = useState('')
  const resetPostingFormState = useCallback(() => {
    setPostingFormState(emptyPostingForm(fallbackCurrency))
  }, [fallbackCurrency])
  const defaultMonthStartRef = useRef(getMonthStart(new Date()))
  const defaultMonthEndRef = useRef(getMonthEnd(defaultMonthStartRef.current))
  const [currentMonth, setCurrentMonth] = useState<Date>(defaultMonthStartRef.current)
  // Month or Year (STU-825): Month on every load and after Reset filters. `currentMonth` anchors either.
  const [period, setPeriod] = useState<Period>('month')
  const [startDate, setStartDate] = useState<string>(() => formatDateInput(defaultMonthStartRef.current))
  const [endDate, setEndDate] = useState<string>(() => formatDateInput(defaultMonthEndRef.current))
  const [isCustomRange, setIsCustomRange] = useState(false)
  const [formData, setFormData] = useState<TransactionFormState>(() => createInitialFormState())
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
  const transactionTypeOptions = useMemo(
    () => [
      { value: 'credit' as Transaction['transaction_type'], label: 'Income' },
      { value: 'debit' as Transaction['transaction_type'], label: 'Expense' },
      { value: 'transfer' as Transaction['transaction_type'], label: 'Transfer' },
    ],
    []
  )
  const resetFilters = useCallback(() => {
    const freshStart = getMonthStart(new Date())
    const freshEnd = getMonthEnd(freshStart)
    defaultMonthStartRef.current = freshStart
    defaultMonthEndRef.current = freshEnd
    setSearchTerm('')
    setSelectedAccountIds((prev) => (prev.length ? [] : prev))
    setSelectedCategoryNames((prev) => (prev.length ? [] : prev))
    setFilterUncategorized(false)
    setEnteredBy('everyone')
    setSelectedTypes((prev) => (prev.length ? [] : prev))
    setSelectedTag(undefined)
    setScheduledFrom('')
    setScheduledThrough('')
    setPeriod('month')
    setCurrentMonth(freshStart)
    setStartDate(formatDateInput(freshStart))
    setEndDate(formatDateInput(freshEnd))
    setIsCustomRange(false)
  }, [])

  const defaultMonthStartString = formatDateInput(defaultMonthStartRef.current)
  const defaultMonthEndString = formatDateInput(defaultMonthEndRef.current)

  // The spending breakdown's Uncategorized row sets both, which read as one "No category" chip.
  const isDrilledUncategorized =
    filterUncategorized && selectedCategoryNames.length === 1 && selectedCategoryNames[0] === 'Uncategorized'

  const hasActiveFilters = useMemo(
    () =>
      Boolean(
        searchTerm.trim() ||
          selectedAccountIds.length ||
          selectedCategoryNames.length ||
          filterUncategorized ||
          enteredBy !== 'everyone' ||
          selectedTypes.length ||
          selectedTag !== undefined ||
          (isScheduled
            ? scheduledFrom !== '' || scheduledThrough !== ''
            : isCustomRange || startDate !== defaultMonthStartString || endDate !== defaultMonthEndString)
      ),
    [
      searchTerm,
      selectedAccountIds,
      selectedCategoryNames,
      filterUncategorized,
      enteredBy,
      selectedTypes,
      selectedTag,
      isCustomRange,
      isScheduled,
      scheduledFrom,
      scheduledThrough,
      startDate,
      endDate,
      defaultMonthStartString,
      defaultMonthEndString,
    ]
  )

  // A filter set inside the Filters panel (the search and the month show in the toolbar itself): while one is on and the
  // panel is closed, the active-filter row under the toolbar offers Reset filters. The open panel has its own.
  const hasPanelFilters =
    selectedAccountIds.length > 0 ||
    selectedCategoryNames.length > 0 ||
    filterUncategorized ||
    enteredBy !== 'everyone' ||
    selectedTypes.length > 0 ||
    selectedTag !== undefined ||
    (isScheduled ? scheduledFrom !== '' || scheduledThrough !== '' : isCustomRange)

  const dateRangeSummary = useMemo(() => {
    if (isScheduled) {
      const scheduled = scheduledRange(partitionDay, scheduledFrom, scheduledThrough)
      return `${formatDateWithOrdinal(parseDateInput(scheduled.start))} to ${formatDateWithOrdinal(parseDateInput(scheduled.end))}`
    }
    if (!startDate && !endDate) {
      return 'All dates'
    }
    const startLabel = startDate ? formatDateWithOrdinal(parseDateInput(startDate)) : 'Beginning'
    const endLabel = endDate ? formatDateWithOrdinal(parseDateInput(endDate)) : 'Present'
    return `${startLabel} to ${endLabel}`
  }, [isScheduled, partitionDay, scheduledFrom, scheduledThrough, startDate, endDate])

  // The dialog reads the same dates; an open side is "Any date".
  const breakdownRangeLabel = useMemo(() => {
    const startLabel = startDate ? formatDateWithOrdinal(parseDateInput(startDate)) : 'Any date'
    const endLabel = endDate ? formatDateWithOrdinal(parseDateInput(endDate)) : 'Any date'
    return `${startLabel} to ${endLabel}`
  }, [startDate, endDate])

  const todayMonthStart = useMemo(() => getMonthStart(new Date()), [])
  const currentPeriodLabel = useMemo(
    () => (period === 'year' ? String(shownYear(currentMonth, todayMonthStart)) : formatMonthYear(currentMonth)),
    [period, currentMonth, todayMonthStart]
  )
  const isAtLatestPeriod = useMemo(
    () => isLatestPeriod(period, currentMonth, todayMonthStart),
    [period, currentMonth, todayMonthStart]
  )

  const handlePeriodStep = useCallback(
    (direction: 'prev' | 'next') => {
      setIsCustomRange(false)
      setCurrentMonth((prev) => stepPeriod(period, prev, direction, todayMonthStart))
    },
    [period, todayMonthStart]
  )

  // One switch, placed by width (D9): in the top row below `sm`, where the toolbar has no room for it, and between the
  // search and the stepper from `sm` up.
  const periodSwitchInTopRow = useBelowSm()

  // Switching snaps back to the automatic range, as a step does: Year keeps the year shown, Month goes to the current
  // month in the current year and to January in an earlier one.
  const handlePeriodSwitch = useCallback(
    (next: Period) => {
      if (next === period) {
        return
      }
      setIsCustomRange(false)
      setPeriod(next)
      setCurrentMonth((prev) => switchPeriod(next, prev, todayMonthStart))
    },
    [period, todayMonthStart]
  )

  const periodSwitch = (
    <SegmentedControl
      // In the top row it sits beside the view switch, the Spending breakdown button kept at the row's end.
      className={`flex shrink-0 bg-sunken sm:p-1${periodSwitchInTopRow ? ' mr-auto' : ''}`}
      aria-label="Period"
      data-testid="transactions-period"
      options={[
        { value: 'month', label: 'Month', testId: 'period-month' },
        { value: 'year', label: 'Year', testId: 'period-year' },
      ]}
      value={period}
      onChange={handlePeriodSwitch}
      segmentClassName="px-1.5 py-1.5 text-sm focus-ring sm:px-3"
    />
  )

  const toggleCategoryFilter = useCallback((name: string) => {
    setSelectedCategoryNames((prev) => {
      if (prev.includes(name)) return prev.filter((value) => value !== name)
      return prev.length >= MAX_CATEGORY_NAMES ? prev : [...prev, name]
    })
  }, [])

  const toggleTypeFilter = useCallback((value: Transaction['transaction_type']) => {
    setSelectedTypes((prev) =>
      prev.includes(value) ? prev.filter((item) => item !== value) : [...prev, value]
    )
  }, [])

  const handleCustomStartDateChange = useCallback((value: string) => {
    setIsCustomRange(true)
    setStartDate(value)
    if (value) {
      setCurrentMonth(getMonthStart(parseDateInput(value)))
    }
  }, [])

  const handleCustomEndDateChange = useCallback((value: string) => {
    setIsCustomRange(true)
    setEndDate(value)
  }, [])

  useEffect(() => {
    if (isCustomRange) {
      return
    }
    const range = periodRange(period, currentMonth, todayMonthStart)
    const nextStart = formatDateInput(range.start)
    const nextEnd = formatDateInput(range.end)
    setStartDate((prev) => (prev === nextStart ? prev : nextStart))
    setEndDate((prev) => (prev === nextEnd ? prev : nextEnd))
  }, [currentMonth, isCustomRange, period, todayMonthStart])

  const [triggerTransactions] = useLazyGetTransactionsQuery()
  const beginTransactionsRequest = useRequestGeneration()
  const { data: accountsData, isLoading: isAccountsLoading, refetch: refetchAccounts } = useGetAccountsQuery(
    // Read to pick accounts, not to show balances: a save does not refetch it (see `getAccounts`).
    { is_active: true, limit: 100, forSelector: true },
    { skip: !isAuthenticated }
  )
  const {
    data: categoriesData,
    isLoading: isCategoriesLoading,
  } = useGetCategoriesQuery({ is_active: true }, { skip: !isAuthenticated })
  const {
    data: budgetEntriesData,
    isLoading: budgetEntriesLoading,
  } = useGetBudgetEntriesQuery({ is_active: true, limit: 200 }, { skip: !isAuthenticated })
  
  const [updateTransaction] = useUpdateTransactionMutation()

  const accounts = useMemo(() => accountsData?.items ?? [], [accountsData])
  const accountCurrencies = useMemo(
    () => new Map(accounts.map((account) => [account.id, account.currency as CurrencyCode])),
    [accounts],
  )
  const accountNames = useMemo(
    () => new Map(accounts.map((account) => [account.id, account.name])),
    [accounts],
  )
  // The form's account pickers offer only accounts the caller may add transactions to
  // (a viewer's shared account can be read and filtered by, never written to).
  const writableAccounts = useMemo(
    () => accounts.filter((account) => account.permissions.can_add_transactions),
    [accounts]
  )
  // The form pickers' recent choices on this device, written only after a save succeeds.
  const recentAccounts = useRecentPicks('account')
  const recentCategories = useRecentPicks('category')
  // The form's account dropdowns, grouped by account type, and the form's overlay host, where their lists open.
  const writableAccountGroups = useMemo(() => accountPickerGroups(writableAccounts), [writableAccounts])
  // The Accounts filter offers every account the caller can see.
  const filterAccountGroups = useMemo(() => accountPickerGroups(accounts), [accounts])
  const formOverlayHost = useOverlayHostSurface()
  // Accounts looked up by id because they are not in `accounts` (inactive, or past its first 100); null when the
  // lookup found no such account. A transfer's destination is looked up to classify its row (STU-811), and any
  // account a listed row or a Due statement names for its card network logo (STU-813): all through `lookUpAccount`,
  // one lookup for the page, so an account is asked for once whichever needs it first.
  const [triggerAccount] = useLazyGetAccountQuery()
  const [resolvedDestinations, setResolvedDestinations] = useState<Record<number, Account | null>>({})
  // Accounts asked for since the lists were last refreshed: in flight, answered or not found. One whose lookup failed
  // otherwise is dropped, so it can be asked for again under the rule below.
  const destinationLookups = useRef(new Set<number>())
  // Accounts whose lookup failed for a reason other than a 404, each with the Due card's answer it failed under
  // (the request that answer came from; undefined for the action modal's lookup; `LOGO_LOOKUP` for a logo's lookup,
  // until the Due card takes it as its current answer's). The Due card asks for one again only once another answer of
  // its read has arrived, or the lists are refreshed, so its rows, which check on every render, retry at most once
  // per answer, never without limit (STU-811); a logo's lookup is not tried again until the lists are refreshed.
  const failedDestinations = useRef(new Map<number, LookupAnswer>())
  // The accounts answered since the lists were last refreshed, which alone give a logo (STU-813): a lookup never
  // outlives the lists it was asked for, so after a refresh each logo waits for its account's new answer, and shows
  // none once the caller may not read the account (a 404 or 403: deactivated, or no longer shared); null then.
  const [freshAccounts, setFreshAccounts] = useState<Record<number, Account | null>>({})
  // Counts the lists' refreshes, so an answer to a lookup asked before the latest one is not taken as fresh.
  const lookupRound = useRef(0)
  const categories = useMemo(() => categoriesData ?? [], [categoriesData])
  // The category picker's recents (ids) as the names the filter works in.
  const recentCategoryNames = useMemo(() => {
    const names = new Map(categories.map((category) => [category.id, category.name]))
    return recentCategories.recentIds.flatMap((id) => {
      const name = typeof id === 'number' ? names.get(id) : undefined
      return name === undefined ? [] : [name]
    })
  }, [categories, recentCategories.recentIds])
  // Only the caller's own entries can be linked to a transaction: a shared or limited
  // entry belongs to someone else, whose category and allocation the caller can't use.
  const budgetEntries = useMemo(() => (budgetEntriesData?.items ?? []).filter(isOwnerFull), [budgetEntriesData])
  // The viewer's local day, for display only: a row's status, "Today" / "Tomorrow" and the form's defaults.
  const today = useToday()
  const [transactions, setTransactions] = useState<Transaction[]>([])
  // The accounts the listed rows name, for the card network logos beside their names (STU-813): read from `accounts`,
  // and those it lacks looked up (`lookUpLogoAccount`, below).
  const listedAccountIds = useMemo(
    () => [...new Set(transactions.flatMap(rowAccountIds).filter((id): id is number => id != null))],
    [transactions]
  )
  const accountsById = useMemo(() => new Map(accounts.map((account) => [account.id, account])), [accounts])
  const accountOf = useCallback(
    (id: number | null | undefined) => (id == null ? undefined : accountsById.get(id) ?? freshAccounts[id] ?? undefined),
    [accountsById, freshAccounts]
  )
  const [totalTransactions, setTotalTransactions] = useState(0)
  // The full-page spinner is for the first load only; later loads keep the rows on screen.
  const [mainSettled, setMainSettled] = useState(false)
  // Whether the list reflects its latest request, and whether that request failed. A
  // failure keeps the rows already on screen and never turns them into an empty list.
  const [mainCurrent, setMainCurrent] = useState(false)
  const [mainError, setMainError] = useState(false)
  const listError = mainError
  const listsCurrent = mainCurrent
  const [isMainLoading, setIsMainLoading] = useState(false)
  // The filter, page and outbox drain the rows on screen were loaded under. Rows from another
  // filter or page are stale: dimmed, and their actions wait for the fresh ones.
  const [loadedKey, setLoadedKey] = useState('')
  const outbox = useSelector((state: RootState) => state.outbox)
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
  const drainSeqRef = useLatestRef(outbox.drainSeq)
  const [listDrainSeq, setListDrainSeq] = useState(outbox.drainSeq)
  const isInitialLoading = !mainSettled
  const isRefreshing = isMainLoading

  const [pageSize, setPageSizeState] = useState<PageSize>(readStoredPageSize)
  // The search term enters the filter key 450ms after the last keystroke.
  const [debouncedSearch, setDebouncedSearch] = useState(searchTerm)
  useEffect(() => {
    // `effectiveSearch` makes a reset a single fetch; clearing here at once stops a stale term coming back.
    if (searchTerm.trim() === '') {
      setDebouncedSearch('')
      return
    }
    const timer = setTimeout(() => setDebouncedSearch(searchTerm), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [searchTerm])

  // Everything that changes which rows are listed. The page is stored with the key it
  // was chosen under, so any change of filter, page size or day falls back to page 1
  // in the same render, with no second fetch.
  // A cleared search applies in the render that clears it, so a filter reset sends one fetch.
  const effectiveSearch = searchTerm.trim() === '' ? '' : debouncedSearch.trim()
  const filterKey = useMemo(
    () => JSON.stringify([startDate, endDate, selectedAccountIds, selectedCategoryNames, filterUncategorized, enteredBy, selectedTypes, effectiveSearch, selectedTag ?? null, pageSize, partitionDay]),
    [startDate, endDate, selectedAccountIds, selectedCategoryNames, filterUncategorized, enteredBy, selectedTypes, effectiveSearch, selectedTag, pageSize, partitionDay]
  )
  const [pageState, setPageState] = useState<{ key: string; page: number }>({ key: '', page: 1 })
  const page = pageState.key === filterKey ? pageState.page : 1
  // Re-key the stored page when the filters change, so a round trip (page 2, another
  // filter, back) lands on page 1. `page` is already 1 for a mismatched key, so this
  // changes nothing the fetches depend on.
  useEffect(() => {
    setPageState((prev) => (prev.key === filterKey ? prev : { key: filterKey, page: 1 }))
  }, [filterKey])
  const goToPage = useCallback((next: number) => setPageState({ key: filterKey, page: next }), [filterKey])
  const setPageSize = useCallback((next: PageSize) => {
    try {
      localStorage.setItem(PAGE_SIZE_STORAGE_KEY, String(next))
    } catch {
      // Storage can be blocked; the choice then lasts for this visit only.
    }
    setPageSizeState(next)
  }, [])

  // The main list's range: the filter, on or before the Manila day. Upcoming is the Due card's tab.
  const bounds = useMemo(
    () => listBounds(startDate, endDate, partitionDay),
    [startDate, endDate, partitionDay]
  )
  const filterParams = useMemo(() => {
    const params: TransactionQuery = {}
    if (selectedAccountIds.length > 0) {
      params.account_ids = selectedAccountIds
    }
    if (selectedTypes.length > 0) {
      params.transaction_types = selectedTypes
    }
    if (selectedCategoryNames.length > 0) {
      params.category_names = selectedCategoryNames
    }
    if (filterUncategorized) {
      params.uncategorized = true
    }
    if (enteredBy === 'me') {
      params.entered_by = 'me'
    }
    if (selectedTag !== undefined) {
      params.tag = selectedTag
    }
    if (effectiveSearch) {
      params.search = effectiveSearch
    }
    return params
  }, [selectedAccountIds, selectedTypes, selectedCategoryNames, filterUncategorized, enteredBy, selectedTag, effectiveSearch])

  // The Scheduled view: its range, and the switch between it and the month list (`?view=`).
  const scheduled = useMemo(
    () => scheduledRange(partitionDay, scheduledFrom, scheduledThrough),
    [partitionDay, scheduledFrom, scheduledThrough]
  )
  const listCardRef = useRef<HTMLDivElement>(null)
  const showView = useCallback(
    (next: 'to_date' | 'scheduled') => {
      void navigate({
        to: '/transactions',
        search: (prev) => ({ ...prev, view: next === 'scheduled' ? 'scheduled' : undefined }),
      })
    },
    [navigate]
  )
  // "See everything scheduled" on the Due card: switch the list and bring it into view.
  const seeScheduled = useCallback(() => {
    showView('scheduled')
    requestAnimationFrame(() => listCardRef.current?.scrollIntoView({ block: 'start' }))
  }, [showView])

  const loadTransactions = useCallback(
    async () => {
      if (!isAuthenticated) {
        return
      }
      const isCurrent = beginTransactionsRequest(true)
      const requestKey = `${filterKey}|${page}`
      const drainAtStart = drainSeqRef.current
      let refetching = false
      try {
        setIsMainLoading(true)
        setMainCurrent(false)
        if (bounds.main === null) {
          setTransactions([])
          setTotalTransactions(0)
          setMainError(false)
          setMainCurrent(true)
          setLoadedKey(requestKey)
          setListDrainSeq(drainAtStart)
          return
        }
        const offset = (page - 1) * pageSize
        const result = await triggerTransactions({ ...filterParams, ...rangeParams(bounds.main), limit: pageSize, offset }).unwrap()
        if (!isCurrent()) return
        // The page ran past the end (rows were deleted or moved): go straight to the last one.
        if (result.total > 0 && offset >= result.total) {
          refetching = true
          goToPage(pageWindow(result.total, page, pageSize).pages)
          return
        }
        setTransactions(result.items)
        setTotalTransactions(result.total)
        setMainError(false)
        setMainCurrent(true)
        setLoadedKey(requestKey)
        setListDrainSeq(drainAtStart)
      } catch (error) {
        if (!isCurrent()) return
        console.error('Error loading transactions:', error)
        setMainError(true)
      } finally {
        if (isCurrent() && !refetching) {
          setIsMainLoading(false)
          setMainSettled(true)
        }
      }
    },
    [beginTransactionsRequest, bounds.main, drainSeqRef, filterKey, filterParams, goToPage, isAuthenticated, page, pageSize, triggerTransactions]
  )

  // After a change the main list is fetched again under the filters and page now on screen; the
  // Due card's queries refetch on their own (the `Transaction` tag).
  const refreshLists = useCallback(async () => {
    failedDestinations.current.clear()
    // Every account is asked for again, once, as the rows and the Due card next need it (STU-813).
    lookupRound.current += 1
    destinationLookups.current.clear()
    setFreshAccounts({})
    await loadTransactions()
  }, [loadTransactions])
  const refreshListsRef = useLatestRef(refreshLists)

  // Background saves (STU-605): once the outbox drains, the main list is fetched once again.
  const seenDrain = useRef(outbox.drainSeq)
  useEffect(() => {
    if (outbox.drainSeq === seenDrain.current) return
    seenDrain.current = outbox.drainSeq
    void refreshListsRef.current()
  }, [outbox.drainSeq, refreshListsRef])

  // The success toast's View: once the list is current, its row is scrolled to and marked.
  const [highlightedId, setHighlightedId] = useState<number | null>(null)
  useEffect(() => {
    const highlight = outbox.highlight
    if (!highlight || highlight.form !== 'transaction' || !mainCurrent || isScheduled) return
    dispatch(outboxActions.highlightHandled(highlight.seq))
    const row = document.querySelector(`[data-transaction-id="${highlight.id}"]`)
    if (!row) return
    row.scrollIntoView({ block: 'center' })
    setHighlightedId(highlight.id)
  }, [outbox.highlight, mainCurrent, isScheduled, transactions, dispatch])
  useEffect(() => {
    if (highlightedId === null) return
    const timer = setTimeout(() => setHighlightedId(null), 2500)
    return () => clearTimeout(timer)
  }, [highlightedId])

  useEffect(() => {
    if (authLoading || !isAuthenticated) {
      return
    }
    void loadTransactions()
  }, [authLoading, isAuthenticated, loadTransactions])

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

  // Only offer categories whose kind matches the current type; a transfer now
  // gets its own (savings/investment/contribution) categories.
  const categoryKindForType = TYPE_TO_KIND[formData.transaction_type]
  const visibleCategories = useMemo(
    () => categories.filter((category) => categoryKind(category) === categoryKindForType),
    [categories, categoryKindForType]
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
    formData.is_posted && !((formData.projected_amount ?? 0) > 0)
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
    setInstallmentErrors({})
    setInstallmentError(null)
    setInstallment((prev) => ({ ...prev, ...update }))
  }
  // The Amount box holds the purchase total while Installment is on: an amount typed before
  // becomes the total, and the total is kept as the amount when it is turned off (STU-656).
  const toggleInstallment = (on: boolean) => {
    const amountKey = formData.is_posted ? 'amount' : 'projected_amount'
    if (on) {
      const typed = formData[amountKey]
      changeInstallment({ on, total: typed === undefined ? installment.total : String(typed) })
    } else {
      const total = Number(installment.total.trim().replace(/,/g, ''))
      changeInstallment({ on })
      setFormData((prev) => ({ ...prev, [amountKey]: installment.total.trim() !== '' && Number.isFinite(total) ? total : undefined }))
    }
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
    if (on) changeInstallment({ on: false })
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
  // A stored row is a loan payment when the server marked it one; an unmarked
  // (legacy) transfer is one when its destination is a loan, looked up by id
  // when it is not in `accounts`.
  const loanPaymentStatus = useCallback(
    (transaction: Transaction): LoanPaymentStatus => {
      // A Limited row can't be edited, posted or reverted, so it is never classified.
      if (isLimited(transaction)) {
        return 'not_loan'
      }
      if (transaction.loan_payment_kind) {
        return 'loan'
      }
      const destinationId = transaction.transfer_to_account_id
      if (transaction.transaction_type !== 'transfer' || destinationId == null) {
        return 'not_loan'
      }
      const destination =
        accounts.find((account) => account.id === destinationId) ?? resolvedDestinations[destinationId]
      if (destination === null) {
        return 'unavailable'
      }
      if (destination === undefined) {
        return 'pending'
      }
      return destination.account_type === 'loan' ? 'loan' : 'not_loan'
    },
    [accounts, resolvedDestinations]
  )
  const isLoanPayment = (transaction: Transaction) => loanPaymentStatus(transaction) === 'loan'
  // Editing, posting or reverting a row waits until it is classified; a row
  // whose destination can't be found is read-only.
  const actionLoanStatus: LoanPaymentStatus = actionTransaction
    ? loanPaymentStatus(actionTransaction)
    : 'not_loan'
  const actionLocked = lockedBy(actionLoanStatus)
  // Every control follows the row's server-computed flags, never its view kind.
  const actionPermissions = actionTransaction?.permissions ?? NO_PERMISSIONS
  // What the action modal would offer an unposted row, as its buttons decide (STU-811): Delete transaction follows
  // its permission alone; Mark as posted and Edit transaction also wait for the row to be classified, so a transfer
  // whose destination is still being looked up is `checking`, and one whose destination can't be found has neither.
  const transactionOffer = useCallback(
    (transaction: Transaction): TransactionOffer => {
      const { can_post, can_edit, can_delete } = transaction.permissions
      if (can_delete) {
        return 'actions'
      }
      if (!can_edit && (transaction.is_posted || !can_post)) {
        return 'read_only'
      }
      const status = loanPaymentStatus(transaction)
      return status === 'pending' ? 'checking' : lockedBy(status) ? 'read_only' : 'actions'
    },
    [loanPaymentStatus]
  )

  // Looks an account up by id, once until the lists are refreshed: the page's one lookup (see `resolvedDestinations`). `answer` is the
  // Due card's answer a failure is remembered under. It always asks the API, never a cached answer, so a lookup after
  // a refresh hears whether the caller may still read the account.
  const lookUpAccount = useCallback(
    (accountId: number, answer: LookupAnswer) => {
      if (destinationLookups.current.has(accountId)) {
        return
      }
      const round = lookupRound.current
      destinationLookups.current.add(accountId)
      triggerAccount(accountId)
        .unwrap()
        .then((account) => {
          setResolvedDestinations((prev) => ({ ...prev, [accountId]: account }))
          if (round !== lookupRound.current) return
          failedDestinations.current.delete(accountId)
          setFreshAccounts((prev) => ({ ...prev, [accountId]: account }))
        })
        .catch((error: unknown) => {
          const status = (error as { status?: unknown } | undefined)?.status
          if (status === 404) {
            setResolvedDestinations((prev) => ({ ...prev, [accountId]: null }))
          }
          if (round !== lookupRound.current) return
          if (status === 404 || status === 403) {
            setFreshAccounts((prev) => ({ ...prev, [accountId]: null }))
          }
          if (status !== 404) {
            failedDestinations.current.set(accountId, answer)
          }
          // Any other failure frees the account to be asked for again; an answer, or a 404, holds until the lists
          // are refreshed.
          if (status !== 404) {
            destinationLookups.current.delete(accountId)
          }
        })
    },
    [triggerAccount]
  )

  // Looks a transfer's destination up by id when it is not in `accounts`, so the row can be classified.
  const lookUpDestination = useCallback(
    (transaction: Transaction, answer?: LookupAnswer) => {
      if (!accountsData) {
        return
      }
      const destinationId = !isLimited(transaction) ? transaction.transfer_to_account_id : undefined
      if (destinationId == null || loanPaymentStatus(transaction) !== 'pending') {
        return
      }
      lookUpAccount(destinationId, answer)
    },
    [accountsData, loanPaymentStatus, lookUpAccount]
  )

  useEffect(() => {
    for (const transaction of [actionTransaction, editingTransaction]) {
      if (transaction) {
        lookUpDestination(transaction)
      }
    }
  }, [actionTransaction, editingTransaction, lookUpDestination])

  // The Due card's lookup: a destination whose lookup failed is not asked for again until another successful answer
  // of the card's read arrives (`answer`; undefined while it refetches) or the lists are refreshed, and its row keeps
  // a plain title meanwhile. A failure of a logo's lookup (`LOGO_LOOKUP`) is taken as the current answer's.
  const lookUpDueDestination = useCallback(
    (transaction: Transaction, answer: string | undefined) => {
      const destinationId = !isLimited(transaction) ? transaction.transfer_to_account_id : undefined
      if (destinationId != null && failedDestinations.current.has(destinationId)) {
        const failedUnder = failedDestinations.current.get(destinationId)
        if (answer === undefined || failedUnder === answer) {
          return
        }
        if (failedUnder === LOGO_LOOKUP) {
          failedDestinations.current.set(destinationId, answer)
          return
        }
      }
      lookUpDestination(transaction, answer)
    },
    [lookUpDestination]
  )

  // An account a listed row or a Due statement names, for its logo (STU-813): looked up when `accounts` lacks it, once
  // until the lists are refreshed. One already answered, being asked for or failed since then is not asked for again,
  // so a render never asks; a transfer's row is classified from the same answer.
  const lookUpLogoAccount = useCallback(
    (accountId: number) => {
      if (!accountsData || accountsById.has(accountId) || accountId in freshAccounts || failedDestinations.current.has(accountId)) {
        return
      }
      lookUpAccount(accountId, LOGO_LOOKUP)
    },
    [accountsById, accountsData, freshAccounts, lookUpAccount]
  )
  useEffect(() => {
    for (const accountId of listedAccountIds) {
      lookUpLogoAccount(accountId)
    }
  }, [listedAccountIds, lookUpLogoAccount])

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

  const isLoading = isInitialLoading || isAccountsLoading || isCategoriesLoading || budgetEntriesLoading

  // A transfer between currencies sends one figure and receives another.
  const crossCurrencyTransfer =
    formData.transaction_type === 'transfer' &&
    selectedFormAccount !== undefined &&
    destinationFormAccount !== undefined &&
    selectedFormAccount.currency !== destinationFormAccount.currency
  const destinationCurrency = (destinationFormAccount?.currency as CurrencyCode | undefined) ?? formData.currency
  const formCurrencySymbol = getCurrencySymbol(formData.currency)
  const resolvedProjectedCurrency = formData.projected_currency ?? formData.currency
  const projectedCurrencySymbol = getCurrencySymbol(resolvedProjectedCurrency)

  const handleAccountSelect = (value: number) => {
    const accountId = Number.isNaN(value) ? 0 : value
    setFieldErrors((prev) => withoutError(prev, 'account_id'))
    const nextAccount = accounts.find((account) => account.id === accountId)
    setFormData((prev) => ({
      ...prev,
      account_id: accountId,
      currency: nextAccount ? (nextAccount.currency as CurrencyCode) : fallbackCurrency,
      projected_currency:
        prev.projected_currency ?? (nextAccount ? (nextAccount.currency as CurrencyCode) : fallbackCurrency),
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
  const applyAutofill = (suggestion: DescriptionSuggestion) => {
    if (editingTransaction || confirmingDate.current) return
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
        tag: (id) => tagOptions.some((tag) => tag.id === id),
      }, typeFits)
      if (next.account_id !== prev.account_id) {
        // The account's currency is the form's recording currency, as a manual pick sets it.
        const account = accounts.find((a) => a.id === next.account_id)
        if (account) next.currency = account.currency as CurrencyCode
      }
      return next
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
    if (confirmingDate.current) return
    fillFromSuggestion(suggestion)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once the tags have answered
  }, [tagsSettled])

  const handleTypeChange = (nextType: Transaction['transaction_type']) => {
    // The destination, fee and received figure come and go with the type.
    setFieldErrors((prev) => withoutErrors(prev, ['transfer_to_account_id', 'transfer_fee', 'received_amount']))
    setFormData((prev) => cleanFormForType(prev, nextType, typeFits))
  }

  const openActionModal = (transaction: Transaction) => {
    resetPostingFormState()
    releaseReceiptUrl()
    setReceipt(null)
    setReceiptError(null)
    resetReceiptUpload()
    receiptFor.current = transaction.id
    setActionError(null)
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
    setActionError(null)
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
    setReceiptUploadError(null)
    setReceiptUploaded(false)
    const generation = currentSessionGeneration()
    try {
      const result = await uploadReceipt({ transaction_id: transactionId, file: receiptFile }).unwrap()
      if (receiptFor.current !== transactionId || generation !== currentSessionGeneration()) return
      releaseReceiptUrl()
      setReceipt(null)
      setReceiptError(null)
      setActionTransaction((prev) =>
        prev && prev.id === transactionId && isOwnerFull(prev) ? { ...prev, receipt_url: result.file_url } : prev,
      )
      setReceiptFile(null)
      setReceiptInputKey((key) => key + 1)
      setReceiptUploaded(true)
    } catch (error) {
      if (receiptFor.current === transactionId) {
        setReceiptUploadError(apiErrorMessage(error) || 'Could not upload the receipt.')
      }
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

  // The "Mark as posted" box and a future Transaction Date share this: the amount fields
  // swap with the posted state.
  // Ticking it sets the posting date to the transaction date, which it then follows (STU-836).
  const setPostedState = (checked: boolean) => {
    setFieldErrors((prev) => withoutErrors(prev, ['amount', 'projected_amount', 'received_amount']))
    if (checked) setPostingDateTouched(false)
    setFormData((prev) => ({
      ...prev,
      is_posted: checked,
      posting_date: checked ? prev.transaction_date : undefined,
      amount: checked ? prev.amount ?? prev.projected_amount : prev.amount,
    }))
  }

  const resetForm = () => {
    setFormData(createInitialFormState())
    resetAutofill()
    setEditingTransaction(null)
    setPostedTouched(false)
    setPostingDateTouched(false)
    setDateErrors({})
    setFieldErrors({})
    setFormError(null)
    setSavedNotice(null)
    resetRepeat()
    resetInstallment()
    saveInFlight.current = false
    deferRefresh.current = 0
    setDeferRefreshing(false)
    setFocusRequest(null)
  }

  // Each request is applied once; a submitter's focus is dropped if the user has put focus
  // somewhere meanwhile.
  useEffect(() => {
    if (!focusRequest || focusRequest.n === focusHandled.current) return
    if (focusRequest.to === 'description') {
      focusHandled.current = focusRequest.n
      transactionForm.current?.querySelector<HTMLElement>('[data-field="description"]')?.focus()
      return
    }
    if (typeof focusRequest.to === 'object') {
      focusHandled.current = focusRequest.n
      focusField(transactionForm.current?.querySelector<HTMLElement>(focusRequest.to.selector) ?? null)
      return
    }
    focusHandled.current = focusRequest.n
    const active = document.activeElement
    if (active === null || active === document.body) submitterRef.current?.focus()
  }, [focusRequest])

  // One inline error per attempt, on the first invalid field, which takes focus. A chip
  // group focuses its selected chip, else its first (an open picker's toggle comes first
  // in the DOM, so it is passed over while there is a chip).
  const fail = (key: TransactionField, message: string) => {
    setDateErrors({})
    setRepeatErrors({})
    setInstallmentErrors({})
    setFieldErrors({ [key]: message })
    focusField(transactionForm.current?.querySelector<HTMLElement>(`[data-field="${key}"]`) ?? null)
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
    focusField(repeatControl(key))
  }

  // An Installment field's error, shown under it, with focus.
  const failInstallment = (key: InstallmentField, message: string) => {
    setDateErrors({})
    setFieldErrors({})
    setRepeatErrors({})
    setInstallmentErrors({ [key]: message })
    // The total is the Amount box's.
    const selector = key === 'installment_total' ? '[data-installment-total]' : `[data-field="${key}"]`
    focusField(transactionForm.current?.querySelector<HTMLElement>(selector) ?? null)
  }

  // A refused save's field takes focus once its form has reopened.
  const focusAfterSave = (selector: string) => setFocusRequest({ n: ++focusSeq.current, to: { selector } })

  // The app's own words for an empty required field, where it has them.
  const valueMissingCopy = (key: string | undefined): string | undefined => {
    switch (key) {
      case 'projected_amount':
        return 'Please enter an amount greater than zero.'
      case 'amount':
        return 'Please enter the actual amount posted to the account.'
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
    if (!(control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement)) return
    invalidControls.current.push(control)
    if (invalidControls.current.length > 1) return
    window.setTimeout(() => {
      const first = invalidControls.current[0]
      invalidControls.current = []
      if (!first) return
      const key = first.dataset.field
      const message = (first.validity.valueMissing ? valueMissingCopy(key) : undefined) || first.validationMessage
      setFormError(null)
      setSavedNotice(null)
      if (key === 'transaction_date' || key === 'posting_date') {
        setFieldErrors({})
        setDateErrors({ [key]: message })
        first.focus()
      } else if (isTransactionField(key)) {
        fail(key, message)
      } else if (isRepeatField(key) && first.closest('[data-testid="repeat-fields"]')) {
        failRepeat(key, message)
      } else {
        setFieldErrors({})
        setDateErrors({})
        setFormError(message)
        first.focus()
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
      if (installment.on) setInstallmentError(INSTALLMENT_UNAVAILABLE)
      else setRepeatUnavailable(true)
      return true
    }
    const refusal = repeatingRefusal(detail)
    if (!refusal || refusal.part === null || !refusal.message) return false
    // Installment from a total: the schedule and the split amounts are the section's, so a
    // refusal of them, or of the first payment's amount, is shown there.
    if (installment.on && (refusal.part === 'repeat' || refusal.field === 'amount' || refusal.field === 'projected_amount')) {
      setInstallmentError(refusal.message)
      return true
    }
    if (refusal.part === 'repeat') {
      const control = repeatFieldControl(refusal.field)
      if (control && repeatControl(control)) {
        failRepeat(control, refusal.message)
        focusAfterSave(`[data-testid="repeat-fields"] [data-field="${control}"]`)
      } else {
        setRepeatError(refusal.message)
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
    // A second submit in the same tick (the first already queued this save).
    if (saveInFlight.current) return
    // A refused plan's card settings are still being fetched again.
    if (deferRefresh.current !== 0) return
    setFormError(null)
    setFieldErrors({})
    setSavedNotice(null)
    setRepeatErrors({})
    setRepeatError(null)
    setRepeatUnavailable(false)
    setInstallmentErrors({})
    setInstallmentError(null)
    // The button pressed picks the path, so the browser's own checks run the same for both.
    const submitter = (e.nativeEvent as SubmitEvent).submitter
    submitterRef.current = submitter
    const addAnother = !editingTransaction && submitter?.dataset.testid === 'save-and-add-another'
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
        ;(transactionDateError ? transactionDateInput : postingDateInput).current?.focus()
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
        failInstallment(installmentSplit.field, installmentSplit.message)
        return
      }
      const firstPayment = installmentSplit?.ok ? centavosToAmount(installmentSplit.split.first) : undefined
      const formAmount = firstPayment !== undefined && formData.is_posted ? firstPayment : formData.amount
      const formProjected =
        firstPayment === undefined ? formData.projected_amount : formData.is_posted ? undefined : firstPayment

      const selectedAccount = accounts.find((account) => account.id === formData.account_id)
      const accountCurrency = (selectedAccount?.currency as CurrencyCode) || fallbackCurrency
      // A new posted row keeps a foreign currency only when a positive projected amount was
      // typed for it; the hidden select's earlier value must not ride into a bare actual.
      const enteredProjected = formProjected ?? 0
      const projectedCurrency =
        formData.is_posted && !editingTransaction && !(enteredProjected > 0)
          ? accountCurrency
          : (formData.projected_currency ?? accountCurrency)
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
          fail('projected_amount', 'Please enter an amount greater than zero.')
          return
        }
      }

      let actualAmount = formAmount
      if (formData.is_posted) {
        if (actualAmount === undefined || actualAmount <= 0) {
          fail('amount', 'Please enter the actual amount posted to the account.')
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
          setInstallmentError(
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
            setInstallmentError(schedule.message)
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
      if (!planBody && formData.is_posted) {
        const placedOn =
          formData.posting_date && formData.posting_date > formData.transaction_date ? formData.posting_date : formData.transaction_date
        if (placedOn > localToday()) {
          const onTransactionDate = placedOn === formData.transaction_date
          const close = selectedAccount?.account_type === 'credit' ? statementCycleClose(selectedAccount, placedOn) : null
          // Nothing else submits while it is open.
          saveInFlight.current = true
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
          saveInFlight.current = false
          confirmingDate.current = false
          if (!saveAnyway) {
            // Every value stays. Focus goes to the date shown, once the confirm dialog has closed and handed focus back.
            focusAfterSave(`[data-field="${onTransactionDate ? 'transaction_date' : 'posting_date'}"]`)
            return
          }
        }
      }

      // The save leaves the dialog now and runs in the background (STU-605): it is queued in the
      // outbox, the dialog closes (or clears for the next entry), and a toast and a "Saving…" row
      // follow it. A refusal comes back as a failed toast whose Edit reopens this form.
      saveInFlight.current = true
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
      const clientId = newOutboxId()
      const draft: TransactionDraft = {
        formData,
        repeatOn: repeatActive,
        repeatDraft,
        installment: { ...installment, on: installmentActive, deferred: firstCharge !== null, firstCharge },
        editing: editingRow,
        postedTouched,
        postingDateTouched,
      }
      dispatch(
        outboxActions.enqueued({
          clientId,
          kind,
          // A plan has its own form: no transaction row, View or Undo, and Edit reopens this dialog.
          form: planBody ? INSTALLMENT_PLAN_FORM : 'transaction',
          draft,
          ...(editingRow ? { targetId: editingRow.id } : {}),
          label: planBody ? `Saving the installment plan for ${figure} on ${accountName}…` : `Saving ${figure} to ${accountName}…`,
          description,
          request,
          // Every POST here is an idempotent create (PERF-9); the PUT is idempotent by body.
          ...(request.method === 'POST' ? { idempotencyKey: clientId } : {}),
          tags: planBody ? INSTALLMENT_PLAN_TAGS : repeatBody ? [...TRANSACTION_TAGS, 'BudgetEntry'] : TRANSACTION_TAGS,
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
        }),
      )
      // Recorded as recent picks once the save succeeds (the effect on completions below).
      // The source account ends up newest, then the destination.
      recentsOnSave.current.set(clientId, {
        accounts: [
          formData.account_id || undefined,
          formData.transaction_type === 'transfer' ? formData.transfer_to_account_id : undefined,
        ],
        categories: 'category_id' in payload ? [formData.category_id] : null,
      })
      if (addAnother) {
        const fresh = createInitialFormState()
        // Per-entry fields clear to the fresh dialog's values; the account, type,
        // category, date, posted mode and transfer accounts are kept.
        setFormData((prev) => ({
          ...prev,
          description: fresh.description,
          amount: fresh.amount,
          projected_amount: fresh.projected_amount,
          received_amount: fresh.received_amount,
          transfer_fee: fresh.transfer_fee,
          tag_ids: fresh.tag_ids,
          budget_entry_id: fresh.budget_entry_id,
          allocation_id: fresh.allocation_id,
          // A manual posting date is cleared: a posted entry's follows the kept transaction date again (STU-836).
          posting_date: prev.is_posted ? prev.transaction_date : undefined,
          exchange_rate: fresh.exchange_rate,
          original_amount: fresh.original_amount,
          original_currency: fresh.original_currency,
          // Its select is hidden once posted: a foreign currency must not ride along
          // unseen into the next posted entry. A pending run keeps its visible choice.
          projected_currency: prev.is_posted ? accountCurrency : prev.projected_currency,
        }))
        // Repeat and its schedule reset with the form; so does what the user changed (STU-626):
        // the kept account, type and category are the next entry's to autofill.
        resetRepeat()
        resetInstallment()
        resetAutofill()
        setPostingDateTouched(false)
        setSavedNotice(`Saving "${formData.description} ${figure}"…`)
        setDateErrors({})
        setFieldErrors({})
        setFormError(null)
        setFocusRequest({ n: ++focusSeq.current, to: 'description' })
        // The cleared form renders before the next event, so the guard can go now.
        saveInFlight.current = false
        return
      }
      resetForm()
      setIsCreateModalOpen(false)
    } catch (error) {
      console.error('Error saving transaction:', error)
      setFormError(apiErrorMessage(error) || 'Could not save the transaction. Please try again.')
    }
  }

  // The toast's Edit on a refused transaction save: the form reopens with what the user typed,
  // and the refusal is shown on its field as the dialog showed it before saves went background.
  const editRequest = useSelector((state: RootState) => state.outbox.editRequest)
  const editEntry = useSelector((state: RootState) =>
    state.outbox.editRequest === null ? undefined : state.outbox.entries.find((e) => e.clientId === state.outbox.editRequest),
  )
  useEffect(() => {
    if (editRequest === null || !editEntry || (editEntry.form !== 'transaction' && editEntry.form !== INSTALLMENT_PLAN_FORM) || editEntry.draft === null) return
    if (isAccountsLoading || isCategoriesLoading) return
    const draft = editEntry.draft as TransactionDraft
    dispatch(outboxActions.editHandled(editEntry.clientId))
    resetForm()
    closeActionModal()
    setEditingTransaction(draft.editing)
    setFormData(draft.formData)
    // What the user had in the form is theirs: autofill leaves it alone.
    markChanged(...AUTOFILL_FIELDS)
    setPostedTouched(draft.postedTouched)
    setPostingDateTouched(draft.postingDateTouched ?? true)
    if (draft.repeatOn) {
      setRepeatOn(true)
      setRepeatDraft(draft.repeatDraft)
    }
    if (draft.installment?.on) setInstallment(draft.installment)
    setIsCreateModalOpen(true)
    setPendingRefusal({
      error: editEntry.error?.raw,
      repeat: editEntry.kind === 'repeat',
      plan: editEntry.form === INSTALLMENT_PLAN_FORM,
      superseded: editEntry.error?.superseded === true,
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per request; the form setters are stable
  }, [editRequest, editEntry, isAccountsLoading, isCategoriesLoading, dispatch])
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
      setInstallmentError(apiErrorMessage(pendingRefusal.error) || 'Could not save the installment plan. Please try again.')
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

  const handleEdit = (transaction: Transaction) => {
    // A Limited row has no fields to edit.
    if (isLimited(transaction)) {
      return
    }
    setEditingTransaction(transaction)
    setPostedTouched(false)
    // A posted row keeps its stored posting day, or none: a transaction date change never moves it (STU-836).
    setPostingDateTouched(transaction.is_posted)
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
      amount: total,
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
    dispatch(outboxActions.enqueued(transactionDelete(transaction.id, description?.trim() || 'Untitled transaction')))
  }

  // Posting a row (the action modal's form, and the Due card's Post, which opens it) goes
  // through the save outbox: the modal closes and the row reads "Saving…" until it settles.
  const queuePost = (transaction: Transaction, data: Record<string, unknown>) => {
    const description = transactionDescription(transaction)?.trim() || 'Untitled transaction'
    dispatch(
      outboxActions.enqueued({
        clientId: newOutboxId(),
        kind: 'due-action',
        targetId: transaction.id,
        form: 'transaction',
        draft: null,
        label: `Posting "${description}"…`,
        description,
        request: { method: 'PUT', url: `transactions/${transaction.id}`, body: data },
        tags: TRANSACTION_TAGS,
        viewable: true,
      }),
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
    if (isLimited(transaction)) {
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
    setActionError(null)
    let updatedTransaction: Transaction
    try {
      updatedTransaction = await updateTransaction({ id: transaction.id, data: payload }).unwrap()
    } catch (error) {
      console.error('Error reverting transaction:', error)
      setActionError(apiErrorMessage(error) || 'Could not mark the transaction as not posted. Please try again.')
      return
    }
    setActionTransaction(updatedTransaction)
    resetPostingFormState()
    void refreshListsRef.current()
  }

  const handleInitPostingForm = (transaction: Transaction) => {
    if (isLimited(transaction)) {
      return
    }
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
      if (!needsAmount && !needsStoredReceived) {
        setActionError(null)
        void handlePostStatusOnly(transaction).then((message) => {
          if (message) setActionError(message)
        })
        return
      }
      setPostingFormState({
        ...emptyPostingForm(accountCurrency),
        visible: true,
        projectedAmount: transaction.projected_amount ?? null,
        projectedCurrency: face,
        needsConversion: needsAmount,
        needsReceived: needsStoredReceived,
        destinationCurrency: destinationCurrency ?? accountCurrency,
        statusOnly: true,
      })
      return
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
    setPostingFormState({
      ...emptyPostingForm(accountCurrency),
      visible: true,
      amount:
        !needsConversion && projectedAmount && projectedAmount > 0
          ? String(projectedAmount)
          : '',
      error: null,
      projectedAmount,
      projectedCurrency,
      accountCurrency,
      needsConversion,
      needsReceived,
      destinationCurrency: destinationCurrency ?? accountCurrency,
      received: needsReceived && transaction.received_amount != null ? String(transaction.received_amount) : '',
      statusOnly: false,
      // Read now, not from the page's cached day, which can lag Manila midnight by a poll.
      postedOn: manilaToday(),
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
          : 'Please enter a valid amount greater than zero.',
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

  const openEditFromModal = (transaction: Transaction) => {
    closeActionModal()
    handleEdit(transaction)
  }

  // A link from the dashboard (`?edit=<id>&from=dashboard`) opens that transaction: its
  // form when the caller may edit it and it is classified, else its action modal, which
  // locks a pending or unavailable loan destination and shows only the permitted
  // actions. The search is then cleared, so a reload doesn't reopen it, and once the
  // modal it opened closes, the page goes back to the dashboard.
  const { edit: linkedId, from: linkedFrom } = Route.useSearch()
  const router = useRouter()
  const canGoBack = useCanGoBack()
  const { currentData: linkedTransaction, error: linkedError } = useGetTransactionQuery(linkedId ?? 0, {
    skip: linkedId === undefined || !isAuthenticated,
  })
  const handleEditRef = useLatestRef(handleEdit)
  const openActionModalRef = useLatestRef(openActionModal)
  // The id already opened, so a re-run (StrictMode, a new `loanPaymentStatus`) doesn't reopen it.
  const handledEditId = useRef<number | null>(null)
  const returnToDashboard = useRef(false)
  // The linked modal has been seen open, so its closing is what sends the page back.
  const linkedSeenOpen = useRef(false)
  const goBackToDashboard = useCallback(() => {
    if (canGoBack) {
      router.history.back()
    } else {
      navigate({ to: '/' })
    }
  }, [canGoBack, navigate, router])

  useEffect(() => {
    if (linkedId === undefined) {
      handledEditId.current = null
      return
    }
    if (handledEditId.current === linkedId) {
      return
    }
    if (linkedError) {
      handledEditId.current = linkedId
      // No dialog is open to hold it, and the page moves on, so the toast carries it.
      showToast(
        'status' in linkedError && linkedError.status === 404
          ? 'This transaction is no longer available.'
          : apiErrorMessage(linkedError) || 'This transaction is no longer available.'
      )
      if (linkedFrom === 'dashboard') {
        goBackToDashboard()
      } else {
        navigate({ to: '/transactions', search: (prev) => ({ view: prev.view }), replace: true })
      }
      return
    }
    if (!accountsData || !linkedTransaction || linkedTransaction.id !== linkedId) {
      return
    }
    handledEditId.current = linkedId
    returnToDashboard.current = linkedFrom === 'dashboard'
    linkedSeenOpen.current = false
    const status = loanPaymentStatus(linkedTransaction)
    // `handleEdit` itself refuses only a Limited row, so the edit right is checked here.
    if (
      !isLimited(linkedTransaction) &&
      linkedTransaction.permissions.can_edit &&
      (status === 'loan' || status === 'not_loan')
    ) {
      handleEditRef.current(linkedTransaction)
    } else {
      openActionModalRef.current(linkedTransaction)
    }
    navigate({ to: '/transactions', search: (prev) => ({ view: prev.view }), replace: true })
  }, [
    accountsData,
    goBackToDashboard,
    handleEditRef,
    linkedError,
    linkedFrom,
    linkedId,
    linkedTransaction,
    loanPaymentStatus,
    navigate,
    openActionModalRef,
    showToast,
  ])

  useEffect(() => {
    if (!returnToDashboard.current) {
      return
    }
    // `openEditFromModal` swaps the action modal for the form in one batch, so this
    // never reads false in between.
    if (isCreateModalOpen || isActionModalOpen) {
      linkedSeenOpen.current = true
      return
    }
    if (!linkedSeenOpen.current) {
      return
    }
    returnToDashboard.current = false
    linkedSeenOpen.current = false
    handledEditId.current = null
    goBackToDashboard()
  }, [goBackToDashboard, isActionModalOpen, isCreateModalOpen])

  const getTransactionMeta = useCallback(
    (transaction: Transaction) => {
      const currencyCode = (transaction.currency as CurrencyCode) || fallbackCurrency
      const amountKind: AmountKind = transaction.transaction_type === 'credit' ? 'in' : 'out'
      const amountLabel = formatAmount(amountKind, transaction.amount, currencyCode)
      const transferFeeLabel =
        transaction.transfer_fee && transaction.transfer_fee > 0
          ? formatCurrency(transaction.transfer_fee, currencyCode)
          : null
      const typeBadgeStyles = amountClass(amountKind)
      const amountClassName = amountClass(amountKind)

      // A Limited row names its accounts through references (a hidden one is a neutral
      // name with no id); every other row looks them up in the caller's account list.
      if (isLimited(transaction)) {
        return {
          accountLabel: transaction.account?.name || 'Account',
          sourceLabel: transaction.account?.name || 'Source',
          destinationLabel: transaction.counterpart?.name || 'Destination',
          categoryName: transaction.category_name,
          amountLabel,
          projectedLabel: null,
          transferFeeLabel,
          typeBadgeStyles,
          amountClass: amountClassName,
          budgetEntry: undefined,
          scheduleLabel: null,
        }
      }

      const primaryAccount = accounts.find((a) => a.id === transaction.account_id)
      // An unposted foreign debit or credit is listed by its face, in the face's own currency;
      // a row whose account is not in the list keeps its stored figure.
      const shown = primaryAccount
        ? rowAmount(transaction, primaryAccount.currency as CurrencyCode)
        : { amount: transaction.amount, currency: transaction.currency as CurrencyCode }
      const fromAccount = transaction.transfer_from_account_id
        ? accounts.find((a) => a.id === transaction.transfer_from_account_id)
        : undefined
      const toAccount = transaction.transfer_to_account_id
        ? accounts.find((a) => a.id === transaction.transfer_to_account_id)
        : undefined
      const projectedLabel =
        !transaction.is_posted && transaction.projected_amount && transaction.projected_currency
          ? formatCurrency(transaction.projected_amount, transaction.projected_currency as CurrencyCode)
          : null
      const categoryName = isSharedFull(transaction)
        ? transaction.category_name
        : transaction.category_id
        ? categories.find((cat) => cat.id === transaction.category_id)?.name ?? null
        : null
      const budgetEntry = isOwnerFull(transaction) && transaction.budget_entry_id
        ? budgetEntries.find((entry) => entry.id === transaction.budget_entry_id)
        : undefined
      const scheduleLabel = budgetEntry
        ? `${budgetEntry.name} (${formatCadenceLabel(budgetEntry.cadence)})`
        : null

      return {
        accountLabel: primaryAccount?.name || 'Account',
        sourceLabel: fromAccount?.name || primaryAccount?.name || 'Source',
        destinationLabel: toAccount?.name || 'Destination',
        categoryName,
        amountLabel: formatAmount(amountKind, shown.amount, shown.currency),
        projectedLabel,
        transferFeeLabel,
        typeBadgeStyles,
        amountClass: amountClassName,
        budgetEntry,
        scheduleLabel,
      }
    },
    [accounts, categories, fallbackCurrency, budgetEntries]
  )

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

  const handleBudgetEntrySelect = useCallback((entry: FullBudgetEntry | undefined) => {
    if (!entry) {
      setFormData((prev) => ({
        ...prev,
        budget_entry_id: undefined,
      }))
      return
    }

    // A link to an existing entry and Repeat or Installment (a new entry) exclude each other.
    setRepeatOn(false)
    setInstallment((prev) => ({ ...prev, on: false }))
    setFormData((prev) => {
      const nextAccountId = entry.account_id ?? prev.account_id
      const nextAccount = nextAccountId ? accounts.find((acc) => acc.id === nextAccountId) : undefined
      const nextCurrency = (entry.currency as CurrencyCode) || (nextAccount?.currency as CurrencyCode) || prev.currency
      const updated: TransactionFormState = {
        ...prev,
        budget_entry_id: entry.id,
        account_id: nextAccountId,
        currency: nextCurrency,
        projected_currency: prev.projected_currency ?? nextCurrency,
      }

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
      const occurrenceAmount = entry.next_occurrence_amount ?? entry.amount
      if (occurrenceAmount) {
        if (prev.is_posted) {
          updated.amount = prev.amount && prev.amount > 0 ? prev.amount : occurrenceAmount
        } else {
          updated.projected_amount = prev.projected_amount && prev.projected_amount > 0 ? prev.projected_amount : occurrenceAmount
        }
      }
      return updated
    })
  }, [accounts])

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-ink"></div>
      </div>
    )
  }

  if (!isAuthenticated) {
    return null // Will redirect
  }

  // Background saves (STU-605): rows with a save of their own pending, and display-only
  // "Saving…" rows for creates, kept until the list has refetched with the server row.
  const rowTargets = pendingTargets(outbox, 'transaction')
  const rowsStale = mainSettled && loadedKey !== `${filterKey}|${page}`
  const listedIds = new Set(transactions.map((transaction) => transaction.id))
  const inRange = (day: string) =>
    bounds.main !== null && (bounds.main.start === undefined || day >= bounds.main.start) && (bounds.main.end === undefined || day <= bounds.main.end)
  const pendingRows: PendingListRow[] = []
  for (const entry of outbox.entries) {
    if (entry.form !== 'transaction' || !entry.display || entry.targetId !== undefined) continue
    if (!inRange(entry.display.date)) continue
    const failed = entry.status === 'failed'
    pendingRows.push({
      key: `pending-${entry.clientId}`,
      ...entry.display,
      state: failed ? 'failed' : 'saving',
      editClientId: failed && entry.error && !entry.error.retryable ? entry.clientId : null,
    })
  }
  for (const completion of outbox.completions) {
    if (completion.form !== 'transaction' || !completion.display || completion.targetId !== undefined) continue
    if (completion.kind === 'delete' || !inRange(completion.display.date)) continue
    if (!completionShown(completion, listDrainSeq)) continue
    if (completion.serverId !== undefined && listedIds.has(completion.serverId)) continue
    pendingRows.push({ key: `pending-${completion.clientId}`, ...completion.display, state: 'saving', editClientId: null })
  }
  const lastPage = page >= pageWindow(totalTransactions, page, pageSize).pages
  const listItems = withPendingRows(transactions, pendingRows, page, lastPage)

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-96">
        <div className="text-center">
          <div className="loading-spinner mx-auto mb-4"></div>
          <p className="text-body font-medium">Loading transactions...</p>
        </div>
      </div>
    )
  }

  const viewerName = viewerDisplayName(user)
  const renderTransactionRow = (transaction: Transaction) => {
    const {
      accountLabel,
      sourceLabel,
      destinationLabel,
      categoryName,
      amountLabel,
      projectedLabel,
      transferFeeLabel,
      amountClass,
      scheduleLabel,
    } = getTransactionMeta(transaction)
    const rowDate = transactionDate(transaction)
    const exactDate = formatEntryDate(rowDate)
    const status = transactionStatus(transaction, today)
    const postedDay =
      !isLimited(transaction) && transaction.posting_date ? postingDay(transaction.posting_date) : null
    const postedDate =
      !isLimited(transaction) && transaction.posting_date
        ? postedDay
          ? formatEntryDate(postedDay)
          : 'Invalid date'
        : null
    // An unposted row reads on the gutter tone; the sheet's rule stays its only line.
    const cardStateClasses = transaction.is_posted ? '' : 'bg-sunken'
    const description = transactionDescription(transaction)?.trim() || 'Untitled transaction'
    // A row with a save of its own in the outbox is read-only until it settles (STU-605); rows
    // from another filter or page wait for the fresh ones.
    const pendingKind = rowTargets.get(transaction.id)
    const actionable = pendingKind === undefined && !rowsStale
    const open = () => {
      if (actionable) openActionModal(transaction)
    }
    const hasOriginal = !isLimited(transaction) && transaction.original_amount != null && transaction.original_currency

    // Each fact once: the date, the account (with who entered it, when that is worth saying) and the category (with the
    // type and a transfer's fee) lead; the rest (schedule, projected, original, posted, reconciled) fold into the third item, so a row is never taller than its one meta line.
    const sharedAccount =
      !isLimited(transaction) &&
      [transaction.account_id, transaction.transfer_from_account_id, transaction.transfer_to_account_id].some(
        (id) => id != null && isSharedAccount(accounts.find((a) => a.id === id)),
      )
    const by = createdByLabel(transaction.created_by, viewerName, sharedAccount || isLimited(transaction))
    // Each account name with its mark beside it: its bank's logo, the cash mark, or a card's network logo when it has
    // no bank (STU-813, STU-815). A full row whose account `accounts` lacks shows the looked-up name in place of its
    // fallback label; a Limited row keeps its reference's name. A transfer with no mark on either side keeps its one
    // line of text.
    const limited = isLimited(transaction)
    const nameOf = (id: number | null | undefined, label: string) => (limited ? label : accountOf(id)?.name ?? label)
    const named = (id: number | null | undefined, label: string) => (
      <>
        <RowAccountMark account={accountOf(id)} className="mr-1" networkClassName="mr-1 inline-block align-middle" />
        {nameOf(id, label)}
      </>
    )
    const sourceId = limited ? transaction.account?.id : transaction.transfer_from_account_id ?? transaction.account_id
    const destinationId = limited ? transaction.counterpart?.id : transaction.transfer_to_account_id
    const markedTransfer =
      transaction.transaction_type === 'transfer' && (hasRowMark(accountOf(sourceId)) || hasRowMark(accountOf(destinationId)))
    const singleId = limited ? transaction.account?.id : transaction.account_id
    const markedSingle = transaction.transaction_type !== 'transfer' && hasRowMark(accountOf(singleId))
    // One side of a transfer that shows a mark, as two columns: its mark (an empty column without one), never cut, and
    // its name, cut on its own.
    const side = (id: number | null | undefined, label: string) => (
      <>
        <span>
          <RowAccountMark account={accountOf(id)} className="mr-1" networkClassName="mr-1 block" />
        </span>
        <span className="min-w-0 truncate" data-row-account-name>
          {nameOf(id, label)}
        </span>
      </>
    )
    const accountText =
      transaction.transaction_type !== 'transfer'
        ? named(singleId, accountLabel)
        : `${nameOf(sourceId, sourceLabel)} to ${nameOf(destinationId, destinationLabel)}`
    const byText = by && (
      <>
        {' · '}
        <span data-testid="created-by">{by}</span>
      </>
    )
    const categoryText = transaction.transaction_type === 'transfer' ? categoryName || 'Transfer' : categoryName || 'Uncategorized'
    const typeText = TRANSACTION_TYPE_LABELS[transaction.transaction_type]
    // The facts after the account: the category (with the type and a transfer's fee), then the rest, folded.
    const laterFacts = [
      <span key="category">
        {categoryText}
        {categoryText !== typeText && (
          <>
            {' · '}
            <span className="font-medium text-muted">{typeText}</span>
          </>
        )}
        {transferFeeLabel && (
          <>
            {' · '}
            <span className="text-warn">Fee {transferFeeLabel}</span>
          </>
        )}
      </span>,
      scheduleLabel && <span key="schedule" className="text-ink">{scheduleLabel}</span>,
      projectedLabel && !transaction.is_posted && <span key="projected" className="text-ink">Projected {projectedLabel}</span>,
      hasOriginal && (
        <span key="original">Original {formatCurrency(transaction.original_amount ?? 0, transaction.original_currency as CurrencyCode)}</span>
      ),
      postedDate && postedDate !== exactDate && <span key="posted">Posted {postedDate}</span>,
      !isLimited(transaction) && transaction.is_reconciled && <span key="reconciled" className="font-semibold text-ok">Reconciled</span>,
    ]
    const metaItems = markedTransfer ? (
      // A transfer that shows a mark (STU-813, STU-815): the marks and " to " keep their room, and the names share what
      // is left, each cut on its own, so a long source name never pushes the destination's mark and name off a phone's
      // line. The facts after them take only the room the names leave, and are cut first. On a phone the accounts take
      // a full-width line of their own under the date (`MARKED_LINE`): beside it, two marks leave the names no room
      // (STU-815).
      <span className="flex items-center max-sm:contents">
        <span className="shrink-0 sm:mr-3">{exactDate}</span>
        <span className={`flex min-w-0 items-center sm:flex-1 ${MARKED_LINE}`}>
          <span
            className="grid grid-cols-[max-content_minmax(0,max-content)_max-content_max-content_minmax(0,max-content)] items-center"
            data-row-accounts
          >
            {side(sourceId, sourceLabel)}
            <span>{'\u00a0to\u00a0'}</span>
            {side(destinationId, destinationLabel)}
          </span>
          <span className="min-w-0 flex-1 truncate">
            {by && (
              <>
                {'\u00a0· '}
                <span data-testid="created-by">{by}</span>
              </>
            )}
            {foldFacts(laterFacts, 1).map((fact, i) => (
              <span key={i} className="ml-3">
                {fact}
              </span>
            ))}
          </span>
        </span>
      </span>
    ) : markedSingle ? (
      // One account that shows a mark (STU-815): on a phone the mark and name take a full-width line of their own under
      // the date (`MARKED_LINE`), so the name is never squeezed out. From `sm` up it reads as the one line the unmarked
      // rows keep.
      <span className="max-sm:contents">
        <span className="shrink-0">{exactDate}</span>
        <span className={`min-w-0 truncate space-x-3 sm:ml-3 ${MARKED_LINE}`}>
          {foldFacts([
            <span key="account" data-row-accounts>
              <RowAccountMark account={accountOf(singleId)} className="mr-1" networkClassName="mr-1 inline-block align-middle" />
              <span data-row-account-name>{nameOf(singleId, accountLabel)}</span>
              {byText}
            </span>,
            ...laterFacts,
          ], 2)}
        </span>
      </span>
    ) : (
      foldFacts([
        <span key="date">{exactDate}</span>,
        <span key="account">
          {accountText}
          {byText}
        </span>,
        ...laterFacts,
      ])
    )

    return (
      <Row
        key={transaction.id}
        data-transaction-id={transaction.id}
        data-pending={pendingKind}
        data-highlighted={highlightedId === transaction.id ? 'true' : undefined}
        className={`${actionable ? 'hover:bg-sunken cursor-pointer' : 'cursor-default'} ${pendingKind === 'delete' ? 'opacity-50' : ''} ${highlightedId === transaction.id ? 'ring-2 ring-inset ring-ink' : ''} ${cardStateClasses}`}
        wideMeta={markedTransfer || markedSingle}
        onOpen={open}
        openDisabled={!actionable}
        title={description}
        status={<StatusText tone={ROW_STATUS_TONES[status]} data-testid="transaction-status">{STATUS_LABELS[status]}</StatusText>}
        meta={<>{metaItems}</>}
        badges={
          pendingKind !== undefined ? (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-muted" data-testid="row-saving">
              <Spinner size="xs" />
              {pendingKind === 'delete' ? 'Deleting…' : 'Saving…'}
            </span>
          ) : undefined
        }
        tags={transaction.tags}
        amount={<p className={`text-lg font-bold ${amountClass}`}>{amountLabel}</p>}
      />
    )
  }

  const renderPendingRow = (row: PendingListRow) => {
    const editable = row.editClientId !== null
    const edit = () => {
      if (row.editClientId !== null) dispatch(outboxActions.editRequested(row.editClientId))
    }
    return (
      <Row
        key={row.key}
        kind="pending-row"
        data-state={row.state}
        className={editable ? 'cursor-pointer hover:bg-sunken' : 'opacity-70'}
        {...(editable
          ? {
              role: 'button',
              tabIndex: 0,
              onClick: edit,
              onKeyDown: (event: React.KeyboardEvent) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  edit()
                }
              },
            }
          : {})}
        title={row.description}
        meta={
          <>
            <span>{formatEntryDate(row.date)}</span>
            <span>{row.account}</span>
          </>
        }
        badges={
          <span className="inline-flex items-center gap-1 text-xs font-medium text-muted">
            {row.state === 'saving' ? (
              <>
                <Spinner size="xs" />
                Saving…
              </>
            ) : editable ? (
              'Not saved, tap to edit'
            ) : (
              'Not saved'
            )}
          </span>
        }
        amount={<p className="text-lg font-bold text-muted">{row.amount}</p>}
      />
    )
  }

  const pageView = pageWindow(totalTransactions, page, pageSize)

  // Nothing to add a transaction to when every account is read-only for the caller.
  const canAddTransactions = writableAccounts.length > 0

  const emptyState = (
    <div className="card p-6 text-center space-y-4">
      <div className="w-16 h-16 mx-auto rounded-full bg-sunken flex items-center justify-center text-muted">
        <Icon name="receipt" />
      </div>
      <div>
        <p className="text-lg font-semibold text-ink">No transactions found</p>
        <p className="text-sm text-muted mt-1">
          {hasActiveFilters
            ? 'No transactions match the current filters. Try adjusting them or reset to see more.'
            : 'No activity recorded for this month yet. Add your first transaction to get started.'}
        </p>
      </div>
      {canAddTransactions && (
        <Button
          variant="primary"
          onClick={() => setIsCreateModalOpen(true)}
          className="w-full sm:w-auto mx-auto"
        >
          Add transaction
        </Button>
      )}
    </div>
  )

  const loadErrorAlert = (
    <div className="card p-4 space-y-3" role="alert" data-testid="transactions-load-error">
      <p className="text-sm text-danger">Could not load transactions.</p>
      <Button
        variant="secondary"
        onClick={() => void refreshLists()}
        data-testid="transactions-retry"
      >
        Retry
      </Button>
    </div>
  )

  return (
    <div className="page">
      <PageHeader title="Transactions">
        {canAddTransactions && (
          <Button
            variant="primary"
            onClick={() => setIsCreateModalOpen(true)}
            className="w-full sm:w-auto justify-center"
          >
            Add transaction
          </Button>
        )}
      </PageHeader>

      <DueAndOverdueSection
        today={partitionDay}
        onPost={(transaction) => {
          openActionModal(transaction)
          handleInitPostingForm(transaction)
        }}
        onChanged={() => void refreshListsRef.current()}
        onOpenTransaction={openActionModal}
        transactionOffer={transactionOffer}
        onCheckTransaction={lookUpDueDestination}
        onSeeScheduled={seeScheduled}
        accountCurrencies={accountCurrencies}
        accountNames={accountNames}
        accountOf={accountOf}
        onLookUpAccount={lookUpLogoAccount}
      />

      {/* The list's controls (STU-687): the view switch, then one toolbar row of search, the Month | Year switch and its
          period (STU-825), and Filters. On a phone the Month | Year switch sits in the view switch's row instead (D9). The
          other filters open under it. */}
      <div ref={listCardRef} className="card space-y-2 p-1.5 sm:p-2" data-testid="transactions-list-card">
        <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
          <div className="flex items-center justify-between gap-2">
            <SegmentedControl
              className="flex items-center gap-2"
              aria-label="List view"
              options={[
                { value: 'to_date', label: 'To date', testId: 'view-to-date' },
                { value: 'scheduled', label: 'Scheduled', testId: 'view-scheduled' },
              ]}
              value={isScheduled ? 'scheduled' : 'to_date'}
              onChange={showView}
              segmentClassName="min-h-11 px-4 py-2 text-sm focus-ring"
            />
            {!isScheduled && periodSwitchInTopRow && periodSwitch}
            {!isScheduled && (
            <Button
              variant="secondary"
              onClick={() => setIsBreakdownOpen(true)}
              data-onboarding="spending-breakdown"
              className="px-2.5"
            >
              <Icon name="spending-breakdown" />
              <span className="sr-only sm:not-sr-only">Spending breakdown</span>
            </Button>
            )}
          </div>
          <div className="flex min-w-0 flex-1 items-center gap-2" data-testid="transactions-toolbar">
            <label htmlFor="transactions-search" className="sr-only">Search transactions</label>
            <div className="relative min-w-0 flex-1" data-busy-passthrough-box>
              <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-muted">
                <Icon name="search" />
              </div>
              <input
                id="transactions-search"
                type="text"
                data-busy-passthrough
                data-testid="transactions-search"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="input-field pl-10 focus-ring"
                placeholder="Search"
              />
            </div>
            {!isScheduled && (
            <>
            {!periodSwitchInTopRow && periodSwitch}
            <div className="flex shrink-0 items-center gap-1" data-testid="transactions-month">
              <Button
                variant="secondary"
                onClick={() => handlePeriodStep('prev')}
                className="px-2 py-1"
                aria-label={period === 'year' ? 'View previous year' : 'View previous month'}
              >
                <Icon name="caret-left" />
              </Button>
              <span className="whitespace-nowrap px-1 text-sm font-semibold text-ink">{currentPeriodLabel}</span>
              <Button
                variant="secondary"
                onClick={() => handlePeriodStep('next')}
                className="px-2 py-1"
                aria-label={period === 'year' ? 'View next year' : 'View next month'}
                disabled={isAtLatestPeriod}
              >
                <Icon name="caret-right" />
              </Button>
            </div>
            </>
            )}
            <Button
              variant="secondary"
              onClick={() => setShowFilters((prev) => !prev)}
              aria-expanded={showFilters}
              // The panel mounts only while it is open, so the button names it only then.
              aria-controls={showFilters ? 'transactions-filters' : undefined}
              className="shrink-0 px-2.5"
              data-testid="transactions-filters-toggle"
            >
              <Icon name="filter" />
              <span className="sr-only sm:not-sr-only">Filters</span>
            </Button>
          </div>
        </div>
        {(selectedCategoryNames.length > 0 || filterUncategorized || enteredBy === 'me' || (hasPanelFilters && !showFilters)) && (
          <div className="flex flex-wrap items-center gap-2 px-1 pb-1" aria-label="Active filters">
            {!isDrilledUncategorized && selectedCategoryNames.map((name) => (
              <Button
                variant="secondary"
                key={`category:${name}`}
                onClick={() => toggleCategoryFilter(name)}
                className="min-h-7 gap-1.5 px-3 py-0.5"
                aria-label={`Remove category filter ${name}`}
              >
                Category: {name}
                <Icon name="close" />
              </Button>
            ))}
            {filterUncategorized && (
              <Button
                variant="secondary"
                onClick={() => {
                  setFilterUncategorized(false)
                  if (isDrilledUncategorized) setSelectedCategoryNames([])
                }}
                className="min-h-7 gap-1.5 px-3 py-0.5"
                aria-label="Remove the No category filter"
              >
                No category
                <Icon name="close" />
              </Button>
            )}
            {enteredBy === 'me' && (
              <Button
                variant="secondary"
                onClick={() => setEnteredBy('everyone')}
                className="min-h-7 gap-1.5 px-3 py-0.5"
                aria-label="Remove the Only mine filter"
              >
                Only mine
                <Icon name="close" />
              </Button>
            )}
            {hasPanelFilters && !showFilters && (
              <Button variant="secondary" onClick={resetFilters}>
                Reset filters
              </Button>
            )}
          </div>
        )}
        {showFilters && (
          <div id="transactions-filters" className="space-y-6 border-t border-line px-2 pb-2 pt-4 sm:px-4" data-testid="transactions-filters">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="text-sm font-medium text-body">Date range: {dateRangeSummary}</p>
                <p className="text-xs text-muted">
                  {isScheduled
                    ? scheduledFrom !== '' || scheduledThrough !== ''
                      ? 'Custom range selected'
                      : 'From tomorrow, through a year ahead'
                    : isCustomRange
                      ? 'Custom range selected'
                      : period === 'year'
                        ? 'Automatically showing whole-year activity'
                        : 'Automatically showing whole-month activity'}
                </p>
              </div>
              {hasActiveFilters && (
                <Button
                  variant="secondary"
                  onClick={resetFilters}
                  className="self-start sm:self-auto"
                >
                  Reset filters
                </Button>
              )}
            </div>
            <div>
              <h3 id="filter-accounts-heading" className="text-sm font-semibold text-body">Accounts</h3>
              <div className="mt-2 sm:max-w-md">
                <AccountMultiSelect
                  groups={filterAccountGroups}
                  value={selectedAccountIds}
                  onChange={(ids) => setSelectedAccountIds(ids.filter((id): id is number => typeof id === 'number'))}
                  recentIds={recentAccounts.recentIds}
                  pinnedId={user?.main_account_id ?? undefined}
                  dataField="filter_accounts"
                  label="Accounts"
                  labelledBy="filter-accounts-heading"
                  emptyText="All accounts"
                />
              </div>
            </div>
          <div>
              <h3 className="text-sm font-semibold text-body">Transaction types</h3>
              <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Transaction types">
                <Segment
                  selected={selectedTypes.length === 0}
                  onClick={() => setSelectedTypes([])}
                  className="px-3 py-1.5 text-sm"
                  disabled={selectedTypes.length === 0}
                >
                  All types
                </Segment>
                {transactionTypeOptions.map((option) => (
                  <Segment
                    key={option.value}
                    selected={selectedTypes.includes(option.value)}
                    onClick={() => toggleTypeFilter(option.value)}
                    className="px-3 py-1.5 text-sm capitalize"
                  >
                    {option.label}
                  </Segment>
                ))}
          </div>
        </div>
            <div>
              <h3 id="filter-categories-heading" className="text-sm font-semibold text-body">Categories</h3>
              <div className="mt-2">
                <CategoryPicker
                  mode="multi"
                  byName
                  categories={categories}
                  value={selectedCategoryNames}
                  onChange={(ids) => setSelectedCategoryNames(ids.filter((id): id is string => typeof id === 'string'))}
                  maxSelected={MAX_CATEGORY_NAMES}
                  recentIds={recentCategoryNames}
                  dataField="filter_categories"
                  labelledBy="filter-categories-heading"
                  leading={[
                    {
                      key: 'all',
                      label: 'All categories',
                      selected: selectedCategoryNames.length === 0 && !filterUncategorized,
                      onClick: () => {
                        setSelectedCategoryNames([])
                        setFilterUncategorized(false)
                      },
                      disabled: selectedCategoryNames.length === 0 && !filterUncategorized,
                    },
                    {
                      key: 'none',
                      label: 'No category',
                      selected: filterUncategorized,
                      onClick: () => setFilterUncategorized((prev) => !prev),
                      italic: true,
                    },
                  ]}
                />
              </div>
              {selectedCategoryNames.length >= MAX_CATEGORY_NAMES && (
                <p className="mt-2 text-xs text-muted">
                  You can filter by up to {MAX_CATEGORY_NAMES} categories at once.
                </p>
              )}
      </div>
            <div>
              <h3 className="text-sm font-semibold text-body">Entered by</h3>
              <SegmentedControl
                className="mt-2 flex flex-wrap gap-2"
                aria-label="Entered by"
                options={[
                  { value: 'everyone', label: 'Everyone' },
                  { value: 'me', label: 'Only mine' },
                ]}
                value={enteredBy}
                onChange={setEnteredBy}
                segmentClassName="px-3 py-1.5 text-sm"
              />
              <p className="mt-2 text-xs text-muted">
                Only mine keeps the rows you own, including ones someone else recorded for you from your recurring entries.
              </p>
            </div>
            <div>
              <h3 className="text-sm font-semibold text-body">Tag</h3>
              <div className="mt-2">
                <TagFilter value={selectedTag} onChange={setSelectedTag} />
              </div>
            </div>
            {isScheduled ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="scheduled-from">From</label>
                <input
                  id="scheduled-from"
                  type="date"
                  data-testid="scheduled-from"
                  value={scheduled.start}
                  onChange={(e) => setScheduledFrom(e.target.value)}
                  className="input-field focus-ring"
                  min={scheduled.min}
                  max={scheduled.end}
                />
              </div>
              <div>
                <label className="label" htmlFor="scheduled-through">Through</label>
                <input
                  id="scheduled-through"
                  type="date"
                  data-testid="scheduled-through"
                  value={scheduled.end}
                  onChange={(e) => setScheduledThrough(e.target.value)}
                  className="input-field focus-ring"
                  min={scheduled.start}
                  max={scheduled.max}
                />
              </div>
            </div>
            ) : (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="transactions-custom-start">Custom start date</label>
                <input
                  id="transactions-custom-start"
                  type="date"
                  value={startDate}
                  onChange={(e) => handleCustomStartDateChange(e.target.value)}
                  className="input-field focus-ring"
                  max={endDate || undefined}
                />
              </div>
              <div>
                <label className="label" htmlFor="transactions-custom-end">Custom end date</label>
                <input
                  id="transactions-custom-end"
                  type="date"
                  value={endDate}
                  onChange={(e) => handleCustomEndDateChange(e.target.value)}
                  className="input-field focus-ring"
                  min={startDate || undefined}
                />
              </div>
            </div>
            )}
            {!isScheduled && isCustomRange && (
              <p className="text-xs text-muted">
                Month and year navigation snap back to whole months or years. Use reset to return to the current month view.
              </p>
            )}
                    </div>
        )}
      </div>

      {isScheduled ? (
        <ScheduledView
          filters={filterParams}
          range={scheduled}
          pageSize={pageSize}
          pageSizes={PAGE_SIZES}
          onPageSize={(size) => setPageSize(size as PageSize)}
          today={partitionDay}
          localDay={today}
          onOpenTransaction={openActionModal}
          onChanged={() => void refreshListsRef.current()}
          accountCurrencies={accountCurrencies}
          filtered={hasActiveFilters}
        />
      ) : (
      <>
      {/* Always mounted at a fixed height so showing it never moves the list. */}
      <p className="flex h-4 items-center gap-2 text-xs text-muted" role="status">
        {isRefreshing && (
          <>
            <span className="loading-spinner !h-3 !w-3" aria-hidden="true"></span>
            Updating...
          </>
        )}
        <SlowReload active={isRefreshing} />
      </p>
      {listItems.length === 0 ? (
        // Not before the first load settles; after that the previous state stays up while refreshing.
        isInitialLoading ? null : listError ? loadErrorAlert : emptyState
      ) : (
        <div className={`space-y-6 transition-opacity ${isRefreshing || rowsStale ? 'opacity-60' : ''}`} aria-busy={isRefreshing}>
          {listError && !listsCurrent && loadErrorAlert}
          <ListSheet>
            {listItems.map((item) => (item.kind === 'row' ? renderTransactionRow(item.row) : renderPendingRow(item.row)))}
          </ListSheet>
          {totalTransactions > 0 && (
            <nav className="flex flex-col gap-3 px-1 sm:flex-row sm:items-center sm:justify-between" aria-label="Transactions pages" data-testid="transactions-pager">
              <p className="text-xs text-muted">
                {pageView.from}–{pageView.to} of {totalTransactions}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="secondary"
                  onClick={() => goToPage(pageView.page - 1)}
                  disabled={pageView.page <= 1}
                >
                  Previous
                </Button>
                {pageItems(pageView.pages, pageView.page).map((item, index) =>
                  item === 0 ? (
                    <span key={`gap-${index}`} className="px-1 text-muted" aria-hidden="true">…</span>
                  ) : (
                    <button
                      type="button"
                      key={item}
                      onClick={() => goToPage(item)}
                      aria-current={item === pageView.page ? 'page' : undefined}
                      className={withSelection(item === pageView.page, 'px-3 py-1.5 text-sm')}
                    >
                      {item}
                    </button>
                  )
                )}
                <Button
                  variant="secondary"
                  onClick={() => goToPage(pageView.page + 1)}
                  disabled={pageView.page >= pageView.pages}
                >
                  Next
                </Button>
                <label className="flex items-center gap-2 text-xs text-muted">
                  Per page
                  <select
                    value={pageSize}
                    onChange={(event) => setPageSize(Number(event.target.value) as PageSize)}
                    className="input-field focus-ring !w-auto !py-1"
                  >
                    {PAGE_SIZES.map((size) => (
                      <option key={size} value={size}>{size}</option>
                    ))}
                  </select>
                </label>
              </div>
            </nav>
          )}
        </div>
      )}
      </>
      )}

      {isBreakdownOpen && (
        <SpendingBreakdownDialog
          startDate={startDate}
          endDate={endDate}
          tag={selectedTag}
          rangeLabel={breakdownRangeLabel}
          defaultCurrency={fallbackCurrency}
          onSelectCategory={(target) => {
            // Replaces any category selection and the uncategorized flag. Page 1 is set
            // explicitly so picking again from page 2 still resets, when the key would not change.
            setSelectedCategoryNames(target.names)
            setFilterUncategorized(target.uncategorized)
            goToPage(1)
            setIsBreakdownOpen(false)
          }}
          onClose={() => setIsBreakdownOpen(false)}
        />
      )}

      {isActionModalOpen && actionTransaction && (
        <div
          className="modal-backdrop fixed inset-0 z-50 overflow-y-auto bg-scrim/60"
          onClick={closeActionModal}
        >
          <div className="min-h-full flex items-center justify-center">
          <div
            className="w-full max-w-2xl bg-surface p-6"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-xl font-semibold text-ink">Transaction actions</h2>
                <p className="text-sm text-muted">
                  {transactionDescription(actionTransaction) || 'No description'}
                </p>
              </div>
                        <button
                onClick={closeActionModal}
                className="text-muted hover:text-body transition-colors duration-200"
                aria-label="Close actions modal"
              >
                <Icon name="close" />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="border border-line p-4">
                <h3 className="text-sm font-semibold text-body">Dates</h3>
                <dl className="mt-3 space-y-2 text-sm text-body">
                  <div className="flex justify-between gap-3">
                    <dt>Transaction</dt>
                    <dd className="text-right">
                      {actionModalMeta?.transactionDate}
                      {actionModalMeta?.transactionRelative && (
                        <span className="ml-2 text-muted">({actionModalMeta.transactionRelative})</span>
                      )}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt>Posting</dt>
                    <dd className="text-right">
                      {actionModalMeta?.postingDate}
                      {actionModalMeta?.postingRelative && (
                        <span className="ml-2 text-muted">({actionModalMeta.postingRelative})</span>
                      )}
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="border border-line p-4">
                <h3 className="text-sm font-semibold text-body">Details</h3>
                <dl className="mt-3 space-y-2 text-sm text-body">
                  <div className="flex justify-between">
                    <dt>Amount</dt>
                    <dd className={`${actionMeta?.amountClass ?? ''} font-medium`}>
                      {actionMeta?.amountLabel}
                    </dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>Type</dt>
                    <dd>{actionModalMeta?.typeLabel}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>Status</dt>
                    <dd className={STATUS_TEXT_CLASSES[transactionStatus(actionTransaction, today)]}>
                      {STATUS_LABELS[transactionStatus(actionTransaction, today)]}
                    </dd>
                  </div>
                  {actionTransaction.created_by && (
                    <div className="flex justify-between gap-3">
                      <dt>Created by</dt>
                      <dd className="text-right">{actionTransaction.created_by}</dd>
                    </div>
                  )}
                  {actionTransaction.transaction_type === 'transfer' && (
                    <>
                      <div className="flex justify-between gap-3">
                        <dt>From</dt>
                        <dd className="text-right">
                          {actionTransferMeta?.sourceLabel || 'Source account'}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-3">
                        <dt>To</dt>
                        <dd className="text-right">
                          {actionTransferMeta?.destinationLabel || 'Destination account'}
                        </dd>
                      </div>
                      {actionTransferMeta?.transferFeeLabel && (
                        <div className="flex justify-between gap-3">
                          <dt>Transfer fee</dt>
                          <dd className={`text-right ${amountClass('out')}`}>{actionTransferMeta.transferFeeLabel}</dd>
                        </div>
                      )}
                    </>
                  )}
                  {actionSchedule && (
                    <>
                      <div className="flex justify-between gap-3">
                        <dt>Recurring entry</dt>
                        <dd className="text-right text-ink font-medium">{actionSchedule.name}</dd>
                      </div>
                      <div className="flex justify-between gap-3">
                        <dt>Cadence</dt>
                        <dd>{formatCadenceLabel(actionSchedule.cadence)}</dd>
                      </div>
                      <div className="flex justify-between gap-3">
                        <dt>Scheduled Amount</dt>
                        <dd>{formatCurrency(actionSchedule.amount, actionSchedule.currency)}</dd>
                      </div>
                      <div className="flex justify-between gap-3">
                        <dt>Next occurrence</dt>
                        <dd>{formatEntryDate(actionSchedule.next_occurrence)}</dd>
                      </div>
                      {actionSchedule.lead_time_days ? (
                        <div className="flex justify-between gap-3 text-xs text-muted">
                          <dt>Reminder</dt>
                          <dd>{actionSchedule.lead_time_days} day{actionSchedule.lead_time_days === 1 ? '' : 's'} before</dd>
                        </div>
                      ) : null}
                      {actionSchedule.settlement === 'autopay' && (
                        <div className="flex justify-between gap-3 text-xs text-ink">
                          <dt>Autopay</dt>
                          <dd>Enabled</dd>
                        </div>
                      )}
                    </>
                  )}
                </dl>
              </div>
            </div>

            <div className="mt-6 space-y-4">
              {isOwnerFull(actionTransaction) && externalLink(actionTransaction.receipt_url) && (
                <a
                  href={externalLink(actionTransaction.receipt_url) ?? undefined}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="receipt-link"
                  className="block text-sm text-ink underline break-all"
                >
                  Open receipt link
                </a>
              )}
              {isOwnerFull(actionTransaction) && externalLink(actionTransaction.invoice_url) && (
                <a
                  href={externalLink(actionTransaction.invoice_url) ?? undefined}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="invoice-link"
                  className="block text-sm text-ink underline break-all"
                >
                  Open invoice link
                </a>
              )}
              {isOwnerFull(actionTransaction) && actionTransaction.receipt_url?.startsWith('/api/') && (
                <div className="space-y-2">
                  <Button
                    variant="secondary"
                    onClick={() => handleViewReceipt(actionTransaction.id)}
                    disabled={isReceiptLoading}
                    data-testid="view-receipt"
                  >
                    {isReceiptLoading ? 'Loading receipt…' : 'View receipt'}
                  </Button>
                  {receiptError && <p className="text-sm text-danger">{receiptError}</p>}
                  {receipt && receipt.transactionId === actionTransaction.id && (
                    receipt.type.startsWith('image/') ? (
                      <img src={receipt.url} alt="Receipt" data-testid="receipt-preview" className="max-h-80 border border-line" />
                    ) : (
                      <a href={receipt.url} download={`receipt-${actionTransaction.id}`} data-testid="receipt-download" className="text-sm text-ink underline">
                        Download receipt
                      </a>
                    )
                  )}
                </div>
              )}
              {isOwnerFull(actionTransaction) && actionPermissions.can_edit && (
                <div className="space-y-2">
                  <label htmlFor="receipt-file" className="block text-sm font-semibold text-body">
                    {actionTransaction.receipt_url ? 'Replace receipt' : 'Add a receipt'}
                  </label>
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <input
                      key={receiptInputKey}
                      id="receipt-file"
                      type="file"
                      accept=".jpg,.jpeg,.png,.pdf,.doc,.docx"
                      data-testid="receipt-file"
                      aria-invalid={receiptUploadError ? true : undefined}
                      aria-describedby={receiptUploadError ? 'receipt-upload-error' : undefined}
                      onChange={(event) => {
                        setReceiptFile(event.target.files?.[0] ?? null)
                        setReceiptUploadError(null)
                        setReceiptUploaded(false)
                      }}
                      className="min-w-0 text-sm text-body"
                    />
                    <Button
                      variant="secondary"
                      onClick={() => handleUploadReceipt(actionTransaction.id)}
                      disabled={isReceiptUploading || !receiptFile}
                      data-testid="upload-receipt"
                    >
                      {isReceiptUploading ? 'Uploading…' : 'Upload receipt'}
                    </Button>
                  </div>
                  {receiptUploadError && (
                    <p id="receipt-upload-error" role="alert" data-testid="receipt-upload-error" className="text-sm text-danger">
                      {receiptUploadError}
                    </p>
                  )}
                  {receiptUploaded && (
                    <p role="status" data-testid="receipt-upload-done" className="text-sm text-ok">Receipt uploaded.</p>
                  )}
                </div>
              )}
              {actionLoanStatus === 'pending' && (
                <p className="text-sm text-muted">Checking this transfer&apos;s destination account…</p>
              )}
              {actionLoanStatus === 'unavailable' && (
                <p className="text-sm text-warn">{DESTINATION_UNAVAILABLE}</p>
              )}
              {!actionPermissions.can_post &&
                !actionPermissions.can_revert &&
                !actionPermissions.can_edit &&
                !actionPermissions.can_delete && (
                  <p className="text-sm text-muted" data-testid="read-only-note">
                    You can view this transaction but not change it.
                  </p>
                )}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {actionTransaction.is_posted ? (
                  actionPermissions.can_revert && (
                  <Button
                    variant="secondary"
                    onClick={() => handleRevertPostedFromModal(actionTransaction)}
                    disabled={actionLocked}
                    className="flex min-h-11 py-2.5"
                  >
                    <Icon name="check" />
                    Mark as not posted
                  </Button>
                  )
                ) : (
                  actionPermissions.can_post && (
                  <Button
                    variant="secondary"
                    onClick={() => handleInitPostingForm(actionTransaction)}
                    disabled={actionLocked}
                    className="flex min-h-11 py-2.5"
                  >
                    <Icon name="check" />
                    Mark as posted
                  </Button>
                  )
                )}
                {actionPermissions.can_edit && (
                <Button
                  variant="primary"
                  onClick={() => openEditFromModal(actionTransaction)}
                  disabled={actionLocked}
                  className="flex min-h-11 py-2.5"
                >
                  <Icon name="edit" />
                  Edit transaction
                        </Button>
                )}
                {actionPermissions.can_delete && (
                        <Button
                  variant="danger"
                  onClick={() => handleDelete(actionTransaction)}
                  className="flex min-h-11 py-2.5"
                        >
                  <Icon name="delete" />
                  Delete transaction
                        </Button>
                )}
                      </div>
              {actionError && (
                <p className="text-sm text-danger" role="alert" data-testid="transaction-action-error">
                  {actionError}
                </p>
              )}
              {!actionTransaction.is_posted && actionPermissions.can_post && postingFormState.visible && (
                <div className="border border-ink p-4 space-y-3">
                  <p className="text-sm font-medium text-ink">
                    {postingFormState.projectedAmount
                      ? `Projected amount: ${formatCurrency(
                          postingFormState.projectedAmount,
                          postingFormState.projectedCurrency
                        )}`
                      : 'No projected amount recorded.'}
                  </p>
                  <p className="text-xs text-ink">
                    {postingFormState.needsConversion
                      ? `Enter the amount actually posted in ${postingFormState.accountCurrency}. The projection only estimates it.`
                      : postingFormState.statusOnly
                      ? 'Enter the figure this transfer needs before it can be posted.'
                      : 'Verify the received amount. Update it only if the actual amount differs.'}
                  </p>
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                    {(!postingFormState.statusOnly || postingFormState.needsConversion) && (
                    <div className="flex-1">
                      <label className="label text-ink">
                        {postingFormState.needsReceived ? `Amount sent (${postingFormState.accountCurrency})` : `Amount in ${postingFormState.accountCurrency}`}
                      </label>
                      <div className="relative">
                        <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-ink text-sm">
                          {getCurrencySymbol(postingFormState.accountCurrency)}
                        </span>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={postingFormState.amount}
                          onChange={(e) =>
                            setPostingFormState((prev) => ({
                              ...prev,
                              amount: e.target.value,
                              error: null,
                            }))
                          }
                          className="input-field pl-7 focus-ring"
                          placeholder="0.00"
                        />
                      </div>
                    </div>
                    )}
                    {!postingFormState.statusOnly &&
                      !postingFormState.needsConversion &&
                      postingFormState.projectedAmount &&
                      postingFormState.projectedAmount > 0 && (
                        <Button
                          variant="secondary"
                          onClick={() =>
                            setPostingFormState((prev) => ({
                              ...prev,
                              amount: String(prev.projectedAmount ?? ''),
                              error: null,
                            }))
                          }
                          className="min-h-9 px-3 py-1.5"
                        >
                          Use projected amount
                        </Button>
                      )}
                  </div>
                  {postingFormState.needsReceived && (
                    <div>
                      <label className="label text-ink" htmlFor="posting-received">
                        Amount received ({postingFormState.destinationCurrency})
                      </label>
                      <div className="relative">
                        <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-ink text-sm">
                          {getCurrencySymbol(postingFormState.destinationCurrency)}
                        </span>
                        <input
                          id="posting-received"
                          type="number"
                          step="0.01"
                          min="0"
                          value={postingFormState.received}
                          onChange={(e) =>
                            setPostingFormState((prev) => ({ ...prev, received: e.target.value, error: null }))
                          }
                          className="input-field pl-7 focus-ring"
                          placeholder="0.00"
                        />
                      </div>
                    </div>
                  )}
                  {!postingFormState.statusOnly && (
                    <div>
                      <label className="label text-ink" htmlFor="posting-form-date">
                        Posted on
                      </label>
                      <input
                        id="posting-form-date"
                        type="date"
                        value={postingFormState.postedOn}
                        onChange={(e) =>
                          setPostingFormState((prev) => ({ ...prev, postedOn: e.target.value, dateError: null, error: null }))
                        }
                        min={RECORD_DATE_MIN}
                        max={recordDateMax()}
                        className="input-field focus-ring"
                        aria-invalid={postingFormState.dateError ? true : undefined}
                        aria-describedby={postingFormState.dateError ? 'posting-form-date-error' : undefined}
                        data-testid="posting-form-date"
                      />
                      {postingFormState.dateError && (
                        <p id="posting-form-date-error" className="mt-1 text-xs text-danger" role="alert" data-testid="posting-form-date-error">
                          {postingFormState.dateError}
                        </p>
                      )}
                      {postingFormHint && (
                        <p className="mt-1 text-xs text-muted" data-testid="posting-form-hint">{postingFormHint}</p>
                      )}
                    </div>
                  )}
                  {postingFormState.error && (
                    <p className="text-xs text-danger" role="alert" data-testid="posting-error">{postingFormState.error}</p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="primary"
                      onClick={handleSavePostingForm}
                      disabled={actionLocked}
                    >
                      Save posted amount
                    </Button>
                    <Button
                      variant="quiet"
                      onClick={handleCancelPostingForm}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              )}
            </div>
        </div>
          </div>
      </div>
      )}

      {/* Create/Edit Modal */}
      {isCreateModalOpen && (
        <div className="modal-backdrop fixed inset-0 z-50 overflow-y-auto bg-scrim/60">
          <div className="min-h-full flex items-center justify-center">
          <div className="bg-surface p-6 w-full max-w-xl">
            <OverlayHostContext.Provider value={formOverlayHost.value}>
            <div className="flex items-start justify-between mb-4">
              <div>
                <h2 className="text-xl font-semibold text-ink">
              {editingTransaction ? 'Edit transaction' : 'Add transaction'}
            </h2>
                <p className="text-sm text-muted mt-1">
                  {formData.transaction_type === 'transfer'
                    ? 'Move funds between your accounts and optionally include fees.'
                    : 'Log income, expenses, and projections to keep budgets on track.'}
                </p>
              </div>
              <button
                onClick={() => {
                  setIsCreateModalOpen(false)
                  resetForm()
                }}
                className="text-muted hover:text-body transition-colors duration-200"
                aria-label="Close transaction modal"
              >
                <Icon name="close" />
              </button>
            </div>

            <form ref={transactionForm} onSubmit={handleSubmit} onInvalidCapture={handleInvalidCapture} className="space-y-5">
              <fieldset className="space-y-5 min-w-0">
              <div>
                <label className="label">Description</label>
                <DescriptionAutofillInput
                  value={formData.description}
                  onValueChange={(description) => {
                    setFormData((prev) => ({ ...prev, description }))
                    setFieldErrors((prev) => withoutError(prev, 'description'))
                  }}
                  enabled={!editingTransaction}
                  onAutofill={applyAutofill}
                  resetKey={autofillResetKey}
                  className="input-field focus-ring"
                  placeholder="Add notes about this transaction"
                  data-field="description"
                  {...fieldErrorProps(fieldErrors, 'description', fieldErrorId('description'))}
                  required
                />
                <FieldErrorText field="description" message={fieldErrors.description} />
              </div>
              <div>
                <label className="label" id="transaction-account-label">
                  {formData.transaction_type === 'transfer' ? 'From account' : 'Account'}
                </label>
                <AccountSelect
                  groups={writableAccountGroups}
                  value={formData.account_id || undefined}
                  onChange={(id) => {
                    if (typeof id !== 'number') return
                    markChanged('account_id', ...(formData.transaction_type === 'transfer' ? ['transfer_from_account_id' as const] : []))
                    handleAccountSelect(id)
                  }}
                  recentIds={recentAccounts.recentIds}
                  pinnedId={user?.main_account_id ?? undefined}
                  dataField="account_id"
                  label={formData.transaction_type === 'transfer' ? 'From account' : 'Account'}
                  labelledBy="transaction-account-label"
                  describedBy={fieldErrorProps(fieldErrors, 'account_id', fieldErrorId('account_id'))['aria-describedby']}
                  invalid={Boolean(fieldErrors.account_id)}
                />
                <FieldErrorText field="account_id" message={fieldErrors.account_id} />
                <p className="mt-2 text-xs text-muted">
                  {formData.transaction_type === 'transfer'
                    ? 'Funds will move out of this account.'
                    : 'This is the account where the transaction will be recorded.'}
                </p>
                {formData.account_id !== 0 && (
                  <p className="mt-1 text-xs text-muted">
                    Recording in {formData.currency} ({formCurrencySymbol})
                  </p>
                )}
              </div>
              
              {formData.transaction_type === 'transfer' && (
              <div>
                  <label className="label" id="transaction-destination-label">Destination account</label>
                  <AccountSelect
                    deselectable
                    groups={transferDestinationGroups}
                    value={formData.transfer_to_account_id}
                    onChange={(id) => {
                      const account = transferDestinationOptions.find((a) => a.id === id)
                      markChanged('transfer_to_account_id')
                      setFieldErrors((prev) => withoutError(prev, 'transfer_to_account_id'))
                      setFormData((prev) => ({
                        ...prev,
                        transfer_to_account_id: account ? account.id : undefined,
                        transfer_fee: account
                          ? destinationTransferFee(account, prev.transfer_fee)
                          : prev.transfer_fee,
                      }))
                    }}
                    recentIds={recentAccounts.recentIds}
                    pinnedId={user?.main_account_id ?? undefined}
                    dataField="transfer_to_account_id"
                    label="Destination account"
                    labelledBy="transaction-destination-label"
                    describedBy={fieldErrorProps(fieldErrors, 'transfer_to_account_id', fieldErrorId('transfer_to_account_id'))['aria-describedby']}
                    invalid={Boolean(fieldErrors.transfer_to_account_id)}
                    emptyText="Select a different source account to see destinations."
                  />
                  <FieldErrorText field="transfer_to_account_id" message={fieldErrors.transfer_to_account_id} />
                </div>
              )}
              
              {editingTransaction && isSharedFull(editingTransaction) ? (
                <div>
                  <label className="label">Category</label>
                  <p className="text-sm text-body" data-testid="shared-category">
                    {editingTransaction.category_name || 'Uncategorized'}
                  </p>
                  <p className="mt-1 text-xs text-muted">
                    The category belongs to {editingTransaction.created_by ?? 'the person who recorded this'} and
                    can&apos;t be changed here.
                  </p>
                </div>
              ) : (
              <div>
                <label className="label" id="transaction-category-label">
                  {formData.transaction_type === 'transfer' ? 'Contribution category' : 'Category'}
                </label>
                <CategoryPicker
                  mode="single"
                  categories={visibleCategories}
                  value={formData.category_id}
                  onChange={(id) => {
                    if (typeof id !== 'number') return
                    markChanged('category_id')
                    setFormData((prev) => ({ ...prev, category_id: id }))
                  }}
                  leading={[
                    {
                      key: 'none',
                      label: formData.transaction_type === 'transfer' ? 'None' : 'Uncategorized',
                      selected: formData.category_id === undefined,
                      onClick: () => {
                        markChanged('category_id')
                        setFormData((prev) => ({ ...prev, category_id: undefined }))
                      },
                    },
                  ]}
                  recentIds={recentCategories.recentIds}
                  dataField="category_id"
                  compact
                  labelledBy="transaction-category-label"
                />
                <p className="mt-2 text-xs text-muted">
                  {formData.transaction_type === 'transfer'
                    ? 'Tag this move (e.g. Savings, Investments) to track contributions. It stays out of income and expense totals.'
                    : `Showing ${TRANSACTION_TYPE_LABELS[formData.transaction_type].toLowerCase()} categories.`}
                </p>
              </div>
              )}

              <div>
                <label className="label">Transaction type</label>
                <SegmentedControl
                  className="flex flex-wrap gap-2"
                  aria-label="Transaction type"
                  options={transactionTypeOptions}
                  value={formData.transaction_type}
                  onChange={(value) => {
                    markChanged('transaction_type')
                    handleTypeChange(value)
                  }}
                  segmentClassName="px-3 py-1.5 text-sm capitalize"
                />
                {contextHint && (
                  <div className="mt-3 flex items-start gap-2 border border-line px-3 py-2 text-xs text-ink">
                    <Icon name="info" />
                    <div className="space-y-1">
                      <p>{contextHint.text}</p>
                      {contextHint.suggestTransfer && (
                        <button
                          type="button"
                          onClick={() => {
                            markChanged('transaction_type')
                            handleTypeChange('transfer')
                          }}
                          className="font-semibold text-ink underline-offset-2 hover:underline"
                        >
                          Switch to transfer
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {!formData.is_posted && (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="label" htmlFor="transaction-projected-amount">{installmentActive ? 'Purchase total' : crossCurrencyTransfer ? `Amount sent (${formData.currency})` : 'Amount'}</label>
                    <div className="relative">
                      <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-muted text-sm">
                        {projectedCurrencySymbol}
                      </span>
                      {installmentActive ? (
                        <input
                          type="text"
                          inputMode="decimal"
                          autoComplete="off"
                          value={installment.total}
                          onChange={(e) => changeInstallment({ total: e.target.value })}
                          className="input-field pl-7 focus-ring"
                          placeholder="0.00"
                          id="transaction-projected-amount"
                          data-field="projected_amount"
                          data-installment-total
                          {...installmentErrorProps('installment_total', installmentErrors.installment_total)}
                        />
                      ) : (
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={formData.projected_amount ?? ''}
                        onChange={(e) => {
                          const value = parseFloat(e.target.value)
                          setFormData((prev) => ({
                            ...prev,
                            projected_amount: Number.isNaN(value) ? undefined : value,
                          }))
                          setFieldErrors((prev) => withoutError(prev, 'projected_amount'))
                        }}
                        className="input-field pl-7 focus-ring"
                        placeholder="0.00"
                        id="transaction-projected-amount"
                        data-field="projected_amount"
                        {...fieldErrorProps(fieldErrors, 'projected_amount', fieldErrorId('projected_amount'))}
                  required
                      />
                      )}
                    </div>
                    {installmentActive
                      ? <InstallmentFieldError field="installment_total" message={installmentErrors.installment_total} />
                      : <FieldErrorText field="projected_amount" message={fieldErrors.projected_amount} />}
                  </div>
                  <div>
                    <label className="label">Currency</label>
                    <select
                      value={formData.projected_currency ?? formData.currency}
                      onChange={(e) =>
                        setFormData((prev) => ({
                          ...prev,
                          projected_currency: e.target.value as CurrencyCode,
                        }))
                      }
                      className="select-field focus-ring"
                    >
                      {currencyOptions.map((currency) => (
                        <option key={currency} value={currency}>
                          {currency}
                        </option>
                      ))}
                </select>
              </div>
                </div>
              )}
              
              {crossCurrencyTransfer && (
              <div>
                  <label className="label" htmlFor="transfer-received">Amount received ({destinationCurrency})</label>
                  <div className="relative">
                    <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-muted text-sm">
                      {getCurrencySymbol(destinationCurrency)}
                    </span>
                    <input
                      id="transfer-received"
                      type="number"
                      step="0.01"
                      min="0"
                      value={formData.received_amount ?? ''}
                      onChange={(e) => {
                        const value = parseFloat(e.target.value)
                        setFormData((prev) => ({
                          ...prev,
                          received_amount: Number.isNaN(value) ? undefined : value,
                        }))
                        setFieldErrors((prev) => withoutError(prev, 'received_amount'))
                      }}
                      className="input-field pl-7 focus-ring"
                      placeholder="0.00"
                      data-field="received_amount"
                      {...fieldErrorProps(fieldErrors, 'received_amount', fieldErrorId('received_amount'))}
                      required={formData.is_posted}
                    />
                  </div>
                  <FieldErrorText field="received_amount" message={fieldErrors.received_amount} />
                  <p className="mt-1 text-xs text-muted">
                    What lands in the destination, in {destinationCurrency}. {formData.is_posted ? 'Required to post a transfer between currencies.' : 'Needed before this transfer can be posted; until then the projection estimates it.'}
                  </p>
                </div>
              )}

              {formData.transaction_type === 'transfer' && (
              <div>
                  <label className="label">{transferIntoLoan ? 'Interest' : 'Transfer fee'}</label>
                  <div className="relative">
                    <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-muted text-sm">
                      {formCurrencySymbol}
                    </span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                      value={formData.transfer_fee ?? ''}
                      onChange={(e) => {
                        const value = parseFloat(e.target.value)
                        setFormData((prev) => ({
                          ...prev,
                          transfer_fee: Number.isNaN(value) ? undefined : value,
                        }))
                        setFieldErrors((prev) => withoutError(prev, 'transfer_fee'))
                      }}
                      className="input-field pl-7 focus-ring"
                      placeholder="0.00"
                      data-field="transfer_fee"
                      {...fieldErrorProps(fieldErrors, 'transfer_fee', fieldErrorId('transfer_fee'))}
                />
              </div>
                  <FieldErrorText field="transfer_fee" message={fieldErrors.transfer_fee} />
                  <p className="mt-1 text-xs text-muted">
                    {transferIntoLoan
                      ? "The interest part of this payment. Leave blank to split the amount at the loan's rate."
                      : 'Automatically deducted from the source account. Default is 0.'}
                  </p>
                </div>
              )}
              
              {formData.is_posted && (
              <div>
                  <label className="label" htmlFor="transaction-amount">{installmentActive ? 'Purchase total' : crossCurrencyTransfer ? `Amount sent (${formData.currency})` : 'Amount'}</label>
                  <div className="relative">
                    <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-muted text-sm">
                      {formCurrencySymbol}
                    </span>
                {installmentActive ? (
                <input
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      value={installment.total}
                      onChange={(e) => changeInstallment({ total: e.target.value })}
                      className="input-field pl-7 focus-ring"
                      placeholder="0.00"
                      id="transaction-amount"
                      data-field="amount"
                      data-installment-total
                      {...installmentErrorProps('installment_total', installmentErrors.installment_total)}
                />
                ) : (
                <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={formData.amount ?? ''}
                      onChange={(e) => {
                        const value = parseFloat(e.target.value)
                        setFormData((prev) => ({
                          ...prev,
                          amount: Number.isNaN(value) ? undefined : value,
                        }))
                        setFieldErrors((prev) => withoutError(prev, 'amount'))
                      }}
                      className="input-field pl-7 focus-ring"
                      placeholder="0.00"
                      id="transaction-amount"
                      data-field="amount"
                      {...fieldErrorProps(fieldErrors, 'amount', fieldErrorId('amount'))}
                  required
                />
                )}
              </div>
                  {installmentActive
                    ? <InstallmentFieldError field="installment_total" message={installmentErrors.installment_total} />
                    : <FieldErrorText field="amount" message={fieldErrors.amount} />}
                </div>
              )}
              
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                  <label className="label">Transaction date</label>
                <input
                  ref={transactionDateInput}
                  type="date"
                  value={formData.transaction_date}
                    onChange={(e) => {
                      const day = e.target.value
                      setPostedTouched(true)
                      // A future date starts the row as not posted. Moving the date back never ticks the box.
                      if (formData.is_posted && day > localToday()) setPostedState(false)
                      // A posted entry's posting date follows until the user edits or clears it (STU-836).
                      setFormData((prev) => ({
                        ...prev,
                        transaction_date: day,
                        ...(prev.is_posted && !postingDateTouched ? { posting_date: day || undefined } : {}),
                      }))
                      setDateErrors((prev) => ({ ...prev, transaction_date: undefined }))
                    }}
                    min={RECORD_DATE_MIN}
                    max={recordDateMax()}
                    className="input-field focus-ring"
                    aria-invalid={dateErrors.transaction_date ? true : undefined}
                    aria-describedby={dateErrors.transaction_date ? 'transaction-date-error' : undefined}
                    data-testid="transaction-date"
                    data-field="transaction_date"
                  required
                />
                {dateErrors.transaction_date && (
                  <p id="transaction-date-error" className="mt-1 text-xs text-danger" role="alert" data-testid="record-date-error">
                    {dateErrors.transaction_date}
                  </p>
                )}
              </div>
              <div>
                  <label className="label">Posting date (optional)</label>
                <input
                  ref={postingDateInput}
                  type="date"
                  value={formData.posting_date || ''}
                    onChange={(e) => {
                      setPostingDateTouched(true)
                      setFormData((prev) => ({
                        ...prev,
                        posting_date: e.target.value || undefined,
                      }))
                      setDateErrors((prev) => ({ ...prev, posting_date: undefined }))
                    }}
                    min={RECORD_DATE_MIN}
                    max={recordDateMax()}
                    className="input-field focus-ring disabled:cursor-not-allowed disabled:bg-sunken disabled:text-muted"
                    disabled={!formData.is_posted || firstCharge !== null}
                    aria-invalid={dateErrors.posting_date ? true : undefined}
                    aria-describedby={dateErrors.posting_date ? 'posting-date-error' : undefined}
                    data-testid="posting-date"
                    data-field="posting_date"
                  />
                  {dateErrors.posting_date && (
                    <p id="posting-date-error" className="mt-1 text-xs text-danger" role="alert" data-testid="record-date-error">
                      {dateErrors.posting_date}
                    </p>
                  )}
                  {editFormHint && (
                    <p className="mt-1 text-xs text-muted" data-testid="posting-date-hint">{editFormHint}</p>
                  )}
                </div>
              </div>
              
              <div className="flex flex-wrap gap-4">
                <label className="inline-flex items-center gap-2 text-sm text-body cursor-pointer">
                  <input
                    type="checkbox"
                    className="border-line text-ink"
                    checked={formData.is_posted}
                    onChange={(e) => {
                      setPostedTouched(true)
                      setPostedState(e.target.checked)
                    }}
                  />
                  <span>Mark as posted</span>
                </label>
              </div>
              {postedTouched && formData.is_posted && firstCharge === null && formData.transaction_date > localToday() && (
                <p className="-mt-2 text-xs text-muted" data-testid="future-posted-note">
                  This date is in the future. It will be saved as already posted.
                </p>
              )}

              {(!editingTransaction || editingTransaction.permissions.can_tag) && (
                <TagPicker
                  value={formData.tag_ids}
                  onChange={(tag_ids) => {
                    markChanged('tag_ids')
                    setFormData((prev) => ({ ...prev, tag_ids }))
                  }}
                />
              )}

              {offerInstallment && (
                <InstallmentSection
                  active={installmentActive}
                  onToggle={toggleInstallment}
                  total={installment.total}
                  months={installment.months}
                  onMonthsChange={(months) => changeInstallment({ months })}
                  errors={installmentErrors}
                  error={installmentError}
                  preview={installmentPreview}
                  deferral={installmentDeferral}
                />
              )}

              {offerRepeat && !installmentActive && (
                <RepeatSection
                  label={editingTransaction ? 'Make this repeat' : 'Repeat'}
                  help={
                    repeatBlockedReason ??
                    (repeatActive && repeatState.cardInstallmentCreate
                      ? 'This is the first of the payments. The amount is each payment, not the total.'
                      : 'Starts a recurring entry with this as its first payment.')
                  }
                  unavailableCopy={editingTransaction ? REPEAT_EDIT_UNAVAILABLE : REPEAT_UNAVAILABLE}
                  active={repeatActive}
                  blocked={repeatBlockedReason !== null}
                  onToggle={toggleRepeat}
                  schedule={repeatSchedule}
                  state={repeatState}
                  preview={repeatPreview}
                  settlementControl={repeatSettlement}
                  onChange={changeRepeat}
                  errors={repeatErrors}
                  error={repeatError}
                  unavailable={repeatUnavailable}
                  retryDisabled={false}
                  onRetry={() => {
                    // Retry the button that was refused: Create (or Update), or Save and add another.
                    const form = transactionForm.current
                    const used = submitterRef.current
                    const primary = form?.querySelector<HTMLElement>('button[type="submit"]:not([data-testid])')
                    form?.requestSubmit((used && form.contains(used) ? used : primary) ?? undefined)
                  }}
                />
              )}

              {formData.transaction_type !== 'transfer' && !repeatActive && !installmentActive && !(editingTransaction && isSharedFull(editingTransaction)) && (
                <div className="space-y-3">
                  <label className="label">Recurring entry (optional)</label>
                  <p className="text-xs text-muted">Link this to one of your recurring income or expenses.</p>
                  {matchingBudgetEntries.length === 0 ? (
                    <p className="text-sm text-muted">No recurring entries of this type yet.</p>
                  ) : (
                    <select
                      className="input-field focus-ring"
                      value={formData.budget_entry_id ?? ''}
                      onChange={(event) => {
                        const value = event.target.value
                        if (!value) {
                          handleBudgetEntrySelect(undefined)
                          return
                        }
                        const entryId = Number(value)
                        const entry = matchingBudgetEntries.find((candidate) => candidate.id === entryId)
                        handleBudgetEntrySelect(entry ?? undefined)
                      }}
                    >
                      <option value="">None</option>
                      {matchingBudgetEntries.map((entry) => (
                        <option key={entry.id} value={entry.id}>
                          {entry.name} ({formatCadenceLabel(entry.cadence)}, {formatCurrency(entry.amount, entry.currency)})
                        </option>
                      ))}
                    </select>
                  )}
                  {selectedBudgetEntry && (
                    <div className="bg-sunken p-3 text-xs text-body space-y-1">
                      <p className="font-semibold text-ink">{selectedBudgetEntry.name}</p>
                      <p>Cadence: {formatCadenceLabel(selectedBudgetEntry.cadence)}</p>
                      <p>Next due: {formatEntryDate(selectedBudgetEntry.next_occurrence)}</p>
                      <p>Amount: {formatCurrency(selectedBudgetEntry.amount, selectedBudgetEntry.currency)}</p>
                      {selectedBudgetEntry.settlement === 'autopay' && <p>Autopay enabled</p>}
                    </div>
                  )}
                </div>
              )}
              
              {/* Always mounted in create mode, so a screen reader knows the live region before it fills. */}
              {!editingTransaction && (
                <p role="status" data-testid="transaction-saved-notice" className="text-sm text-ok break-words">
                  {savedNotice}
                </p>
              )}
              {formError && (
                <p className="text-sm text-danger" role="alert" data-testid="transaction-form-error">
                  {formError}
                </p>
              )}
              </fieldset>
              <div className="flex flex-wrap gap-3 pt-2">
                <Button variant="primary" type="submit" className="flex-1" disabled={deferRefreshing}>
                  {editingTransaction ? 'Save changes' : 'Add transaction'}
                </Button>
                {!editingTransaction && (
                  <Button
                    variant="secondary"
                    type="submit"
                    className="flex-1"
                    disabled={deferRefreshing}
                    data-testid="save-and-add-another"
                  >
                    Save and add another
                  </Button>
                )}
                <Button
                  variant="quiet"
                  onClick={() => {
                    setIsCreateModalOpen(false)
                    resetForm()
                  }}
                  className="flex-1"
                >
                  Cancel
                </Button>
              </div>
            </form>
            <div ref={formOverlayHost.hostRef} className="contents" data-overlay-host="" />
            </OverlayHostContext.Provider>
          </div>
          </div>
        </div>
      )}
    </div>
  )
}
