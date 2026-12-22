import { createFileRoute, Link, useCanGoBack, useNavigate, useRouter, redirect } from '@tanstack/react-router'
import { useLazyGetTransactionsQuery, useGetTagsQuery, useGetAccountsQuery, useGetCategoriesQuery, useGetBudgetEntriesQuery, useGetTransactionQuery } from '../store/api'
import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import type {
  Transaction,
} from '../store/api'
import { ordinalDay, formatEntryDate, isLimited, isOwnerFull, listBounds, pageWindow, scheduledRange, postingDay, transactionDate, transactionDescription, transactionStatus, completionShown, pendingTargets } from '@tally-trace/shared'
import { accountPickerGroups } from '@tally-trace/shared'
import type { ListRange, TransactionStatus } from '@tally-trace/shared'
import { apiErrorMessage, apiErrorStatus } from '../utils/apiError'
import { useToast } from '../hooks/useToast'
import { useLatestRef, useRequestGeneration } from '../hooks/useRequestGeneration'
import { useManilaDay } from '../hooks/useManilaDay'
import { useToday } from '../hooks/useToday'
import { useAuth } from '../contexts/AuthContext'
import { createdByLabel, foldFacts, isSharedAccount, viewerDisplayName } from '../utils/createdBy'
import type { AppDispatch, RootState } from '../store'
import { outboxActions } from '../store/outbox'
import { formatCurrency, CurrencyCode } from '../utils/currency'
import { SpendingBreakdownDialog } from '../components/SpendingBreakdownDialog'
import { ListSheet } from '../components/ListSheet'
import { PageHeader } from '../components/PageHeader'
import { Row } from '../components/Row'
import { TagFilter } from '../components/TagFilter'
import { CategoryPicker } from '../components/GroupedPicker'
import { AccountMultiSelect } from '../components/AccountMultiSelect'
import { useRecentPicks } from '../hooks/useRecentPicks'
import { DueAndOverdueSection } from '../components/transactions/DueAndOverdueSection'
import type { TransactionOffer } from '../components/transactions/DueAndOverdueSection'
import { ScheduledView } from '../components/transactions/ScheduledView'
import { SlowReload, Spinner } from '../components/Loading'
import { LoadFailed, Outline, RefreshNotice } from '../components/Kept'
import { useKept } from '../hooks/useKept'
import { currentSessionGeneration } from '../store/baseQuery'
import { useAddress } from '../hooks/useAddress'
import { dayParam, listParam, monthParam, oneOf, positiveId, textParam, withoutYearsOutside } from '../utils/search'
import { recall, refuse, remember, viewKey } from '../store/visitCache'
import { Segment, SegmentedControl } from '../components/SegmentedControl'
import { withSelection } from '../utils/selection'
import { isLatestPeriod, periodRange, shownYear, stepPeriod, switchPeriod } from '../utils/period'
import type { Period } from '../utils/period'
import { Button, buttonClass } from '../components/Button'
import { Icon } from '../components/Icon'
import { RowAccountMark } from '../components/bankLogo/BankMark'
import { hasRowMark } from '../components/bankLogo/banks'
import { StatusText } from '../components/StatusText'
import { STATUS_LABELS, TRANSACTION_TYPE_LABELS, lockedBy, useTransactionDialogs } from '../components/transactions/useTransactionDialogs'
import { TransactionActionsModal } from '../components/transactions/TransactionActionsModal'
import { useAccountLookups } from '../components/transactions/useAccountLookups'
import { transactionMeta } from '../components/transactions/transactionMeta'
import { TransactionFormModal } from '../components/transactions/TransactionFormModal'
import type { StatusTone } from '../components/StatusText'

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

const formatDateWithOrdinal = (date: Date) => {
  if (Number.isNaN(date.getTime())) {
    return 'Invalid date'
  }
  const month = new Intl.DateTimeFormat('en-US', { month: 'short' }).format(date)
  const day = date.getDate()
  const year = date.getFullYear()
  return `${month} ${ordinalDay(day)}, ${year}`
}

/** A row's status as a dot and a word: Posted is done (ok); Pending and Planned stay quiet captions (STU-743). */
const ROW_STATUS_TONES: Record<TransactionStatus, StatusTone> = { posted: 'ok', pending: 'muted', planned: 'muted' }

