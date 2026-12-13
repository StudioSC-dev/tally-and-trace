import { createFileRoute, useCanGoBack, useNavigate, useRouter } from '@tanstack/react-router'
import { useLazyGetTransactionsQuery, useGetAccountsQuery, useLazyGetAccountQuery, useGetCategoriesQuery, useGetBudgetEntriesQuery, useGetTransactionQuery } from '../store/api'
import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import type {
  Account,
  Transaction,
} from '../store/api'
import { ordinalDay, formatCadenceLabel, fieldErrorProps, formatEntryDate, isLimited, isOwnerFull, isSharedFull, listBounds, localToday, pageWindow, scheduledRange, postingDay, RECORD_DATE_MIN, recordDateMax, rowAmount, transactionDate, transactionDescription, transactionStatus, withoutError, completionShown, pendingTargets } from '@tally-trace/shared'
import { accountPickerGroups } from '@tally-trace/shared'
import type { ListRange, TransactionStatus } from '@tally-trace/shared'
import { apiErrorMessage } from '../utils/apiError'
import { useToast } from '../hooks/useToast'
import { useLatestRef, useRequestGeneration } from '../hooks/useRequestGeneration'
import { useManilaDay } from '../hooks/useManilaDay'
import { useToday } from '../hooks/useToday'
import { useAuth } from '../contexts/AuthContext'
import { createdByLabel, foldFacts, isSharedAccount, viewerDisplayName } from '../utils/createdBy'
import type { AppDispatch, RootState } from '../store'
import { outboxActions } from '../store/outbox'
import { formatCurrency, getCurrencySymbol, CurrencyCode } from '../utils/currency'
import { amountClass, formatAmount } from '../utils/amount'
import type { AmountKind } from '../utils/amount'
import { SpendingBreakdownDialog } from '../components/SpendingBreakdownDialog'
import { ListSheet } from '../components/ListSheet'
import { PageHeader } from '../components/PageHeader'
import { Row } from '../components/Row'
import { TagFilter } from '../components/TagFilter'
import { TagPicker } from '../components/TagPicker'
import { RepeatSection } from '../components/transactions/RepeatSection'
import { DescriptionAutofillInput } from '../components/transactions/DescriptionAutofillInput'
import { InstallmentSection, InstallmentFieldError } from '../components/transactions/InstallmentSection'
import { installmentErrorProps } from '../components/transactions/installmentField'
import { CategoryPicker } from '../components/GroupedPicker'
import { AccountMultiSelect } from '../components/AccountMultiSelect'
import { AccountSelect } from '../components/AccountSelect'
import { OverlayHostContext } from '../components/OverlayHost'
import { useRecentPicks } from '../hooks/useRecentPicks'
import { DueAndOverdueSection } from '../components/transactions/DueAndOverdueSection'
import type { TransactionOffer } from '../components/transactions/DueAndOverdueSection'
import { ScheduledView } from '../components/transactions/ScheduledView'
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
import { DESTINATION_UNAVAILABLE, REPEAT_EDIT_UNAVAILABLE, REPEAT_UNAVAILABLE, TRANSACTION_TYPE_LABELS, fieldErrorId, lockedBy, useTransactionDialogs } from '../components/transactions/useTransactionDialogs'
import type { LoanPaymentStatus, TransactionField } from '../components/transactions/useTransactionDialogs'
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

function FieldErrorText({ field, message }: { field: TransactionField; message: string | undefined }) {
  if (!message) return null
  return (
    <p id={fieldErrorId(field)} className="mt-1 text-xs text-danger" role="alert" data-testid={`field-error-${field}`}>
      {message}
    </p>
  )
}

// Repeat in Add Transaction (STU-584): the schedule the new recurring entry takes. Its first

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