/**
 * On a phone, a row that shows an account mark lays its meta out across the row's full width under the title and the
 * amount (`Row`'s `wideMeta`), so a wide amount never cuts the date, and puts its marks and names on a line of their
 * own after the date and before any tags (STU-815). From `sm` up they stay on the meta line.
 */
const MARKED_LINE = 'max-sm:basis-full'

const PAGE_SIZES = [25, 50, 100] as const
// Stable empties, so an unfiltered list's query arguments keep their identity between renders.
const NO_IDS: number[] = []
const NO_NAMES: string[] = []
const NO_TYPES: Transaction['transaction_type'][] = []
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

type EnteredBy = 'everyone' | 'me'

const TRANSACTION_TYPES: readonly Transaction['transaction_type'][] = ['credit', 'debit', 'transfer']

/** What the Transactions address carries: the list view, period and dates, search and filters (STU-971). */
interface TransactionsSearch {
  edit?: number
  from?: 'dashboard'
  view?: 'scheduled'
  period?: 'year'
  /** The month the period is anchored on, YYYY-MM; absent for the current one. */
  month?: string
  /** `custom`: the To date view lists `start` to `end`, an absent end being open. */
  range?: 'custom'
  start?: string
  end?: string
  /** The Scheduled view's own range; absent for today's defaults. */
  first?: string
  through?: string
  q?: string
  accounts?: number[]
  categories?: string[]
  uncategorized?: true
  by?: 'me'
  types?: Transaction['transaction_type'][]
  tag?: number
}

// `?edit=<id>` opens that transaction; `from=dashboard` goes back there when it closes.
// `?view=scheduled` lists what is coming after today instead of the month, so a reload or a link keeps it.
function readTransactions(raw: Record<string, unknown>): TransactionsSearch {
  const custom = raw.range === 'custom'
  return {
    edit: positiveId(raw.edit),
    from: oneOf(raw.from, ['dashboard'] as const),
    view: oneOf(raw.view, ['scheduled'] as const),
    period: oneOf(raw.period, ['year'] as const),
    month: monthParam(raw.month),
    range: custom ? 'custom' : undefined,
    start: custom ? dayParam(raw.start) : undefined,
    end: custom ? dayParam(raw.end) : undefined,
    first: dayParam(raw.first),
    through: dayParam(raw.through),
    q: textParam(raw.q),
    accounts: listParam(raw.accounts, positiveId),
    categories: listParam(raw.categories, textParam)?.slice(0, MAX_CATEGORY_NAMES),
    uncategorized: raw.uncategorized === true ? true : undefined,
    by: oneOf(raw.by, ['me'] as const),
    types: listParam(raw.types, (item) => oneOf(item, TRANSACTION_TYPES)),
    tag: positiveId(raw.tag),
  }
}

/** Every filter at its default: what Reset filters writes. The list view stays. */
const NO_FILTERS: Partial<TransactionsSearch> = {
  period: undefined,
  month: undefined,
  range: undefined,
  start: undefined,
  end: undefined,
  first: undefined,
  through: undefined,
  q: undefined,
  accounts: undefined,
  categories: undefined,
  uncategorized: undefined,
  by: undefined,
  types: undefined,
  tag: undefined,
}