export function TransactionsPage() {
  const { user, isAuthenticated, isLoading: authLoading } = useAuth()
  const navigate = useNavigate()
  const fallbackCurrency = (user?.default_currency as CurrencyCode) || 'PHP'

  useEffect(() => {
    if (!authLoading && !isAuthenticated) {
      navigate({ to: '/login', search: { message: undefined } })
    }
  }, [isAuthenticated, authLoading, navigate])

  const showToast = useToast()
  const dispatch = useDispatch<AppDispatch>()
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
  const defaultMonthStartRef = useRef(getMonthStart(new Date()))
  const defaultMonthEndRef = useRef(getMonthEnd(defaultMonthStartRef.current))
  const [currentMonth, setCurrentMonth] = useState<Date>(defaultMonthStartRef.current)
  // Month or Year (STU-825): Month on every load and after Reset filters. `currentMonth` anchors either.
  const [period, setPeriod] = useState<Period>('month')
  const [startDate, setStartDate] = useState<string>(() => formatDateInput(defaultMonthStartRef.current))
  const [endDate, setEndDate] = useState<string>(() => formatDateInput(defaultMonthEndRef.current))
  const [isCustomRange, setIsCustomRange] = useState(false)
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
  const { data: accountsData, isLoading: isAccountsLoading } = useGetAccountsQuery(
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
  

  const accounts = useMemo(() => accountsData?.items ?? [], [accountsData])
  const accountCurrencies = useMemo(
    () => new Map(accounts.map((account) => [account.id, account.currency as CurrencyCode])),
    [accounts],
  )
  const accountNames = useMemo(
    () => new Map(accounts.map((account) => [account.id, account.name])),
    [accounts],
  )
  // The form pickers' recent choices on this device, written only after a save succeeds.
  const recentAccounts = useRecentPicks('account')
  const recentCategories = useRecentPicks('category')
  // The Accounts filter offers every account the caller can see.
  const filterAccountGroups = useMemo(() => accountPickerGroups(accounts), [accounts])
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

  const dialogs = useTransactionDialogs({
    partitionDay,
    today,
    recentAccounts,
    recentCategories,
    loanPaymentStatus,
    lookUpDestination,
    resolvedDestinations,
    getTransactionMeta,
    onChanged: () => void refreshListsRef.current(),
  })
  const {
    isCreateModalOpen,
    setIsCreateModalOpen,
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
    setPostedTouched,
    postingDateTouched,
    setPostingDateTouched,
    dateErrors,
    setDateErrors,
    transactionDateInput,
    postingDateInput,
    fieldErrors,
    setFieldErrors,
    actionError,
    formError,
    repeatErrors,
    repeatError,
    repeatUnavailable,
    installment,
    installmentErrors,
    installmentError,
    savedNotice,
    submitterRef,
    deferRefreshing,
    transactionForm,
    postingFormState,
    setPostingFormState,
    formData,
    setFormData,
    markChanged,
    autofillResetKey,
    currencyOptions,
    writableAccounts,
    writableAccountGroups,
    formOverlayHost,
    transferDestinationOptions,
    transferDestinationGroups,
    matchingBudgetEntries,
    selectedBudgetEntry,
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
    changeRepeat,
    offerInstallment,
    installmentActive,
    firstCharge,
    installmentDeferral,
    installmentPreview,
    changeInstallment,
    toggleInstallment,
    toggleRepeat,
    actionLoanStatus,
    actionLocked,
    actionPermissions,
    destinationTransferFee,
    transferIntoLoan,
    contextHint,
    crossCurrencyTransfer,
    destinationCurrency,
    formCurrencySymbol,
    projectedCurrencySymbol,
    handleAccountSelect,
    applyAutofill,
    handleTypeChange,
    openActionModal,
    closeActionModal,
    handleUploadReceipt,
    handleViewReceipt,
    setPostedState,
    resetForm,
    handleInvalidCapture,
    handleSubmit,
    handleDelete,
    handleRevertPostedFromModal,
    handleInitPostingForm,
    handleSavePostingForm,
    handleCancelPostingForm,
    openEditFromModal,
    actionModalMeta,
    actionMeta,
    actionTransferMeta,
    actionSchedule,
    handleBudgetEntrySelect,
  } = dialogs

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


  const isLoading = isInitialLoading || isAccountsLoading || isCategoriesLoading || budgetEntriesLoading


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
  const openTransactionRef = useLatestRef(dialogs.openTransaction)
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
    openTransactionRef.current(linkedTransaction)
    navigate({ to: '/transactions', search: (prev) => ({ view: prev.view }), replace: true })
  }, [
    accountsData,
    goBackToDashboard,
    linkedError,
    linkedFrom,
    linkedId,
    linkedTransaction,
    loanPaymentStatus,
    navigate,
    openTransactionRef,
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