export const Route = createFileRoute('/transactions')({
  component: TransactionsPage,
  validateSearch: readTransactions,
  // A day or month the server cannot read (a year outside 1 to 9999) is dropped when the address is arrived at.
  beforeLoad: ({ search, cause }) => {
    if (cause !== 'enter') return
    const kept = withoutYearsOutside(search, ['month', 'start', 'end', 'first', 'through'], 1, 9999)
    if (!kept) return
    // With neither end of the custom range left, the list is back to its period.
    if (kept.start === undefined && kept.end === undefined && (search.start ?? search.end) !== undefined) delete kept.range
    throw redirect({ to: '/transactions', search: kept, replace: true })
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

/** One page of the list, as it was answered, with the outbox drain it was asked after. */
interface ListPage {
  items: Transaction[]
  total: number
  drainSeq: number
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
  // Every choice is read from the address, so a reload, a link and Back show it again (STU-971).
  const [choices, choose] = useAddress('/transactions', readTransactions)
  const searchTerm = choices.q ?? ''
  const setSearchTerm = (q: string) => choose({ q: q === '' ? undefined : q })
  const [showFilters, setShowFilters] = useState(false)
  const [isBreakdownOpen, setIsBreakdownOpen] = useState(false)
  const selectedCategoryNames = choices.categories ?? NO_NAMES
  const setSelectedCategoryNames = (names: string[]) => choose({ categories: names.length > 0 ? names : undefined })
  const filterUncategorized = choices.uncategorized === true
  const setFilterUncategorized = (on: boolean) => choose({ uncategorized: on ? true : undefined })
  const enteredBy: EnteredBy = choices.by ?? 'everyone'
  const setEnteredBy = (by: EnteredBy) => choose({ by: by === 'me' ? by : undefined })
  const selectedTypes = choices.types ?? NO_TYPES
  const setSelectedTypes = (types: Transaction['transaction_type'][]) => choose({ types: types.length > 0 ? types : undefined })
  // The page's reads refresh on every return, with this visit's last figures on screen meanwhile (STU-970).
  const revalidate = { skip: !isAuthenticated, refetchOnMountOrArgChange: true }
  // Read to pick accounts, not to show balances: a save does not refetch it (see `getAccounts`).
  const accountsArgs = { is_active: true, limit: 100, forSelector: true }
  const accountsView = useKept(viewKey('accounts', accountsArgs), useGetAccountsQuery(accountsArgs, revalidate))
  const accountsData = accountsView.data
  const selectedAccountIds = useMemo(() => {
    const ids = choices.accounts ?? NO_IDS
    // A list cut short of the total can't say an account is unknown.
    if (accountsData === undefined || accountsData.total > accountsData.items.length) return ids
    const offered = ids.filter((id) => accountsData.items.some((account) => account.id === id))
    return offered.length === ids.length ? ids : offered
  }, [choices.accounts, accountsData])
  const setSelectedAccountIds = (ids: number[]) => choose({ accounts: ids.length > 0 ? ids : undefined })
  // A tag the address names that does not exist is not a filter; the Filters panel, which holds the control, may be shut.
  // Read only when the address names a tag: with none, the page asks for tags when a control needs them, as before.
  const tagsView = useKept(viewKey('tags'), useGetTagsQuery(undefined, { skip: choices.tag === undefined }))
  const unknownTag = tagsView.data !== undefined && !tagsView.data.some((tag) => tag.id === choices.tag)
  const selectedTag = unknownTag ? undefined : choices.tag
  const setSelectedTag = (tag: number | undefined) => choose({ tag })
  // The Scheduled view's own range: empty means the default (tomorrow, through a year ahead).
  const { view } = choices
  // The day every list membership is decided on: Manila's, the server's day. The main list
  // ends on it, the Due card keeps it and earlier and its Upcoming tab starts after it, so an
  // item is in one section whatever the viewer's time zone. A new Manila day refetches.
  const partitionDay = useManilaDay()
  const isScheduled = view === 'scheduled'
  const scheduledFrom = choices.first ?? ''
  const setScheduledFrom = (day: string) => choose({ first: day === '' ? undefined : day })
  const scheduledThrough = choices.through ?? ''
  const setScheduledThrough = (day: string) => choose({ through: day === '' ? undefined : day })
  const defaultMonthStartRef = useRef(getMonthStart(new Date()))
  const defaultMonthEndRef = useRef(getMonthEnd(defaultMonthStartRef.current))
  const todayMonthStart = useMemo(() => getMonthStart(new Date()), [])
  // Month or Year (STU-825): Month until chosen and after Reset filters. `currentMonth` anchors either.
  const period: Period = choices.period ?? 'month'
  const anchorMonth = choices.month
  const defaultAnchor = defaultMonthStartRef.current
  const currentMonth = useMemo(
    () => (anchorMonth === undefined ? defaultAnchor : parseDateInput(`${anchorMonth}-01`)),
    [anchorMonth, defaultAnchor],
  )
  const isCustomRange = choices.range === 'custom'
  const automatic = periodRange(period, currentMonth, todayMonthStart)
  const startDate = isCustomRange ? (choices.start ?? '') : formatDateInput(automatic.start)
  const endDate = isCustomRange ? (choices.end ?? '') : formatDateInput(automatic.end)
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
    defaultMonthStartRef.current = freshStart
    defaultMonthEndRef.current = getMonthEnd(freshStart)
    // Clearing filters also goes back to the Month, but it is not a move to that section.
    choose(NO_FILTERS, { keepScroll: true })
  }, [choose])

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

  const currentPeriodLabel = useMemo(
    () => (period === 'year' ? String(shownYear(currentMonth, todayMonthStart)) : formatMonthYear(currentMonth)),
    [period, currentMonth, todayMonthStart]
  )
  const isAtLatestPeriod = useMemo(
    () => isLatestPeriod(period, currentMonth, todayMonthStart),
    [period, currentMonth, todayMonthStart]
  )

  /** A step or a switch: back to whole months or years, anchored on `anchor`. */
  const showPeriod = (next: Period, anchor: Date) => {
    const month = formatDateInput(anchor).slice(0, 7)
    choose({
      period: next === 'year' ? next : undefined,
      month: month === formatDateInput(defaultMonthStartRef.current).slice(0, 7) ? undefined : month,
      range: undefined,
      start: undefined,
      end: undefined,
    })
  }

  const handlePeriodStep = (direction: 'prev' | 'next') => showPeriod(period, stepPeriod(period, currentMonth, direction, todayMonthStart))

  // One switch, placed by width (D9): in the top row below `sm`, where the toolbar has no room for it, and between the
  // search and the stepper from `sm` up.
  const periodSwitchInTopRow = useBelowSm()

  // Switching snaps back to the automatic range, as a step does: Year keeps the year shown, Month goes to the current
  // month in the current year and to January in an earlier one.
  const handlePeriodSwitch = (next: Period) => {
    if (next !== period) {
      showPeriod(next, switchPeriod(next, currentMonth, todayMonthStart))
    }
  }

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

  const toggleCategoryFilter = (name: string) => {
    if (selectedCategoryNames.includes(name)) {
      setSelectedCategoryNames(selectedCategoryNames.filter((value) => value !== name))
    } else if (selectedCategoryNames.length < MAX_CATEGORY_NAMES) {
      setSelectedCategoryNames([...selectedCategoryNames, name])
    }
  }

  const toggleTypeFilter = (value: Transaction['transaction_type']) => {
    setSelectedTypes(
      selectedTypes.includes(value) ? selectedTypes.filter((item) => item !== value) : [...selectedTypes, value]
    )
  }

  // A date typed here makes the range custom, keeping the other end as shown.
  const handleCustomStartDateChange = (value: string) => {
    const month = value ? value.slice(0, value.lastIndexOf('-')) : formatDateInput(currentMonth).slice(0, 7)
    choose({ range: 'custom', start: value || undefined, end: endDate || undefined, month })
  }

  const handleCustomEndDateChange = (value: string) => {
    choose({ range: 'custom', start: startDate || undefined, end: value || undefined })
  }

  const [triggerTransactions] = useLazyGetTransactionsQuery()
  const beginTransactionsRequest = useRequestGeneration()
  const categoriesArgs = { is_active: true }
  const categoriesView = useKept(viewKey('categories', categoriesArgs), useGetCategoriesQuery(categoriesArgs, revalidate))
  const categoriesData = categoriesView.data
  const budgetEntriesArgs = { is_active: true, limit: 200 }
  const budgetEntriesView = useKept(viewKey('budget-entries', budgetEntriesArgs), useGetBudgetEntriesQuery(budgetEntriesArgs, revalidate))
  const budgetEntriesData = budgetEntriesView.data
  const lookupViews = [accountsView, categoriesView, budgetEntriesView]
  // The rows wait for the names they are read with.
  const lookupsPending = lookupViews.some((view) => view.phase === 'pending')
  const failedLookups = lookupViews.filter((view) => view.phase === 'error')
  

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
  // The page's one account lookup: transfer destinations (the dialogs' loan lock), the Due card's rows and the logos.
  const {
    resolvedDestinations,
    freshAccounts,
    resetLookups,
    loanPaymentStatus,
    lookUpDestination,
    lookUpDueDestination,
    lookUpLogoAccount,
  } = useAccountLookups(accounts, accountsData !== undefined)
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
  // The last page loaded here, under the filters and page it was asked for. Another selection's rows never show: a
  // view not loaded yet reads this visit's memory, and else shows the outline.
  const [loaded, setLoaded] = useState<{ key: string; page: ListPage } | null>(null)
  const accountsById = useMemo(() => new Map(accounts.map((account) => [account.id, account])), [accounts])
  const accountOf = useCallback(
    (id: number | null | undefined) => (id == null ? undefined : accountsById.get(id) ?? freshAccounts[id] ?? undefined),
    [accountsById, freshAccounts]
  )
  // Whether the list reflects its latest request. A failure keeps the rows already on screen and never turns them
  // into an empty list.
  const [mainCurrent, setMainCurrent] = useState(false)
  // The view whose last load failed.
  const [failedKey, setFailedKey] = useState<string | null>(null)
  const listsCurrent = mainCurrent
  const [isMainLoading, setIsMainLoading] = useState(false)
  const outbox = useSelector((state: RootState) => state.outbox)
  const drainSeqRef = useLatestRef(outbox.drainSeq)
  const [mountDrainSeq] = useState(outbox.drainSeq)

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
  const requestKey = `${filterKey}|${page}`
  const listKey = viewKey('transactions/page', requestKey)
  const shown = loaded?.key === requestKey ? loaded.page : recall<ListPage>(listKey)
  const transactions = useMemo(() => shown?.items ?? [], [shown])
  // The count belongs to the filters, not the page, so the pager stays while another page loads.
  const knownTotal = useRef<{ filterKey: string; total: number }>()
  if (shown) knownTotal.current = { filterKey, total: shown.total }
  const totalTransactions = shown?.total ?? (knownTotal.current?.filterKey === filterKey ? knownTotal.current.total : 0)
  // The outbox drain the rows on screen were loaded under: a save finished since then still shows as "Saving…".
  const listDrainSeq = shown?.drainSeq ?? loaded?.page.drainSeq ?? mountDrainSeq
  const listError = failedKey === requestKey
  // "Updating..." is for a refresh of rows on screen; a first load shows the outline.
  const isRefreshing = isMainLoading && shown !== undefined
  // The accounts the listed rows name, for the card network logos beside their names (STU-813): read from `accounts`,
  // and those it lacks looked up (`lookUpLogoAccount`).
  const listedAccountIds = useMemo(
    () => [...new Set(transactions.flatMap(rowAccountIds).filter((id): id is number => id != null))],
    [transactions]
  )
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
    (next: 'to_date' | 'scheduled', state?: { keepScroll: true }) => {
      void navigate({
        to: '/transactions',
        search: { ...choices, view: next === 'scheduled' ? 'scheduled' : undefined },
        state,
      })
    },
    [navigate, choices]
  )
  // "See everything scheduled" on the Due card: switch the list and bring it into view.
  const seeScheduled = useCallback(() => {
    showView('scheduled', { keepScroll: true })
    requestAnimationFrame(() => listCardRef.current?.scrollIntoView({ block: 'start' }))
  }, [showView])

  const loadTransactions = useCallback(
    async () => {
      if (!isAuthenticated) {
        return
      }
      const isCurrent = beginTransactionsRequest(true)
      const requestKey = `${filterKey}|${page}`
      const key = viewKey('transactions/page', requestKey)
      const startedIn = currentSessionGeneration()
      const drainAtStart = drainSeqRef.current
      let refetching = false
      const show = (items: Transaction[], total: number) => {
        const next: ListPage = { items, total, drainSeq: drainAtStart }
        remember(key, next, startedIn)
        setLoaded({ key: requestKey, page: next })
        setFailedKey(null)
        setMainCurrent(true)
      }
      try {
        setIsMainLoading(true)
        setMainCurrent(false)
        if (bounds.main === null) {
          show([], 0)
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
        show(result.items, result.total)
      } catch (error) {
        if (!isCurrent()) return
        console.error('Error loading transactions:', error)
        // Refused rows are dropped; any other failure keeps them.
        const status = apiErrorStatus(error)
        if (status === 403 || status === 404) {
          refuse(key)
          setLoaded(null)
        }
        setFailedKey(requestKey)
      } finally {
        if (isCurrent() && !refetching) setIsMainLoading(false)
      }
    },
    [beginTransactionsRequest, bounds.main, drainSeqRef, filterKey, filterParams, goToPage, isAuthenticated, page, pageSize, triggerTransactions]
  )

  // After a change the main list is fetched again under the filters and page now on screen; the
  // Due card's queries refetch on their own (the `Transaction` tag).
  const refreshLists = useCallback(async () => {
    // Every account is asked for again, once, as the rows and the Due card next need it (STU-813).
    resetLookups()
    await loadTransactions()
  }, [loadTransactions, resetLookups])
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

  const getTransactionMeta = useCallback(
    (transaction: Transaction) => transactionMeta(transaction, { accounts, categories, budgetEntries, fallbackCurrency }),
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
    isActionModalOpen,
    writableAccounts,
    openActionModal,
    handleInitPostingForm,
  } = dialogs

  // Every account a listed row names is looked up for its logo when `accounts` lacks it (`useAccountLookups`).
  useEffect(() => {
    for (const accountId of listedAccountIds) {
      lookUpLogoAccount(accountId)
    }
  }, [listedAccountIds, lookUpLogoAccount])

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
        choose({ edit: undefined, from: undefined })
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
    choose({ edit: undefined, from: undefined })
  }, [
    accountsData,
    choose,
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
  // A row's pending edit may come from an account page too (STU-894).
  const rowTargets = pendingTargets(outbox, 'transaction')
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

  const listPending = lookupsPending || (shown === undefined && !listError)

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
    // A row with a save of its own in the outbox is read-only until it settles (STU-605).
    const pendingKind = rowTargets.get(transaction.id)
    const actionable = pendingKind === undefined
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

  const pager = totalTransactions > 0 && (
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

      <RefreshNotice of={lookupViews} />
      {failedLookups.length > 0 && (
        <LoadFailed message="Could not load accounts and categories." onRetry={() => failedLookups.forEach((view) => view.retry())} />
      )}

      {lookupsPending ? (
        <div className="card p-4">
          <Outline label="Loading what is due" testId="due-outline" />
        </div>
      ) : (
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
      )}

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
                      onClick: () => setFilterUncategorized(!filterUncategorized),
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
              <div className="mt-2 flex flex-wrap items-center gap-3">
                <TagFilter value={selectedTag} onChange={setSelectedTag} />
                {selectedTag !== undefined && (
                  <Link
                    to="/tags/$tagId"
                    params={{ tagId: String(selectedTag) }}
                    className={buttonClass('quiet', 'min-h-8 px-2.5 py-1')}
                    data-variant="quiet"
                    data-testid="tag-view-summary"
                  >
                    View summary
                  </Link>
                )}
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

      {isScheduled && lookupsPending ? (
        <Outline label="Loading scheduled transactions" />
      ) : isScheduled ? (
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
      {listPending ? (
        <div className="space-y-6">
          <Outline label="Loading transactions" rows={6} testId="transactions-outline" />
          {/* A save in progress still shows while the rows load. */}
          {pendingRows.length > 0 && (
            <ListSheet>
              {withPendingRows([], pendingRows, page, lastPage).flatMap((item) => (item.kind === 'row' ? [] : [renderPendingRow(item.row)]))}
            </ListSheet>
          )}
          {pager}
        </div>
      ) : listItems.length === 0 ? (
        listError ? loadErrorAlert : emptyState
      ) : (
        <div className={`space-y-6 transition-opacity ${isRefreshing ? 'opacity-60' : ''}`} aria-busy={isRefreshing}>
          {listError && !listsCurrent && loadErrorAlert}
          <ListSheet>
            {listItems.map((item) => (item.kind === 'row' ? renderTransactionRow(item.row) : renderPendingRow(item.row)))}
          </ListSheet>
          {pager}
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

      {!lookupsPending && (
        <>
          <TransactionActionsModal dialogs={dialogs} />

          <TransactionFormModal dialogs={dialogs} />
        </>
      )}
    </div>
  )
}
