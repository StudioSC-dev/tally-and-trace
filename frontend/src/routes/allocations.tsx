import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { useAddress } from '../hooks/useAddress'
import { oneOf, positiveId, textParam } from '../utils/search'
import {
  useLazyGetAllocationsQuery,
  useLazyGetAllocationQuery,
  useLazyGetBudgetEntriesQuery,
  useGetAccountsQuery,
  useGetCardCreditsQuery,
  useGetCategoriesQuery,
  useGetRankedAllocationsQuery,
  useCreateAllocationMutation,
  useUpdateAllocationMutation,
  useDeleteAllocationMutation,
  useSetInstallmentAutoPostMutation,
  useArchiveBudgetEntryMutation,
  useUnarchiveBudgetEntryMutation,
} from '../store/api'
import type {
  Allocation,
  BudgetEntry,
  FullBudgetEntry,
  LimitedBudgetEntry,
  SharedFullBudgetEntry,
  Account,
  Category,
  WishlistItem,
} from '../store/api'
import {
  categoryOptionLabel,
  entryCalendarDate,
  formatEntryDate,
  toWireWallTime,
  entryCreditWarning,
  isLimited,
  groupByKind,
  KIND_LABELS,
  KIND_ORDER,
  DEFAULT_RECURRING_VIEW,
  RECURRING_PAGE_SIZE,
  clampRecurringPage,
  dueIndicator,
  hasRecurringFilter,
  recurringAccountOptions,
  recurringPageSlice,
  viewRecurringEntries,
  splitArchived,
  isArchivedEntry,
  canArchive,
  canUnarchive,
  isOwnerFull,
  isSharedFull,
  RECURRING_ACTION_LABELS,
  fieldErrorProps,
  recurringActionsFor,
  settlementLabel,
  hasCreditLimit,
  withoutError,
} from '@tally-trace/shared'
import type { CardCredit, FieldErrors, KindGroup, KindGroupKey, RecurringAction, RecurringSectionView, RecurringSortKey, RecurringStatusFilter } from '@tally-trace/shared'
import { accountPickerGroups, manilaToday, matchesRecurringSearch, parseAllocationsTab } from '@tally-trace/shared'
import type { AllocationsTab, PickerGroup } from '@tally-trace/shared'
import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { useAuth } from '../contexts/AuthContext'
import { useCurrency } from '../hooks/useCurrency'
import { useConfirm } from '../hooks/useConfirm'
import { CategoryPicker } from '../components/GroupedPicker'
import { AccountMultiSelect } from '../components/AccountMultiSelect'
import { AccountSelect } from '../components/AccountSelect'
import { OverlayHostContext, useOverlayHostSurface } from '../components/OverlayHost'
import { useRecentPicks } from '../hooks/useRecentPicks'
import { useDeleteRecurringEntry } from '../hooks/useDeleteRecurringEntry'
import { useManilaDay } from '../hooks/useManilaDay'
import { PageReads } from '../hooks/useFirstRead'
import { useLatestRef, useRequestGeneration } from '../hooks/useRequestGeneration'
import { BudgetFigures } from '../components/BudgetFigures'
import { budgetLimit } from '../utils/budgetFigures'
import { BudgetEnvelopeDetail } from '../components/BudgetEnvelopeDetail'
import { amountClass, formatAmount, formatSigned } from '../utils/amount'
import { withSelection } from '../utils/selection'
import { CURRENCY_CONFIGS, getCurrencySymbol } from '../utils/currency'
import type { CurrencyCode } from '../utils/currency'
import type { AmountKind } from '../utils/amount'
import { formatCadenceLabel, formatScheduleLabel } from '../utils/recurringEntry'
import { createdByLabel, foldFacts, isSharedAccount, viewerDisplayName } from '../utils/createdBy'
import { WishlistPanel } from '../components/WishlistPanel'
import { RecurringEntryFormModal } from '../components/RecurringEntryFormModal'
import { EntryCreditWarningRow, KindCreditLines } from '../components/AllocationsCredit'
import type { KindCreditState } from '../components/AllocationsCredit'
import { ListSheet } from '../components/ListSheet'
import { PageHeader } from '../components/PageHeader'
import { SectionIntro } from '../components/SectionIntro'
import { EmptyState } from '../components/EmptyState'
import { Row } from '../components/Row'
import { TagFilter } from '../components/TagFilter'
import { Outline, RefreshNotice } from '../components/Kept'
import { useKept } from '../hooks/useKept'
import { currentSessionGeneration } from '../store/baseQuery'
import { recall, refuse, remember, viewKey } from '../store/visitCache'
import { MarkPaidDialog } from '../components/MarkPaidDialog'
import { InstallmentReviewDialog } from '../components/InstallmentReviewDialog'
import { useToast } from '../hooks/useToast'
import { RankedGoals } from '../components/RankedGoals'
import { apiErrorMessage, apiErrorStatus } from '../utils/apiError'
import { SkeletonRows } from '../components/Loading'
import { Segment, SegmentedControl } from '../components/SegmentedControl'
import { Pager } from '../components/Pager'
import { Button } from '../components/Button'
import { Icon } from '../components/Icon'
import { StatusText } from '../components/StatusText'
import type { StatusTone } from '../components/StatusText'

const DAY_IN_MS = 24 * 60 * 60 * 1000

type AutoPostState = 'on' | 'off' | 'unreviewed'
const AUTO_POST_STATE_LABELS: Record<AutoPostState, string> = {
  on: 'Auto-post on',
  off: 'Auto-post off',
  unreviewed: 'Not reviewed',
}
/** On is the healthy state, off a settled choice, and not reviewed waits on the owner. */
const AUTO_POST_STATE_TONES: Record<AutoPostState, StatusTone> = {
  on: 'ok',
  off: 'muted',
  unreviewed: 'warn',
}

const ENTRY_ACTION_TEST_IDS: Record<RecurringAction, string> = {
  mark_paid: 'entry-mark-paid-button',
  mark_received: 'entry-mark-received-button',
  charged: 'entry-charged-button',
  posted: 'entry-posted-button',
}

const startOfDay = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate())

const differenceInDays = (future: Date, from: Date) =>
  Math.round((startOfDay(future).getTime() - startOfDay(from).getTime()) / DAY_IN_MS)

// A budget entry's dates are wall time stored as UTC components, so they are read
// from those components, not converted to the browser's zone.
const formatFullDate = (isoString: string) => formatEntryDate(isoString)

const formatRelativeDate = (isoString: string) => {
  const target = entryCalendarDate(isoString)
  const today = new Date()
  const days = differenceInDays(target, today)
  if (days === 0) return 'Today'
  if (days === 1) return 'Tomorrow'
  if (days === -1) return 'Yesterday'
  if (days > 0) return `In ${days} day${days === 1 ? '' : 's'}`
  return `${Math.abs(days)} day${days === -1 ? '' : 's'} ago`
}

// The allocation form's inline field errors (STU-410): one message under the field in place
// of a browser popup. A key is a control's `data-field`.
type AllocationFieldKey =
  | 'account_id'
  | 'name'
  | 'category_ids'
  | 'savings_account_ids'
  | 'period_frequency'
  | 'period_start'
  | 'period_end'
  | 'budget_account_ids'
  | 'target_amount'
  | 'monthly_target'
  | 'target_date'
  | 'currency'
const isAllocationFieldKey = (key: string | undefined): key is AllocationFieldKey =>
  key !== undefined &&
  [
    'account_id', 'name', 'category_ids', 'savings_account_ids', 'period_frequency', 'period_start',
    'period_end', 'budget_account_ids', 'target_amount', 'monthly_target', 'target_date', 'currency',
  ].includes(key)

/** The app's own wording for a required field left empty; a bound such as `min` uses the browser's text. */
const ALLOCATION_REQUIRED_COPY: Partial<Record<AllocationFieldKey, string>> = {
  name: 'Please enter a name for this allocation.',
  account_id: 'Please choose a primary account.',
  period_start: 'Provide a start date for this budget period.',
}

type AllocationGoalMode = 'target_balance' | 'multi_account' | 'transaction_total'
type BudgetCadence = 'daily' | 'weekly' | 'monthly' | 'quarterly'
const budgetCadenceOptions: BudgetCadence[] = ['daily', 'weekly', 'monthly', 'quarterly']

const formatBudgetCadenceLabel = (value?: string) => {
  switch (value) {
    case 'daily':
      return 'Daily'
    case 'weekly':
      return 'Weekly'
    case 'monthly':
      return 'Monthly'
    case 'quarterly':
      return 'Quarterly'
    default:
      return undefined
  }
}

const toDateInputValue = (date: Date) => {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

const addDays = (date: Date, days: number) => {
  const copy = new Date(date)
  copy.setDate(copy.getDate() + days)
  return copy
}

const getDefaultBudgetPeriod = (cadence: BudgetCadence): { start: string; end: string } => {
  const today = startOfDay(new Date())
  let start = today
  let end = today

  switch (cadence) {
    case 'daily': {
      start = today
      end = addDays(today, 1)
      break
    }
    case 'weekly': {
      const dayOfWeek = today.getDay()
      const weekStart = addDays(today, -dayOfWeek)
      start = weekStart
      end = addDays(weekStart, 7)
      break
    }
    case 'monthly': {
      start = new Date(today.getFullYear(), today.getMonth(), 1)
      end = new Date(today.getFullYear(), today.getMonth() + 1, 1)
      break
    }
    case 'quarterly': {
      const currentQuarter = Math.floor(today.getMonth() / 3)
      start = new Date(today.getFullYear(), currentQuarter * 3, 1)
      end = new Date(today.getFullYear(), currentQuarter * 3 + 3, 1)
      break
    }
    default:
      break
  }

  return {
    start: toDateInputValue(start),
    end: toDateInputValue(end),
  }
}

const computeBudgetPeriodEnd = (startValue: string, cadence: BudgetCadence): string | undefined => {
  if (!startValue) {
    return undefined
  }
  const base = startOfDay(new Date(startValue))
  if (Number.isNaN(base.getTime())) {
    return undefined
  }

  switch (cadence) {
    case 'daily':
      return toDateInputValue(addDays(base, 1))
    case 'weekly':
      return toDateInputValue(addDays(base, 7))
    case 'monthly':
      return toDateInputValue(new Date(base.getFullYear(), base.getMonth() + 1, base.getDate()))
    case 'quarterly':
      return toDateInputValue(new Date(base.getFullYear(), base.getMonth() + 3, base.getDate()))
    default:
      return undefined
  }
}

const formatDateLabel = (value?: string) => {
  if (!value) {
    return undefined
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return value
  }
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

const formatBudgetPeriodEndLabel = (value?: string) => {
  if (!value) {
    return undefined
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return value
  }
  date.setDate(date.getDate() - 1)
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

/**
 * A date input's calendar day as the wire value: that day at UTC midnight. The
 * allocation date columns are naive and hold the UTC components as sent, so
 * local midnight through toISOString() would store the previous day east of UTC.
 */
const dateInputToWire = (day: string) => toWireWallTime(`${day}T00:00`)

const isoToDateInput = (value?: string) => {
  if (!value) {
    return undefined
  }
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) {
    return value.split('T')[0] ?? undefined
  }
  return toDateInputValue(parsed)
}

/** Which currencies a savings figure leaves out, e.g. "Excludes USD: no exchange rate yet"; null when complete. */
function excludedCurrenciesNote(allocation: Allocation): string | null {
  if (allocation.allocation_type !== 'savings' || allocation.current_amount_complete !== false) return null
  const missing = allocation.current_amount_missing ?? []
  return missing.length > 0 ? `Excludes ${missing.join(', ')}: no exchange rate yet` : null
}

type AllocationFormState = {
  account_id: number
  name: string
  allocation_type: Allocation['allocation_type']
  description: string
  target_amount?: number
  monthly_target?: number
  target_date?: string
  is_active: boolean
  goal_mode: AllocationGoalMode
  period_frequency?: 'daily' | 'weekly' | 'monthly' | 'quarterly'
  period_start?: string
  period_end?: string
  /** Budgets only: the "Carry over to next period" switch. It counts only while a limit is set. */
  carry_over: boolean
  /** A savings currency the user picked (or the stored one when editing); unset follows the mode's default. */
  currency?: CurrencyCode
}

const CURRENCY_OPTIONS = Object.keys(CURRENCY_CONFIGS) as CurrencyCode[]

/** Each tab's create button, shown in the page header. */
/** The most entries one `GET budget-entries/` returns: the API's own cap, so the fewest requests load the tab. */
const RECURRING_FETCH_LIMIT = 200

/** A Recurring section's sort and filter, and the page it is on. */
interface SectionState extends RecurringSectionView {
  page: number
  /** Whether the section's Archived list is expanded, and the page it is on. */
  archivedOpen: boolean
  archivedPage: number
}
const DEFAULT_SECTION_STATE: SectionState = { ...DEFAULT_RECURRING_VIEW, page: 1, archivedOpen: false, archivedPage: 1 }

const SORT_OPTIONS: ReadonlyArray<{ value: RecurringSortKey; label: string }> = [
  { value: 'due', label: 'Next due' },
  { value: 'amount', label: 'Amount' },
  { value: 'name', label: 'Name' },
]
const STATUS_OPTIONS = [
  { value: 'all' as const, label: 'All' },
  { value: 'active' as const, label: 'Active' },
  { value: 'paused' as const, label: 'Paused' },
]
const DIRECTION_OPTIONS = [
  { value: 'asc' as const, label: 'Ascending' },
  { value: 'desc' as const, label: 'Descending' },
]

const ADD_LABEL: Record<AllocationsTab, string> = {
  subscriptions: 'Add recurring entry',
  budgets: 'Add budget',
  savings: 'Add savings goal',
  wishlist: 'Add wishlist item',
}

/** What each tab's `SectionIntro` says under its heading (Wishlist's lives in `WishlistPanel`). */
const INTRO = {
  subscriptions: 'Regular income, bills and subscriptions.',
  budgets: 'Monthly spending limits by category.',
  savings: 'Long-term goals and rainy-day funds.',
}

/** The choices the Allocations address carries (STU-971). Each section's filters are keyed by its kind. */
interface AllocationsSearch {
  tab?: AllocationsTab | 'recurring'
  q?: string
  tag?: number
  status?: Partial<Record<KindGroupKey, Exclude<RecurringStatusFilter, 'all'>>>
  account?: Partial<Record<KindGroupKey, number>>
  purchased?: true
}

/** The per-section values `read` accepts, or undefined for none. */
function bySection<T>(value: unknown, read: (item: unknown) => T | undefined): Partial<Record<KindGroupKey, T>> | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const raw = value as Record<string, unknown>
  const found: Partial<Record<KindGroupKey, T>> = {}
  for (const key of KIND_ORDER) {
    const item = read(raw[key])
    if (item !== undefined) found[key] = item
  }
  return Object.keys(found).length > 0 ? found : undefined
}

const readAllocations = (raw: Record<string, unknown>): AllocationsSearch => ({
  // `recurring` stays as written in the URL; the page maps it to the internal `subscriptions` tab.
  tab: raw.tab === 'recurring' ? 'recurring' : parseAllocationsTab(raw.tab),
  q: textParam(raw.q),
  tag: positiveId(raw.tag),
  status: bySection(raw.status, (item) => oneOf(item, ['active', 'paused'] as const)),
  account: bySection(raw.account, positiveId),
  purchased: raw.purchased === true ? true : undefined,
})

export const Route = createFileRoute('/allocations')({
  validateSearch: readAllocations,
  component: AllocationsPage,
})

/** The first page of the envelope list, as it was answered. */
interface AllocationPage {
  items: Allocation[]
  total: number
  hasMore: boolean
}
const ALLOCATIONS_KEY = viewKey('allocations/page')
const recurringViewKey = (tag: number | undefined, day: string): string => viewKey('allocations/recurring', { tag: tag ?? null, day })
const isRefusal = (error: unknown): boolean => [403, 404].includes(apiErrorStatus(error) ?? 0)

export function AllocationsPage() {
  const { isAuthenticated, isLoading: authLoading, user } = useAuth()
  const recentAccounts = useRecentPicks('account')
  const recentCategories = useRecentPicks('category')
  const navigate = useNavigate()
  const { currencyCode: userCurrency } = useCurrency()

  useEffect(() => {
    if (!authLoading && !isAuthenticated) {
      navigate({ to: '/login', search: { message: undefined } })
    }
  }, [isAuthenticated, authLoading, navigate])

  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false)
  const [editingAllocation, setEditingAllocation] = useState<Allocation | null>(null)
  // The date inputs as the edit form first showed them, to tell a cleared or changed date from an untouched one.
  const editDateBaseline = useRef<{ target_date?: string; period_start?: string; period_end?: string }>({})
  // The recurring entry form: null when closed, else the entry it edits (null to add one).
  // An entry the caller can edit is one they see in full or shared-full, never Limited.
  const [recurringModal, setRecurringModal] = useState<{ entry: FullBudgetEntry | SharedFullBudgetEntry | null } | null>(
    null
  )
  const [reviewFor, setReviewFor] = useState<{ entryId: number; name: string } | null>(null)
  const [turningOffId, setTurningOffId] = useState<number | null>(null)
  // The entries whose Archive or Unarchive is in flight; each finishes on its own.
  const [archivingIds, setArchivingIds] = useState<ReadonlySet<number>>(() => new Set())
  const [markPaidFor, setMarkPaidFor] = useState<{ entry: FullBudgetEntry | SharedFullBudgetEntry; action: RecurringAction } | null>(null)
  const [isActionModalOpen, setIsActionModalOpen] = useState(false)
  const [actionAllocation, setActionAllocation] = useState<Allocation | null>(null)
  // `?tab=recurring` (or the older `subscriptions`) opens the recurring tab; its internal id stays `subscriptions`.
  const [choices, choose] = useAddress('/allocations', readAllocations)
  const activeTab: AllocationsTab = parseAllocationsTab(choices.tab) ?? 'subscriptions'
  const setActiveTab = useCallback((tab: AllocationsTab) => choose({ tab: tab === 'subscriptions' ? undefined : tab }), [choose])
  const recurringSearch = choices.q ?? ''
  // The Wishlist create form: the page owns it so the header button and the panel's empty state open the same form.
  const [wishlistCreateOpen, setWishlistCreateOpen] = useState(false)
  // The panel unmounts off the Wishlist tab and its draft goes with it, so the flag must not outlive the tab.
  useEffect(() => {
    if (activeTab !== 'wishlist') setWishlistCreateOpen(false)
  }, [activeTab])

  const createAllocationDefaults = useCallback(
    (type: 'budget' | 'savings'): AllocationFormState => {
      const defaultPeriod = getDefaultBudgetPeriod('monthly')
      const base: AllocationFormState = {
    account_id: 0,
    name: '',
        allocation_type: type === 'budget' ? 'budget' : 'savings',
    description: '',
        target_amount: undefined,
        monthly_target: undefined,
        target_date: undefined,
        is_active: true,
        goal_mode: 'target_balance',
        period_frequency: 'monthly',
        period_start: defaultPeriod.start,
        period_end: defaultPeriod.end,
        carry_over: false,
      }

      if (type === 'budget') {
        const { start, end } = getDefaultBudgetPeriod('monthly')
        return {
          ...base,
          allocation_type: 'budget',
          period_frequency: 'monthly',
          period_start: start,
          period_end: end,
        }
      }

      return {
        ...base,
        allocation_type: 'savings',
      }
    },
    []
  )

  const [allocationForm, setAllocationForm] = useState<AllocationFormState>(() =>
    createAllocationDefaults('savings')
  )

  const [selectedBudgetCategoryIds, setSelectedBudgetCategoryIds] = useState<number[]>([])
  // Budgets: the accounts an envelope counts; none means every account.
  const [selectedBudgetAccountIds, setSelectedBudgetAccountIds] = useState<number[]>([])
  const [selectedSavingsAccountIds, setSelectedSavingsAccountIds] = useState<number[]>([])
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<AllocationFieldKey>>({})
  // A refusal with no single field to fix, or a control the form does not wire.
  const [formError, setFormError] = useState('')
  const fieldRefs = useRef<Partial<Record<AllocationFieldKey, HTMLElement | null>>>({})
  const formOverlayHost = useOverlayHostSurface()
  // The controls the browser flagged invalid in one submit attempt, in tree order.
  const invalidTargets = useRef<HTMLElement[]>([])

  // Which reads this visit to the page has made, across its tabs.
  const [pageReads] = useState(() => new Set<string>())
  const [triggerAllocations] = useLazyGetAllocationsQuery()
  const [triggerBudgetEntries] = useLazyGetBudgetEntriesQuery()
  const [setAutoPost] = useSetInstallmentAutoPostMutation()
  const [archiveEntry] = useArchiveBudgetEntryMutation()
  const [unarchiveEntry] = useUnarchiveBudgetEntryMutation()
  const showToast = useToast()
  const beginBudgetEntriesRequest = useRequestGeneration()
  const beginAllocationsRequest = useRequestGeneration()
  // The page's reads refresh on every return, with this visit's last figures on screen meanwhile (STU-970).
  const accountsArgs = { is_active: true, limit: 100 }
  const accountsView = useKept(
    viewKey('accounts', accountsArgs),
    useGetAccountsQuery(accountsArgs, { skip: !isAuthenticated, refetchOnMountOrArgChange: true }),
  )
  const accountsData = accountsView.data
  const accountsLoaded = accountsData !== undefined
  const accountsFailed = accountsView.phase === 'error' || accountsView.refused
  // The checks' window starts at Manila midnight, so a new day is a new credit read and view.
  const today = useManilaDay(() => {
    // The recurring list is held in state, and its tags are archived by the day, so it reloads itself.
    void loadBudgetEntriesRef.current(true)
  })
  // Every mount fetches: Accounts holds this cache entry too.
  const creditsQuery = useGetCardCreditsQuery({ manilaDay: today }, { skip: !isAuthenticated, refetchOnMountOrArgChange: true })
  const { error: creditError, refetch: refetchCredit } = creditsQuery
  const creditsView = useKept(viewKey('cards/credit', today), creditsQuery)
  const creditData = creditsView.data
  const categoriesArgs = { is_active: true }
  const categoriesView = useKept(
    viewKey('categories', categoriesArgs),
    useGetCategoriesQuery(categoriesArgs, { skip: !isAuthenticated, refetchOnMountOrArgChange: true }),
  )
  const categoriesData = categoriesView.data
  
  // The ranked section reads the same list; here it only decides what the lower Savings list says when it is empty.
  const { data: rankedData } = useKept(
    viewKey('allocations/ranked'),
    useGetRankedAllocationsQuery(undefined, { skip: !isAuthenticated || activeTab !== 'savings' }),
  )
  const hasRankedGoals = (rankedData?.items.length ?? 0) > 0
  const [createAllocation] = useCreateAllocationMutation()
  const [updateAllocation] = useUpdateAllocationMutation()
  const [deleteAllocation] = useDeleteAllocationMutation()
  const deleteRecurringEntry = useDeleteRecurringEntry()
  const askConfirm = useConfirm()
  const accounts = useMemo(() => accountsData?.items ?? [], [accountsData])
  // Allocations are private to their owner, so only the caller's own accounts can back one.
  const ownAccounts = useMemo(() => accounts.filter((a) => a.my_role === 'owner'), [accounts])
  const ownAccountGroups = useMemo(() => accountPickerGroups(ownAccounts), [ownAccounts])
  // An empty list offers its create action only to someone who could save one: an allocation needs an account of
  // their own, a recurring entry an account they can add records to (RecurringEntryFormModal's writable accounts).
  // A viewer, whose accounts are all shared with them to read, sees the sentence alone.
  // An empty state waits for the accounts, so its action arrives with its sentence rather than after it, and a
  // viewer never sees an action that then goes.
  const accountsSettled = accountsLoaded || accountsFailed
  const canCreateAllocation = ownAccounts.length > 0
  const canCreateRecurring = useMemo(() => accounts.some((a) => a.permissions.can_add_transactions), [accounts])
  const categories = useMemo(() => categoriesData ?? [], [categoriesData])
  // An expense or income category may share the name, so the transfer "Savings" wins.
  const savingsCategory = useMemo(
    () =>
      categories.find(
        (category) => category.name.toLowerCase() === 'savings' && category.kind === 'transfer'
      ) ?? categories.find((category) => category.name.toLowerCase() === 'savings'),
    [categories]
  )
  const submitButtonLabel = editingAllocation
    ? 'Update allocation'
    : allocationForm.allocation_type === 'budget'
    ? 'Create budget envelope'
    : 'Create savings tracker'
  const accountsById = useMemo(() => {
    const map = new Map<number, Account>()
    accounts.forEach((account) => map.set(account.id, account))
    return map
  }, [accounts])
  // The server fills this only for cards the caller owns or administers that have a limit.
  const creditByCard = useMemo(() => {
    const map = new Map<number, CardCredit>()
    creditData?.items.forEach((credit) => map.set(credit.account_id, credit))
    return map
  }, [creditData])
  const categoriesById = useMemo(() => {
    const map = new Map<number, Category>()
    categories.forEach((category) => map.set(category.id, category))
    return map
  }, [categories])
  // Which accounts a budget counts: its `configuration.account_ids`, or every account when there are none.
  // Saved accounts the picker no longer lists (archived, or not loaded) still filter the envelope: each one shows as a
  // chip that can be removed.
  const inactiveBudgetAccountIds = accountsLoaded
    ? selectedBudgetAccountIds.filter((id) => !ownAccounts.some((a) => a.id === id))
    : []
  const budgetAccountLabel = (allocation: Allocation): string => {
    const raw = (allocation.configuration ?? {})['account_ids']
    const ids = Array.isArray(raw) ? raw.map((id) => Number(id)).filter((id) => Number.isFinite(id)) : []
    if (ids.length === 0) return 'All accounts'
    return ids.map((id) => accountsById.get(id)?.name ?? `Account ${id}`).join(', ')
  }
  const actionAllocationConfig = (actionAllocation?.configuration ?? {}) as Record<string, unknown>
  const actionAllocationIsBudget = actionAllocation?.allocation_type === 'budget'
  const actionBudgetCadenceLabel =
    actionAllocationIsBudget && actionAllocation?.period_frequency
      ? formatBudgetCadenceLabel(actionAllocation.period_frequency)
      : undefined
  const actionBudgetPeriodStartLabel =
    actionAllocationIsBudget && actionAllocation?.period_start
      ? formatDateLabel(actionAllocation.period_start)
      : undefined
  const actionBudgetPeriodEndLabel =
    actionAllocationIsBudget && actionAllocation?.period_end
      ? formatBudgetPeriodEndLabel(actionAllocation.period_end)
      : undefined
  const actionAllocationTypeLabel = actionAllocationIsBudget
    ? 'Budget Envelope'
    : actionAllocation?.allocation_type === 'savings'
    ? 'Savings'
    : actionAllocation?.allocation_type === 'goal'
    ? 'Goal'
    : actionAllocation?.allocation_type ?? ''
  const actionAllocationAccount = actionAllocation?.account_id != null ? accountsById.get(actionAllocation.account_id) ?? null : null
  const actionAllocationCategories = Array.isArray(actionAllocationConfig['category_ids'])
    ? (actionAllocationConfig['category_ids'] as unknown[])
        .map((value) => {
          const id = Number(value)
          if (Number.isNaN(id)) {
            return null
          }
          return categoriesById.get(id) ?? null
        })
        .filter((category): category is Category => Boolean(category))
    : []
  const limit = 10
  // The first page this visit last showed, on screen while the reload below is out.
  const [keptPage] = useState(() => recall<AllocationPage>(ALLOCATIONS_KEY))
  const [allocationItems, setAllocationItems] = useState<Allocation[]>(() => keptPage?.items ?? [])
  const [totalAllocations, setTotalAllocations] = useState(() => keptPage?.total ?? 0)
  const [hasMoreAllocations, setHasMoreAllocations] = useState(() => keptPage?.hasMore ?? true)
  const offsetRef = useRef(0)
  const loadMoreObserver = useRef<IntersectionObserver | null>(null)
  // The first load has settled; later resets keep the rows on screen until they land.
  const [hasLoaded, setHasLoaded] = useState(keptPage !== undefined)
  // A kept page is being reloaded from the start, so no load-more runs off it.
  const [isResetting, setIsResetting] = useState(keptPage !== undefined)
  const [isFetchingMore, setIsFetchingMore] = useState(false)
  // The last reset failed: an alert with Retry shows, above any rows still on screen.
  const [loadError, setLoadError] = useState(false)
  // The last load-more failed: the sentinel stops asking until Retry, or a reset, clears it.
  const [loadMoreError, setLoadMoreError] = useState(false)
  const selectedTag = choices.tag
  // The recurring list is one view per tag and Manila day: the last complete load, under the view it was asked for.
  const recurringKey = recurringViewKey(selectedTag, today)
  const [loadedRecurring, setLoadedRecurring] = useState<{ key: string; entries: BudgetEntry[] } | null>(null)
  // The view whose last load failed; a load that succeeds clears it.
  const [failedRecurring, setFailedRecurring] = useState<string | null>(null)
  const recurringError = failedRecurring === recurringKey
  // Every recurring entry the last complete load returned; a load that fails part way leaves it as it was.
  const shownRecurring = loadedRecurring?.key === recurringKey ? loadedRecurring.entries : recall<BudgetEntry[]>(recurringKey)
  const recurringEntries = useMemo(() => shownRecurring ?? [], [shownRecurring])
  const recurringLoaded = shownRecurring !== undefined || recurringError
  // Each section's sort and page, by kind; a section not here has the defaults. Its filters come from the address.
  const [heldStates, setSectionStates] = useState<Partial<Record<KindGroupKey, SectionState>>>({})
  const sectionStates = useMemo(() => {
    const states: Partial<Record<KindGroupKey, SectionState>> = {}
    for (const key of KIND_ORDER) {
      states[key] = {
        ...(heldStates[key] ?? DEFAULT_SECTION_STATE),
        // Shared entries carry no status, so that section has no status filter.
        status: (key === 'shared' ? undefined : choices.status?.[key]) ?? 'all',
        accountId: choices.account?.[key] ?? null,
      }
    }
    return states
  }, [heldStates, choices.status, choices.account])
  // Sections left standing, with their header, after Clear filters; a search or tag change lets them go.
  const [knownSections, setKnownSections] = useState<ReadonlySet<KindGroupKey>>(
    () => new Set(groupByKind(shownRecurring ?? []).map((group) => group.key)),
  )
  const [heldSections, setHeldSections] = useState<ReadonlySet<KindGroupKey>>(() => new Set())
  const patchSection = useCallback(
    (key: KindGroupKey, patch: Partial<SectionState>) => {
      setSectionStates((prev) => ({ ...prev, [key]: { ...(prev[key] ?? DEFAULT_SECTION_STATE), ...patch } }))
      const filters: Partial<AllocationsSearch> = {}
      if (patch.status !== undefined) {
        filters.status = { ...choices.status, [key]: patch.status === 'all' ? undefined : patch.status }
      }
      if (patch.accountId !== undefined) filters.account = { ...choices.account, [key]: patch.accountId ?? undefined }
      if (Object.keys(filters).length > 0) choose(filters)
    },
    [choose, choices.status, choices.account],
  )
  // A new search or tag is a new list: every section starts again at its first page.
  const resetSectionPages = useCallback(() => {
    setSectionStates((prev) => {
      const next: Partial<Record<KindGroupKey, SectionState>> = {}
      for (const key of KIND_ORDER) {
        const state = prev[key]
        if (state) next[key] = { ...state, page: 1, archivedPage: 1 }
      }
      return next
    })
    setHeldSections(new Set())
  }, [])
  const changeRecurringSearch = useCallback(
    (value: string) => {
      choose({ q: value === '' ? undefined : value })
      resetSectionPages()
    },
    [choose, resetSectionPages]
  )
  const changeSelectedTag = useCallback(
    (tag: number | undefined) => {
      choose({ tag })
      resetSectionPages()
    },
    [choose, resetSectionPages]
  )

  const loadAllocations = useCallback(
    async (reset = false) => {
      if (!isAuthenticated) {
        return
      }

      // A reset starts a new generation; a load-more joins it, and is dropped if a
      // reset begins before it lands.
      const isCurrent = beginAllocationsRequest(reset)
      const nextOffset = reset ? 0 : offsetRef.current
      // The ranked goals have their own section; the paged list holds the rest, so its pages and totals add up.
      const params = {
        ranked: false,
        limit,
        offset: nextOffset,
      }

      const startedIn = currentSessionGeneration()
      try {
        if (reset) {
          offsetRef.current = 0
          setIsResetting(true)
          setIsFetchingMore(false)
        } else {
          setIsFetchingMore(true)
        }
        setLoadMoreError(false)

        const result = await triggerAllocations(params).unwrap()
        if (!isCurrent()) return
        offsetRef.current = nextOffset + result.items.length
        setAllocationItems((prev) => (reset ? result.items : [...prev, ...result.items]))
        setTotalAllocations(result.total)
        setHasMoreAllocations(result.has_more)
        if (reset) {
          remember<AllocationPage>(ALLOCATIONS_KEY, { items: result.items, total: result.total, hasMore: result.has_more }, startedIn)
          setLoadError(false)
        }
      } catch (error) {
        if (!isCurrent()) return
        console.error('Error loading allocations:', error)
        if (reset) {
          // The rows already on screen stay; no load-more runs until a Retry lands.
          setHasMoreAllocations(false)
          setLoadError(true)
          // Refused figures are dropped; any other failure keeps them.
          if (isRefusal(error)) {
            refuse(ALLOCATIONS_KEY)
            setAllocationItems([])
            setTotalAllocations(0)
          }
        } else {
          setLoadMoreError(true)
        }
      } finally {
        if (isCurrent()) {
          if (reset) {
            setIsResetting(false)
            setHasLoaded(true)
          } else {
            setIsFetchingMore(false)
          }
        }
      }
    },
    [triggerAllocations, isAuthenticated, beginAllocationsRequest]
  )

  useEffect(() => {
    if (authLoading || !isAuthenticated) {
      return
    }
    loadAllocations(true)
  }, [authLoading, isAuthenticated, loadAllocations])

  // The loader runs only while Recurring is the open tab; the ref lets a refresh a dialog asks for later see that.
  const recurringOpenRef = useRef(activeTab === 'subscriptions')
  // The lazy query stays subscribed to its last page (and refetches it when an entry changes elsewhere), so the
  // loader keeps that request to end the subscription when Recurring closes.
  const budgetEntriesRequestRef = useRef<{ unsubscribe: () => void } | null>(null)
  const endBudgetEntriesSubscription = useCallback(() => {
    budgetEntriesRequestRef.current?.unsubscribe()
    budgetEntriesRequestRef.current = null
  }, [])
  useEffect(() => {
    recurringOpenRef.current = activeTab === 'subscriptions'
  }, [activeTab])

  // Pages through `GET budget-entries/` by `after_id`, from the first request, so an entry that is deleted or moves
  // between two requests cannot make the next one skip another. The list is replaced only once every page has come.
  // `dayChanged`: the reload after Manila midnight, asked under its own cache key so it cannot join an earlier request.
  const loadBudgetEntries = useCallback(async (dayChanged = false) => {
    if (!isAuthenticated || !recurringOpenRef.current) {
      return
    }
    const isCurrent = beginBudgetEntriesRequest(true)
    const key = recurringViewKey(selectedTag, manilaToday())
    const startedIn = currentSessionGeneration()
    try {
      const tagParam = selectedTag !== undefined ? { tag: selectedTag } : {}
      const loaded: BudgetEntry[] = []
      let afterId = 0
      for (;;) {
        const request = triggerBudgetEntries({ limit: RECURRING_FETCH_LIMIT, after_id: afterId, ...(dayChanged ? { manilaDay: manilaToday() } : {}), ...tagParam })
        budgetEntriesRequestRef.current = request
        const page = await request.unwrap()
        if (!isCurrent()) return
        // An API that ignores the cursor would send the same page again for ever: ids must rise past it.
        const rising = page.items.every((item, i) => item.id > (i === 0 ? afterId : page.items[i - 1].id))
        if (!rising) throw new Error('budget-entries page did not advance past its cursor')
        loaded.push(...page.items)
        const last = page.items[page.items.length - 1]
        if (!page.has_more || !last) break
        afterId = last.id
      }
      remember(key, loaded, startedIn)
      setLoadedRecurring({ key, entries: loaded })
      // A tag narrows the list, so the sections seen before it stay known (their filters and Clear filters stay).
      const keys = groupByKind(loaded).map((group) => group.key)
      setKnownSections((prev) => (selectedTag === undefined ? new Set(keys) : new Set([...prev, ...keys])))
      setFailedRecurring(null)
    } catch (error) {
      if (!isCurrent()) return
      console.error('Error loading budget entries:', error)
      if (isRefusal(error)) {
        refuse(key)
        setLoadedRecurring(null)
      }
      setFailedRecurring(key)
    }
  }, [isAuthenticated, triggerBudgetEntries, beginBudgetEntriesRequest, selectedTag])
  const loadBudgetEntriesRef = useLatestRef(loadBudgetEntries)

  useEffect(() => {
    if (authLoading || !isAuthenticated) {
      return
    }
    if (activeTab !== 'subscriptions') {
      // Leaving Recurring ends a load in flight: it asks for no further page and sets nothing.
      beginBudgetEntriesRequest(true)
      endBudgetEntriesSubscription()
      return
    }
    recurringOpenRef.current = true
    loadBudgetEntries()
  }, [authLoading, isAuthenticated, loadBudgetEntries, activeTab, beginBudgetEntriesRequest, endBudgetEntriesSubscription])

  // Leaving the Allocations route ends the load too, and the subscription with it.
  useEffect(
    () => () => {
      beginBudgetEntriesRequest(true)
      endBudgetEntriesSubscription()
    },
    [beginBudgetEntriesRequest, endBudgetEntriesSubscription]
  )

  useEffect(() => {
    return () => {
      loadMoreObserver.current?.disconnect()
    }
  }, [])

  const sentinelRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (loadMoreObserver.current) {
        loadMoreObserver.current.disconnect()
      }
      if (!node) {
        return
      }

      loadMoreObserver.current = new IntersectionObserver((entries) => {
        if (entries[0]?.isIntersecting && !isResetting && !isFetchingMore && hasLoaded && hasMoreAllocations && !loadMoreError) {
          loadAllocations(false)
        }
      })

      loadMoreObserver.current.observe(node)
    },
    [hasMoreAllocations, isFetchingMore, isResetting, hasLoaded, loadMoreError, loadAllocations]
  )

  const orderedAllocations = useMemo(() => {
    return [...allocationItems].sort((a, b) => {
      if (a.is_active === b.is_active) {
        return a.name.localeCompare(b.name)
      }
      return Number(b.is_active) - Number(a.is_active)
    })
  }, [allocationItems])
  const savingsAndGoals = useMemo(
    () => orderedAllocations.filter((allocation) => allocation.allocation_type !== 'budget'),
    [orderedAllocations]
  )
  const budgetEnvelopes = useMemo(
    () => orderedAllocations.filter((allocation) => allocation.allocation_type === 'budget'),
    [orderedAllocations]
  )
  const allocationsById = useMemo(() => {
    const map = new Map<number, Allocation>()
    orderedAllocations.forEach((allocation) => {
      map.set(allocation.id, allocation)
    })
    return map
  }, [orderedAllocations])

  const openCreateModal = useCallback(() => {
    if (activeTab === 'subscriptions') {
      setEditingAllocation(null)
      setRecurringModal({ entry: null })
      return
    }
    const presetType = activeTab === 'budgets' ? 'budget' : 'savings'
    setAllocationForm(createAllocationDefaults(presetType))
    setSelectedBudgetCategoryIds([])
    setSelectedBudgetAccountIds([])
    setSelectedSavingsAccountIds([])
    setEditingAllocation(null)
    setIsCreateModalOpen(true)
  }, [activeTab, createAllocationDefaults])

  const openAllocationFromWishlist = useCallback(
    (item: WishlistItem, kind: 'budget' | 'savings') => {
      setEditingAllocation(null)
      setSelectedBudgetCategoryIds([])
      setSelectedBudgetAccountIds([])
      setSelectedSavingsAccountIds([])
      setAllocationForm({
        ...createAllocationDefaults(kind),
        name: item.name,
        description: `From wishlist: ${item.name}`,
        target_amount: item.estimated_cost || undefined,
        // A savings target keeps the item's currency as an explicit pick, so an account or user default cannot swap it.
        currency: kind === 'savings' && CURRENCY_OPTIONS.includes(item.currency) ? item.currency : undefined,
        // A savings target keeps the item's target date; a budget envelope resets monthly.
        target_date: kind === 'savings' && item.target_date ? item.target_date.slice(0, 10) : undefined,
      })
      setIsCreateModalOpen(true)
    },
    [createAllocationDefaults]
  )

  const openRecurringModal = useCallback((entry?: BudgetEntry) => {
    // A Limited entry has no fields to edit.
    if (entry && isLimited(entry)) {
      return
    }
    setActiveTab('subscriptions')
    setEditingAllocation(null)
    setRecurringModal({ entry: entry ?? null })
  }, [setActiveTab])

  const closeModal = useCallback(() => {
    setFieldErrors({})
    setFormError('')
    setIsCreateModalOpen(false)
    setEditingAllocation(null)
    const type = activeTab === 'budgets' ? 'budget' : 'savings'
    setAllocationForm(createAllocationDefaults(type))
    setSelectedBudgetCategoryIds([])
    setSelectedBudgetAccountIds([])
    setSelectedSavingsAccountIds([])
  }, [activeTab, createAllocationDefaults])

  const bindField = (key: AllocationFieldKey) => (el: HTMLElement | null) => {
    fieldRefs.current[key] = el
  }
  const fieldErrorId = (key: AllocationFieldKey) => `allocation-${key}-error`
  const fieldProps = (key: AllocationFieldKey) => fieldErrorProps(fieldErrors, key, fieldErrorId(key))
  // A picker group (chips) takes the description only: aria-invalid is not valid on a group.
  const groupProps = (key: AllocationFieldKey) => ({
    role: 'group' as const,
    'aria-describedby': fieldProps(key)['aria-describedby'],
    'data-field': key,
    ref: bindField(key),
  })
  const focusField = (key: AllocationFieldKey) => {
    const el = fieldRefs.current[key]
    if (!el) return
    // An account dropdown or filter (STU-820) focuses its trigger.
    const trigger = el.querySelector<HTMLElement>('[data-account-select-trigger]')
    if (trigger) {
      trigger.focus()
      return
    }
    // A chip group focuses its selected chip, else its first chip. A picker's toggle comes
    // before its chips in the DOM, so it is passed over while there is a chip.
    const group = el.getAttribute('role') === 'group' ? el : el.querySelector<HTMLElement>('[role="group"][data-field]')
    const target = group
      ? group.querySelector<HTMLElement>('button[data-selected="true"]') ??
        group.querySelector<HTMLElement>('button:not([data-picker-toggle])') ??
        group.querySelector<HTMLElement>('button')
      : el
    target?.focus()
  }
  const fail = (key: AllocationFieldKey, message: string) => {
    setFormError('')
    setFieldErrors({ [key]: message })
    focusField(key)
  }
  const clearFieldErrors = (...keys: AllocationFieldKey[]) =>
    setFieldErrors((prev) => keys.reduce<FieldErrors<AllocationFieldKey>>(withoutError, prev))
  const renderFieldError = (key: AllocationFieldKey) =>
    fieldErrors[key] ? (
      <p
        id={fieldErrorId(key)}
        className="mt-1 text-xs text-danger"
        role="alert"
        data-testid={`field-error-${key}`}
      >
        {fieldErrors[key]}
      </p>
    ) : null
  // Editing a field clears its message (a changed start date also clears the end's).
  const handleFormChange = (e: React.ChangeEvent<HTMLFormElement>) => {
    setFormError('')
    const key = (e.target as HTMLElement).dataset.field
    if (!isAllocationFieldKey(key)) return
    clearFieldErrors(key, ...(key === 'period_start' ? (['period_end'] as const) : []))
  }
  // The browser keeps owning every required/min/step; only its popup is replaced. The
  // `invalid` events fire in tree order during the submit's validity check, so the first one
  // collected is the first invalid field. A timer, not a microtask: on a real click the
  // microtask queue drains between two events, so a microtask would see one field per attempt.
  const handleInvalid = (e: React.FormEvent<HTMLFormElement>) => {
    const target = e.target as HTMLInputElement | HTMLSelectElement
    // Every invalid control loses its popup, wired or not: an unwired one (no data-field) is
    // reported in the form-level message above Save, so it fails visibly, never in a bubble.
    e.preventDefault()
    const targets = invalidTargets.current
    targets.push(target)
    if (targets.length > 1) return
    window.setTimeout(() => {
      const first = invalidTargets.current[0] as HTMLInputElement | undefined
      invalidTargets.current = []
      if (!first) return
      const key = first.dataset.field
      if (!isAllocationFieldKey(key)) {
        setFieldErrors({})
        setFormError(first.validationMessage || 'Please check this field.')
        first.focus()
        return
      }
      fail(key, (first.validity.valueMissing && ALLOCATION_REQUIRED_COPY[key]) || first.validationMessage)
    }, 0)
  }

  const handleBudgetCadenceSelect = useCallback(
    (cadence: BudgetCadence) => {
      setFieldErrors((prev) =>
        (['period_frequency', 'period_start', 'period_end'] as const).reduce<FieldErrors<AllocationFieldKey>>(withoutError, prev))
      setAllocationForm((prev) => {
        const defaults = getDefaultBudgetPeriod(cadence)
        const baselineStart = prev.period_start ?? defaults.start
        return {
          ...prev,
          period_frequency: cadence,
          period_start: baselineStart,
          period_end: computeBudgetPeriodEnd(baselineStart, cadence) ?? defaults.end,
        }
      })
    },
    []
  )

  const handleBudgetPeriodStartChange = useCallback(
    (value: string) => {
      setAllocationForm((prev) => {
        // A cleared start stays cleared, so Save names it instead of the field silently refilling.
        if (!value) return { ...prev, period_start: '' }
        const cadence = prev.period_frequency ?? 'monthly'
        const defaults = getDefaultBudgetPeriod(cadence)
        const sanitizedStart = value
        const next: AllocationFormState = {
          ...prev,
          period_start: sanitizedStart,
        }
        if (sanitizedStart && cadence) {
          next.period_end =
            computeBudgetPeriodEnd(sanitizedStart, cadence) ?? prev.period_end ?? defaults.end
        }
        return next
      })
    },
    []
  )

  // After a recurring entry is deleted, from its card or its form: close the form and
  // reload the list, so the card goes at once.
  const handleBudgetEntryDeleted = useCallback(async () => {
    setRecurringModal(null)
    await loadBudgetEntriesRef.current()
  }, [loadBudgetEntriesRef])

  const handleDeleteBudgetEntry = useCallback(
    async (entry: BudgetEntry) => {
      if (await deleteRecurringEntry(entry)) {
        await handleBudgetEntryDeleted()
      }
    },
    [deleteRecurringEntry, handleBudgetEntryDeleted]
  )

  // Turn a reviewed installment's auto-post off (it stays reviewed); a failure has no dialog, so it is toasted.
  const handleTurnOffAutoPost = useCallback(
    async (entry: BudgetEntry) => {
      setTurningOffId(entry.id)
      try {
        await setAutoPost({ id: entry.id, data: { enabled: false } }).unwrap()
        await loadBudgetEntriesRef.current()
      } catch (error) {
        showToast(apiErrorMessage(error))
      } finally {
        setTurningOffId(null)
      }
    },
    [setAutoPost, loadBudgetEntriesRef, showToast]
  )

  // Archive or unarchive a finished installment; on a failure the row stays where it was and the error is toasted.
  const handleArchive = useCallback(
    async (entry: BudgetEntry, archive: boolean) => {
      setArchivingIds((prev) => new Set(prev).add(entry.id))
      try {
        await (archive ? archiveEntry(entry.id) : unarchiveEntry(entry.id)).unwrap()
        await loadBudgetEntriesRef.current()
      } catch (error) {
        showToast(apiErrorMessage(error) || (archive ? 'Could not archive this entry.' : 'Could not unarchive this entry.'))
      } finally {
        setArchivingIds((prev) => {
          const next = new Set(prev)
          next.delete(entry.id)
          return next
        })
      }
    },
    [archiveEntry, unarchiveEntry, loadBudgetEntriesRef, showToast]
  )

  const handleBudgetEntrySaved = useCallback(async () => {
    setRecurringModal(null)
    await loadBudgetEntriesRef.current()
  }, [loadBudgetEntriesRef])

  // Target-balance savings pick one account; the other savings modes and budgets do not (a budget counts the
  // accounts picked in its own multi-picker, or every account).
  const needsSingleAccount =
    allocationForm.allocation_type !== 'budget' && allocationForm.goal_mode === 'target_balance'

  // A savings tracker's currency: the user's pick, else the chosen account's (target balance), the first
  // aggregated account's (combined total), else the signed-in user's default currency (which useCurrency
  // itself falls back to PHP for). Allocations are private to their owner, so the signed-in user is the owner.
  const defaultSavingsCurrency: CurrencyCode = useMemo(() => {
    const accountId =
      allocationForm.goal_mode === 'target_balance'
        ? allocationForm.account_id
        : allocationForm.goal_mode === 'multi_account'
        ? selectedSavingsAccountIds[0]
        : undefined
    const linked = accountId ? ownAccounts.find((a) => a.id === accountId) : undefined
    return (linked?.currency as CurrencyCode | undefined) ?? userCurrency
  }, [allocationForm.goal_mode, allocationForm.account_id, selectedSavingsAccountIds, ownAccounts, userCurrency])
  const savingsCurrency: CurrencyCode = allocationForm.currency ?? defaultSavingsCurrency
  // The carry switch reads off, and cannot be turned on, while the envelope has no limit.
  const budgetHasLimit = allocationForm.target_amount !== undefined
  const carrySwitchOn = budgetHasLimit && allocationForm.carry_over

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setFieldErrors({})
    setFormError('')
    try {
      if (!allocationForm.name.trim()) {
        fail('name', 'Please enter a name for this allocation.')
        return
      }
      if (needsSingleAccount && !allocationForm.account_id) {
        fail('account_id', 'Please choose a primary account.')
        return
      }
      if (allocationForm.allocation_type === 'budget' && selectedBudgetCategoryIds.length === 0) {
        fail('category_ids', 'Select at least one category for this budget envelope.')
        return
      }
      if (
        allocationForm.allocation_type !== 'budget' &&
        allocationForm.goal_mode === 'multi_account' &&
        selectedSavingsAccountIds.length === 0
      ) {
        fail('savings_account_ids', 'Choose at least one account to aggregate for this savings tracker.')
        return
      }
      if (
        allocationForm.allocation_type !== 'budget' &&
        allocationForm.goal_mode === 'transaction_total' &&
        !savingsCategory
      ) {
        setFormError('Create a "Savings" category first so we can total those transactions.')
        return
      }

      if (allocationForm.allocation_type === 'budget') {
        if (!allocationForm.period_frequency) {
          fail('period_frequency', 'Select how often this budget resets (daily, weekly, monthly, or quarterly).')
          return
        }
        if (!allocationForm.period_start) {
          fail('period_start', 'Provide a start date for this budget period.')
          return
        }
        if (allocationForm.period_start && allocationForm.period_end) {
          const startDate = new Date(allocationForm.period_start)
          const endDate = new Date(allocationForm.period_end)
          if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
            fail('period_start', 'Budget period dates must be valid calendar dates.')
            return
          }
          if (endDate <= startDate) {
            fail('period_end', 'Budget end date must be after the start date.')
            return
          }
        }
      }

      let configuration: Record<string, unknown> | undefined
      if (allocationForm.allocation_type === 'budget') {
        // An empty `account_ids` clears an earlier selection: the envelope counts every account.
        configuration = {
          category_ids: selectedBudgetCategoryIds,
          account_ids: selectedBudgetAccountIds,
        }
      } else {
        configuration = {
          goal_mode: allocationForm.goal_mode,
        }
        if (allocationForm.goal_mode === 'multi_account') {
          configuration.account_ids = selectedSavingsAccountIds
        } else if (allocationForm.goal_mode === 'transaction_total' && savingsCategory) {
          configuration.savings_category_id = savingsCategory.id
        }
      }

      if (configuration && Object.keys(configuration).length === 0) {
        configuration = undefined
      }

      const resolvedAllocationType =
        editingAllocation?.allocation_type ||
        (activeTab === 'budgets' ? 'budget' : 'savings')

      const targetDateIso =
        allocationForm.allocation_type === 'budget' || !allocationForm.target_date
          ? undefined
          : dateInputToWire(allocationForm.target_date)

      // A target-balance tracker uses the chosen account; a combined total stores the first aggregated one; a
      // transactions total has none. A budget sends none: its accounts are `configuration.account_ids`.
      const payloadAccountId: number | null | undefined =
        allocationForm.allocation_type === 'budget'
          ? undefined
          : allocationForm.goal_mode === 'target_balance'
          ? allocationForm.account_id
          : allocationForm.goal_mode === 'multi_account'
          ? selectedSavingsAccountIds[0] ?? null
          : null

      // Carry-over needs a limit: with none the switch counts as off. Only `carry_over` is sent; the server owns
      // `carry_over_from`: a carry left on keeps its saved start, even if a new period has begun, and a new carry
      // starts this period.
      const isBudgetForm = allocationForm.allocation_type === 'budget'
      const carryOn = isBudgetForm && allocationForm.target_amount !== undefined && allocationForm.carry_over

      const allocationPayload = {
        account_id: payloadAccountId,
        name: allocationForm.name.trim(),
        allocation_type: resolvedAllocationType,
        description: allocationForm.description?.trim() || undefined,
        target_amount: allocationForm.target_amount,
        monthly_target: allocationForm.monthly_target,
        target_date: targetDateIso,
        period_frequency:
          allocationForm.allocation_type === 'budget' ? allocationForm.period_frequency : undefined,
        period_start:
          allocationForm.allocation_type === 'budget' && allocationForm.period_start
            ? dateInputToWire(allocationForm.period_start)
            : undefined,
        period_end:
          allocationForm.allocation_type === 'budget' && allocationForm.period_end
            ? dateInputToWire(allocationForm.period_end)
            : undefined,
        currency: allocationForm.allocation_type === 'budget' ? undefined : savingsCurrency,
        is_active: allocationForm.is_active,
        configuration,
        carry_over: isBudgetForm ? carryOn : undefined,
      }
      
      if (editingAllocation) {
        // A date left as the form showed it is left out (the stored one stays); a cleared one is sent as null.
        const editedDate = (
          applies: boolean,
          current: string | undefined,
          baseline: string | undefined,
        ): string | null | undefined => {
          if (!applies || (current || undefined) === (baseline || undefined)) return undefined
          return current ? dateInputToWire(current) : null
        }
        const fields: Partial<typeof allocationPayload> = { ...allocationPayload }
        delete fields.target_date
        delete fields.period_start
        delete fields.period_end
        const isBudget = allocationForm.allocation_type === 'budget'
        const baseline = editDateBaseline.current
        const dateChanges = {
          target_date: editedDate(!isBudget, allocationForm.target_date, baseline.target_date),
          period_start: editedDate(isBudget, allocationForm.period_start, baseline.period_start),
          period_end: editedDate(isBudget, allocationForm.period_end, baseline.period_end),
        }
        // An edit that clears a budget's limit sends null for both limit fields: the API reads a limit as
        // target_amount, else monthly_target, so a legacy monthly_target would otherwise stay in force.
        const limitChange = isBudget && allocationForm.target_amount === undefined ? { target_amount: null, monthly_target: null } : {}
        await updateAllocation({ id: editingAllocation.id, data: { ...fields, ...dateChanges, ...limitChange } }).unwrap()
        setEditingAllocation(null)
      } else {
        await createAllocation(allocationPayload).unwrap()
      }

      setAllocationForm(createAllocationDefaults(resolvedAllocationType === 'budget' ? 'budget' : 'savings'))
      setSelectedBudgetCategoryIds([])
      setSelectedBudgetAccountIds([])
      setSelectedSavingsAccountIds([])
      setIsCreateModalOpen(false)
      await loadAllocations(true)
    } catch (error) {
      console.error('Error saving allocation data:', error)
      // The form stays open with what was typed; the list changes only after a save the API accepted.
      // Only a budget shows the refusal; savings and goals keep their behaviour.
      if (allocationForm.allocation_type === 'budget') {
        setFormError(apiErrorMessage(error) || 'Could not save this allocation. Please try again.')
      }
    }
  }

  const handleEdit = (allocation: Allocation) => {
    setEditingAllocation(allocation)
    const normalizedType: Allocation['allocation_type'] =
      allocation.allocation_type === 'budget' ? 'budget' : 'savings'
    const config = (allocation.configuration ?? {}) as Record<string, unknown>
    const derivedGoalMode = (config['goal_mode'] as AllocationGoalMode) || 'target_balance'
    const incomingCadenceRaw = allocation.period_frequency
      ? allocation.period_frequency.toLowerCase()
      : undefined
    const resolvedCadence: BudgetCadence =
      incomingCadenceRaw && budgetCadenceOptions.includes(incomingCadenceRaw as BudgetCadence)
        ? (incomingCadenceRaw as BudgetCadence)
        : 'monthly'
    const periodStartInput = isoToDateInput(allocation.period_start)
    const periodEndInput = isoToDateInput(allocation.period_end)

    const defaultPeriod = getDefaultBudgetPeriod(resolvedCadence)

    editDateBaseline.current = {
      target_date: normalizedType === 'savings' ? isoToDateInput(allocation.target_date ?? undefined) : undefined,
      period_start: periodStartInput ?? defaultPeriod.start,
      // A stored empty end stays empty: it is not refilled with the cadence's default.
      period_end: periodEndInput,
    }
    setAllocationForm({
      account_id: allocation.account_id ?? 0,
      name: allocation.name,
      allocation_type: normalizedType,
      description: allocation.description || '',
      // A budget's limit is read the way the card and the API read it: target_amount, else monthly_target.
      target_amount: normalizedType === 'budget' ? budgetLimit(allocation) ?? undefined : allocation.target_amount ?? undefined,
      monthly_target: normalizedType === 'savings' ? allocation.monthly_target ?? undefined : undefined,
      target_date: normalizedType === 'savings' ? isoToDateInput(allocation.target_date ?? undefined) : undefined,
      currency: normalizedType === 'savings' ? (allocation.currency as CurrencyCode) : undefined,
      is_active: allocation.is_active,
      goal_mode: normalizedType === 'budget' ? 'target_balance' : derivedGoalMode,
      period_frequency: resolvedCadence,
      period_start: periodStartInput ?? defaultPeriod.start,
      // A stored empty end stays empty: it is not refilled with the cadence's default.
      period_end: periodEndInput,
      carry_over: normalizedType === 'budget' && allocation.carry_over_from != null,
    })
    if (normalizedType === 'budget') {
      const categoryIds = Array.isArray(config['category_ids'])
        ? (config['category_ids'] as Array<number | string>)
            .map((id) => {
              const parsed = Number(id)
              return Number.isFinite(parsed) ? parsed : undefined
            })
            .filter((id): id is number => typeof id === 'number')
        : []
      setSelectedBudgetCategoryIds(categoryIds)
      setSelectedBudgetAccountIds(
        Array.isArray(config['account_ids'])
          ? (config['account_ids'] as Array<number | string>)
              .map((id) => Number(id))
              .filter((id) => Number.isFinite(id))
          : []
      )
      setActiveTab('budgets')
    } else {
      const accountIds = Array.isArray(config['account_ids'])
        ? (config['account_ids'] as Array<number | string>)
            .map((id) => {
              const parsed = Number(id)
              return Number.isFinite(parsed) ? parsed : undefined
            })
            .filter((id): id is number => typeof id === 'number')
        : []
      setSelectedSavingsAccountIds(accountIds)
      setActiveTab('savings')
    }
    setIsCreateModalOpen(true)
  }

  const handleDelete = async (allocationId: number) => {
    // The delete runs from the dialog, so a refusal stays there with the server's reason.
    const deleted = await askConfirm({
      title: 'Delete allocation?',
      message: 'Are you sure you want to delete this allocation?',
      confirmLabel: 'Delete allocation',
      action: () => deleteAllocation(allocationId).unwrap(),
      errorFallback: 'Could not delete the allocation. Please try again.',
    })
    if (!deleted) return
    if (actionAllocation?.id === allocationId) {
      closeActionModal()
    }
    await loadAllocations(true)
  }

  // Opening a budget's snapshot dialog or history refetches the envelope: the fresh copy replaces the list's and the
  // open dialog's, so a window that rolled over since the list loaded shows the same figures everywhere (STU-798).
  const [triggerAllocation] = useLazyGetAllocationQuery()
  const refreshSeq = useRef(0)
  const appliedRefresh = useRef(0)
  const refreshEnvelope = useCallback(
    async (id: number): Promise<Allocation> => {
      const seq = ++refreshSeq.current
      const fresh = await triggerAllocation(id).unwrap()
      // A slower, older read never overwrites a newer one.
      if (seq > appliedRefresh.current) {
        appliedRefresh.current = seq
        setAllocationItems((prev) => prev.map((item) => (item.id === id ? fresh : item)))
        setActionAllocation((prev) => (prev && prev.id === id ? fresh : prev))
      }
      return fresh
    },
    [triggerAllocation]
  )
  // How the open snapshot's read went, keyed by the budget and attempt it belongs to: a read from an earlier open or
  // attempt counts as still loading, so Retry never shows the last list copy while its request is pending.
  const [snapshotResult, setSnapshotResult] = useState<{ key: string; status: 'ok' | 'error' } | null>(null)
  const [snapshotAttempt, setSnapshotAttempt] = useState(0)
  // The budget whose snapshot dialog is open.
  const snapshotBudgetId = isActionModalOpen && actionAllocation?.allocation_type === 'budget' ? actionAllocation.id : null
  const snapshotKey = `${snapshotBudgetId}:${snapshotAttempt}`
  const snapshotRead: 'loading' | 'ok' | 'error' = snapshotResult?.key === snapshotKey ? snapshotResult.status : 'loading'
  useEffect(() => {
    if (snapshotBudgetId === null) {
      setSnapshotResult(null)
      return
    }
    let current = true
    refreshEnvelope(snapshotBudgetId)
      .then(() => {
        if (current) setSnapshotResult({ key: snapshotKey, status: 'ok' })
      })
      .catch(() => {
        if (current) setSnapshotResult({ key: snapshotKey, status: 'error' })
      })
    return () => {
      current = false
    }
  }, [snapshotBudgetId, snapshotAttempt, snapshotKey, refreshEnvelope])
  // The budget whose history dialog is open.
  const [historyFor, setHistoryFor] = useState<Allocation | null>(null)

  const openActionModal = (allocation: Allocation) => {
    setActionAllocation(allocation)
    setIsActionModalOpen(true)
  }

  const closeActionModal = () => {
    setIsActionModalOpen(false)
    setActionAllocation(null)
  }

  const handleToggleAllocationActive = async (allocation: Allocation) => {
    try {
      const nextIsActive = !allocation.is_active
      await updateAllocation({ id: allocation.id, data: { is_active: nextIsActive } }).unwrap()
      const updatedAllocation: Allocation = { ...allocation, is_active: nextIsActive }
      setAllocationItems((prev) => prev.map((item) => (item.id === allocation.id ? updatedAllocation : item)))
      if (actionAllocation?.id === allocation.id) {
        setActionAllocation(updatedAllocation)
      }
      // A goal pausing or resuming moves between the ranked section and this list (STU-787).
      await loadAllocations(true)
    } catch (error) {
      console.error('Error updating allocation status:', error)
    }
  }

  const openEditFromModal = (allocation: Allocation) => {
    closeActionModal()
    handleEdit(allocation)
  }

  const renderAllocationCard = (allocation: Allocation) => {
    const account = allocation.account_id != null ? accountsById.get(allocation.account_id) : undefined
    const isBudget = allocation.allocation_type === 'budget'
    const configuration = (allocation.configuration ?? {}) as Record<string, unknown>
    const budgetCadenceLabel = formatBudgetCadenceLabel(allocation.period_frequency)
    const budgetPeriodStartLabel = allocation.period_start ? formatDateLabel(allocation.period_start) : undefined
    const budgetPeriodEndLabel = allocation.period_end ? formatBudgetPeriodEndLabel(allocation.period_end) : undefined
    const budgetScope = isBudget ? budgetAccountLabel(allocation) : null
    const savingsProgressPercentage =
      !isBudget && allocation.target_amount
        ? Math.min((allocation.current_amount / allocation.target_amount) * 100, 999)
        : 0
    const budgetCategories = Array.isArray(configuration['category_ids'])
      ? (configuration['category_ids'] as Array<number | string>)
          .map((id) => {
            const parsed = Number(id)
            return Number.isFinite(parsed) ? categoriesById.get(parsed) : undefined
          })
          .filter((category): category is Category => Boolean(category))
      : []
    const goalMode = configuration['goal_mode'] as AllocationGoalMode | undefined
    const linkedAccounts = Array.isArray(configuration['account_ids'])
      ? (configuration['account_ids'] as Array<number | string>)
          .map((id) => {
            const parsed = Number(id)
            return Number.isFinite(parsed) ? accountsById.get(parsed)?.name : undefined
          })
          .filter((name): name is string => Boolean(name))
      : []
    const savingsCategoryId =
      (configuration['savings_category_id'] as number | undefined) ??
      (configuration['category_id'] as number | undefined)
    const savingsCategoryName = savingsCategoryId
      ? categoriesById.get(savingsCategoryId)?.name
      : undefined

    return (
      <article
        key={allocation.id}
        data-allocation-id={allocation.id}
        className={`card p-4 sm:p-5 cursor-pointer ${ allocation.is_active ? '' : 'opacity-60' }`}
        onClick={() => openActionModal(allocation)}
        role="button"
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            openActionModal(allocation)
          }
        }}
      >
        <div className="flex flex-col gap-4 md:grid md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_160px] md:items-center md:gap-4">
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-3 md:block">
                <div>
                <p className="text-base font-semibold text-ink">{allocation.name}</p>
                <p className="text-sm text-muted capitalize">
                  {allocation.allocation_type === 'budget' ? 'Budget Envelope' : allocation.allocation_type}
                </p>
                {!isBudget && account && <p className="text-sm text-body">{account.name}</p>}
                  {allocation.description && (
                    <p className="text-sm text-body mt-1">{allocation.description}</p>
                  )}
                {allocation.allocation_type === 'budget' && budgetCategories.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2 text-xs">
                    {budgetCategories.map((category) => (
                      <span
                        key={category.id}
                        className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-warn"
                      >
                        {categoryOptionLabel(category, categories)}
                      </span>
                    ))}
                </div>
                )}
                {isBudget && (
                  <div className="mt-2 flex flex-wrap gap-2 text-xs text-body">
                    {budgetCadenceLabel && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-sunken px-2 py-1">
                        Cadence: {budgetCadenceLabel}
                      </span>
                    )}
                    {budgetPeriodStartLabel && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-sunken px-2 py-1">
                        Starts {budgetPeriodStartLabel}
                      </span>
                    )}
                    {budgetPeriodEndLabel && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-sunken px-2 py-1">
                        Ends {budgetPeriodEndLabel}
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1 rounded-full bg-sunken px-2 py-1" data-testid="card-accounts">
                      Accounts: {budgetScope}
                    </span>
                    {allocation.carry_over_from != null && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-sunken px-2 py-1" data-testid="card-carry-chip">
                        Carry over on
                      </span>
                    )}
                  </div>
                )}
                {allocation.allocation_type === 'savings' && goalMode && (
                  <div className="mt-2 flex flex-wrap gap-2 text-xs text-ink">
                    <span className="inline-flex items-center gap-1 rounded-full px-2 py-1">
                      Goal Mode: {goalMode === 'target_balance'
                        ? 'Target Balance'
                        : goalMode === 'multi_account'
                        ? 'Combined Accounts'
                        : 'Savings Transactions'}
                    </span>
                    {goalMode === 'multi_account' && linkedAccounts.length > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-ink">
                        {linkedAccounts.join(', ')}
                      </span>
                    )}
                    {goalMode === 'transaction_total' && savingsCategoryName && (
                      <span className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-ink">
                        Savings category: {savingsCategoryName}
                      </span>
                    )}
                  </div>
                )}
              </div>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs font-medium ${ allocation.is_active ? 'text-ink' : 'bg-sunken text-body' } md:hidden`}
              >
                {allocation.is_active ? 'Active' : 'Paused'}
              </span>
              </div>
              
            <div className="flex flex-wrap gap-2 text-xs text-body">
              {allocation.target_date && !isBudget && (
                <span className="inline-flex items-center gap-1 px-2 py-1 text-ink">
                  Target {new Date(allocation.target_date).toLocaleDateString()}
                </span>
              )}
              {allocation.monthly_target != null && !isBudget && (
                <span className="inline-flex items-center gap-1 px-2 py-1 text-ink">
                  Monthly {formatSigned(allocation.monthly_target, allocation.currency)}
                </span>
              )}
            </div>
                </div>
                
          <div className="space-y-2">
            {isBudget ? (
              <BudgetFigures allocation={allocation} prefix="card" spentLabel="Spent this period" />
            ) : (
              <>
                <div className="flex items-center justify-between text-sm text-body">
                  <span>Current</span>
                  <span className="font-semibold text-ink">{formatSigned(allocation.current_amount, allocation.currency)}</span>
                </div>
                {excludedCurrenciesNote(allocation) && (
                  <p className="text-xs text-warn" data-testid="allocation-card-excluded-note">
                    {excludedCurrenciesNote(allocation)}
                  </p>
                )}
                {allocation.target_amount && (
                  <>
                    <div className="flex items-center justify-between text-sm text-body">
                      <span>Target</span>
                      <span className="font-medium">{formatSigned(allocation.target_amount, allocation.currency)}</span>
                    </div>
                    <div className="w-full bg-sunken rounded-full h-2">
                      <div
                        className="bg-ink h-2 rounded-full transition-all duration-300"
                        style={{ width: `${Math.min(savingsProgressPercentage, 100)}%` }}
                      />
                    </div>
                    <p className="text-right text-xs font-medium text-muted">
                      {savingsProgressPercentage.toFixed(1)}% funded
                    </p>
                  </>
                )}
              </>
            )}
          </div>
                    
          <div className="flex flex-wrap justify-end gap-2">
            <span
              className={`hidden md:inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs font-medium ${ allocation.is_active ? 'text-ink' : 'bg-sunken text-body' }`}
            >
              {allocation.is_active ? 'Active' : 'Paused'}
            </span>
                    </div>
        </div>
      </article>
    )
  }

  // A Limited entry shows only its allowlisted fields; a hidden account is a neutral name
  // with no id, so nothing here links into it. It is read-only: its flags decide whether a
  // delete is offered.
  const viewerName = viewerDisplayName(user)
  const renderLimitedEntryCard = (entry: LimitedBudgetEntry) => {
    // A limited entry has no opener, so its facts wrap onto further lines instead of being cut. It is someone
    // else's entry on a shared account, so it names its creator.
    const limitedBy = createdByLabel(entry.created_by, viewerName, true)
    const factItems = foldFacts([
      entry.account && <span key="account">Account: {entry.account.name}</span>,
      entry.counterpart && <span key="counterpart">Transfer to: {entry.counterpart.name}</span>,
      entry.category_name && <span key="category">Category: {entry.category_name}</span>,
      entry.end_date && <span key="ends">Ends {formatFullDate(entry.end_date)}</span>,
      limitedBy && <span key="by" data-testid="created-by">{limitedBy}</span>,
    ])
    return (
      <Row
        key={entry.id}
        kind="limited-entry"
        wrap
        title={entry.display_name ?? 'Recurring entry'}
        tags={entry.tags}
        meta={
          <>
            <span>{entry.entry_type === 'income' ? 'Recurring income' : 'Recurring expense'}</span>
            <span>{formatCadenceLabel(entry.cadence)}</span>
            <span className="text-ink">Next {formatFullDate(entry.next_occurrence)}</span>
          </>
        }
        details={[
          factItems.length > 0 && <p className="space-x-3 text-muted">{factItems}</p>,
          entry.permissions.can_delete && (
            <button
              type="button"
              onClick={() => handleDeleteBudgetEntry(entry)}
              className="text-sm text-danger hover:underline"
            >
              Delete recurring entry
            </button>
          ),
        ]}
        amount={
          <p className={`text-lg font-bold ${amountClass(entry.entry_type === 'income' ? 'in' : 'out')}`}>
            {formatAmount(entry.entry_type === 'income' ? 'in' : 'out', entry.amount, entry.currency)}
          </p>
        }
      />
    )
  }

  // Only a full, active entry that still has payments to come says how near its next date is.
  const renderDueIndicator = (entry: BudgetEntry) => {
    const due = dueIndicator(entry)
    if (!due) return undefined
    if (due.kind === 'overdue') {
      return <StatusText tone="danger" data-testid="due-indicator" data-due="overdue">Overdue</StatusText>
    }
    if (due.kind === 'today') {
      return <StatusText tone="warn" data-testid="due-indicator" data-due="today">Due today</StatusText>
    }
    return (
      <StatusText tone="muted" data-testid="due-indicator" data-due="soon">
        Due in {due.days} {due.days === 1 ? 'day' : 'days'}
      </StatusText>
    )
  }

  const renderBudgetEntryCard = (entry: BudgetEntry) => {
    if (isLimited(entry)) {
      return renderLimitedEntryCard(entry)
    }
    const canEdit = entry.permissions.can_edit
    const account = entry.account_id ? accountsById.get(entry.account_id) : undefined
    const transferTo = entry.transfer_to_account_id ? accountsById.get(entry.transfer_to_account_id) : undefined
    const categoryName = isSharedFull(entry)
      ? entry.category_name
      : entry.category_id
      ? categoriesById.get(entry.category_id)?.name
      : undefined
    const allocation = isOwnerFull(entry) && entry.allocation_id ? allocationsById.get(entry.allocation_id) : undefined
    const cadenceLabel = formatScheduleLabel(entry.cadence, entry)
    const creditWarning =
      entry.is_active && (entry.kind === 'subscription' || entry.kind === 'bill') && entry.account_id !== undefined
        ? entryCreditWarning(creditByCard.get(entry.account_id)?.checks ?? [], entry.id)
        : null
    const amountKind: AmountKind = entry.entry_type === 'income' ? 'in' : 'out'
    const amountLabel = formatAmount(amountKind, entry.amount, entry.currency)
    const endDate = entry.end_date ? new Date(entry.end_date) : undefined
    // Installment "n of m". The backend decrements max_occurrences on each payment
    // (it means occurrences REMAINING), and occurrences_paid is the count materialised
    // so far, so the fixed total is paid + remaining. Guard on end_mode, not on
    // max_occurrences being truthy — a fully-paid installment has max_occurrences === 0
    // but should still read "6 of 6", not "Indefinite".
    const isInstallment = entry.end_mode === 'after_occurrences'
    const paid = entry.occurrences_paid ?? 0
    const remaining = isInstallment ? entry.max_occurrences ?? 0 : null
    const total = isInstallment ? paid + (entry.max_occurrences ?? 0) : null

    const installmentLabel =
      isInstallment && total
        ? paid > 0
          ? `Payment ${paid} of ${total}`
          : `${total} payment${total === 1 ? '' : 's'} planned`
        : null

    const endLabel =
      entry.end_mode === 'on_date' && endDate
        ? `Ends ${formatFullDate(entry.end_date!)}`
        : installmentLabel ?? 'Indefinite'

    // A live card installment shows whether its months auto-post: on, off after a review, or not reviewed yet.
    const showAutoPost = entry.kind === 'installment' && entry.is_active && remaining !== 0
    const autoPostState: AutoPostState = entry.auto_post_enabled ? 'on' : entry.installment_reviewed ? 'off' : 'unreviewed'

    const actions =
      entry.is_active && remaining !== 0 ? recurringActionsFor({ ...entry, can_mark_paid: entry.permissions.can_post }) : []

    const canDeleteOnly = !canEdit && entry.permissions.can_delete

    // Each fact once, in priority order, as at most three items on the one meta line: facts past the third fold into it. The entry's type is left
    // out when its group's heading already says it: every group but "Income & transfers" and "Shared with you" is expenses.
    const group = entry.kind ?? 'other'
    const typeLabel =
      group === 'other'
        ? entry.entry_type === 'expense' && !transferTo && 'Recurring expense'
        : entry.entry_type === 'income' && 'Recurring income'
    const sharedAccount = [entry.account_id, entry.transfer_to_account_id].some(
      (id) => id != null && isSharedAccount(accountsById.get(id)),
    )
    const by = createdByLabel(entry.created_by, viewerName, sharedAccount)
    const metaItems = foldFacts([
      typeLabel && <span key="type">{typeLabel}</span>,
      // The cadence once, with how it settles (and that it is paused) in the same item, then when it falls next, then where.
      <span key="schedule">{[cadenceLabel, settlementLabel(entry.settlement)].join(' · ')}</span>,
      <span key="next" className="text-ink">Next {formatFullDate(entry.next_occurrence)} · {formatRelativeDate(entry.next_occurrence)}</span>,
      account && (
        <span key="account">
          Account: {account.name}
          {by && (
            <>
              {' · '}
              <span data-testid="created-by">{by}</span>
            </>
          )}
        </span>
      ),
      transferTo && <span key="transfer">Transfer to: {transferTo.name}</span>,
      categoryName && <span key="category">Category: {categoryName}</span>,
      allocation && <span key="envelope">Envelope: {allocation.name}</span>,
      entry.lead_time_days > 0 && (
        <span key="reminder" className="text-ink">
          Reminder {entry.lead_time_days} day{entry.lead_time_days === 1 ? '' : 's'} ahead
        </span>
      ),
      endLabel !== 'Indefinite' && <span key="end">{endLabel}</span>,
      remaining !== null && remaining > 0 && <span key="left" className="text-ink">{remaining} left</span>,
      by && !account && <span key="by" data-testid="created-by">{by}</span>,
    ])


    return (
      <Row
        key={entry.id}
        className={`${canEdit ? 'hover:bg-sunken cursor-pointer' : ''} ${ entry.is_active ? '' : 'opacity-60' }`}
        data-paused={entry.is_active ? undefined : 'true'}
        data-archived={isArchivedEntry(entry) ? 'true' : undefined}
        onOpen={canEdit ? () => openRecurringModal(entry) : undefined}
        title={entry.name}
        badges={entry.is_active ? undefined : <StatusText tone="muted" data-testid="paused-badge">Paused</StatusText>}
        tags={entry.tags}
        status={
          remaining === 0 ? (
            <StatusText tone="ok" data-testid="installment-paid">Fully paid</StatusText>
          ) : (
            renderDueIndicator(entry)
          )
        }
        meta={<>{metaItems}</>}
        details={[
          entry.description && <p>{entry.description}</p>,
          creditWarning && <EntryCreditWarningRow warning={creditWarning} />,
          showAutoPost && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-body" data-testid="installment-auto-post" data-source={`budget_entry:${entry.id}`}>
              <StatusText tone={AUTO_POST_STATE_TONES[autoPostState]} data-testid="installment-auto-post-state" data-state={autoPostState}>
                {AUTO_POST_STATE_LABELS[autoPostState]}
              </StatusText>
              {canEdit && autoPostState !== 'on' && (
                <Button
                  variant="secondary"
                  onClick={(event) => {
                    event.stopPropagation()
                    setReviewFor({ entryId: entry.id, name: entry.name })
                  }}
                  onKeyDown={(event) => event.stopPropagation()}
                  data-testid="installment-review"
                >
                  Review
                </Button>
              )}
              {canEdit && autoPostState === 'on' && (
                <Button
                  variant="secondary"
                  disabled={turningOffId === entry.id}
                  onClick={(event) => {
                    event.stopPropagation()
                    void handleTurnOffAutoPost(entry)
                  }}
                  onKeyDown={(event) => event.stopPropagation()}
                  data-testid="installment-turn-off"
                >
                  Turn off
                </Button>
              )}
            </div>
          ),
        ]}
        actions={
          actions.length > 0 || canDeleteOnly || canArchive(entry) || canUnarchive(entry) ? (
            <>
              {canArchive(entry) && (
                <Button
                  variant="secondary"
                  disabled={archivingIds.has(entry.id)}
                  onClick={(event) => {
                    event.stopPropagation()
                    void handleArchive(entry, true)
                  }}
                  onKeyDown={(event) => event.stopPropagation()}
                  className="min-h-6 gap-1 px-2.5 py-0.5 text-xs"
                  data-testid="entry-archive"
                >
                  Archive
                </Button>
              )}
              {canUnarchive(entry) && (
                <Button
                  variant="secondary"
                  disabled={archivingIds.has(entry.id)}
                  onClick={(event) => {
                    event.stopPropagation()
                    void handleArchive(entry, false)
                  }}
                  onKeyDown={(event) => event.stopPropagation()}
                  className="min-h-6 gap-1 px-2.5 py-0.5 text-xs"
                  data-testid="entry-unarchive"
                >
                  Unarchive
                </Button>
              )}
              {actions.map((action) => (
                <Button
                  key={action}
                  variant="secondary"
                  onClick={(event) => {
                    event.stopPropagation()
                    setMarkPaidFor({ entry, action })
                  }}
                  onKeyDown={(event) => event.stopPropagation()}
                  className="min-h-6 gap-1 px-2.5 py-0.5 text-xs"
                  data-testid={ENTRY_ACTION_TEST_IDS[action]}
                >
                  {RECURRING_ACTION_LABELS[action]}
                </Button>
              ))}
              {canDeleteOnly && (
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation()
                    void handleDeleteBudgetEntry(entry)
                  }}
                  className="text-sm text-danger hover:underline"
                >
                  Delete recurring entry
                </button>
              )}
            </>
          ) : undefined
        }
        amount={
          <p
            className={`text-lg font-bold ${amountClass(amountKind)}`}
          >
            {amountLabel}
          </p>
        }
      />
    )
  }

  const renderAllocationSection = (
    allocations: Allocation[],
    emptyMessage: string,
    emptyAction: string
  ) => (
    <section className="space-y-3">
      {loadError && (
        <div className="card p-4 space-y-3" role="alert" data-testid="allocations-load-error">
          <p className="text-sm text-danger">Could not load allocations.</p>
          <Button
            variant="secondary"
            data-testid="allocations-retry"
            onClick={() => void loadAllocations(true)}
          >
            Retry
          </Button>
        </div>
      )}
      {!hasLoaded ? (
        <Outline label="Loading allocations" testId="allocations-outline" />
      ) : allocations.length === 0 ? (
        loadError || !accountsSettled ? null : (
          <EmptyState
            message={emptyMessage}
            action={canCreateAllocation ? { label: emptyAction, onClick: openCreateModal } : undefined}
          />
        )
      ) : (
        <div className="grid grid-cols-1 gap-3">{allocations.map(renderAllocationCard)}</div>
      )}
    </section>
  )

  // Active, non-limited entries of a group: the only ones a credit line or placeholder is about.
  const creditEntries = (group: KindGroup): Array<FullBudgetEntry | SharedFullBudgetEntry> =>
    group.entries.filter((e): e is FullBudgetEntry | SharedFullBudgetEntry => !isLimited(e) && e.is_active)

  // Placeholders show only for a card the caller manages; a figure comes only from creditData.
  const managesCredit = (accountId: number | undefined) => {
    const account = accountId === undefined ? undefined : accountsById.get(accountId)
    return !!account && account.account_type === 'credit' && account.permissions.can_edit_settings && hasCreditLimit(account)
  }

  const renderKindCredit = (group: KindGroup) => {
    if (group.key !== 'subscription' && group.key !== 'bill') return null
    const entries = creditEntries(group)
    const cardIds = [
      ...new Set(
        entries.flatMap((e) => (e.account_id !== undefined && creditByCard.has(e.account_id) && accountsById.has(e.account_id) ? [e.account_id] : []))
      ),
    ].sort((a, b) => (accountsById.get(a)?.name ?? '').localeCompare(accountsById.get(b)?.name ?? '') || a - b)
    let state: KindCreditState = 'hidden'
    if (creditData) {
      if (cardIds.length > 0) state = creditError ? 'ready-error' : 'ready'
    } else if (entries.some((e) => managesCredit(e.account_id))) {
      state = creditError ? 'error' : 'loading'
    }
    return (
      <KindCreditLines
        cardIds={cardIds}
        accountsById={accountsById}
        creditByCard={creditByCard}
        state={state}
        onRetry={() => void refetchCredit()}
      />
    )
  }

  // The sections Recurring shows, each with its filtered and sorted entries and the page it is on. `group` is the
  // section after the page search and the tag filter only: the credit summary and the count read it.
  const recurringSections = useMemo(() => {
    const matching = recurringEntries.filter((entry) => {
      if (isLimited(entry)) {
        return (
          matchesRecurringSearch(entry, recurringSearch, { accountName: entry.account?.name, categoryName: entry.category_name }) ||
          matchesRecurringSearch(entry, recurringSearch, { accountName: entry.counterpart?.name })
        )
      }
      const categoryName = isSharedFull(entry)
        ? entry.category_name
        : entry.category_id
        ? categoriesById.get(entry.category_id)?.name
        : undefined
      // A transfer card also shows its destination account, so that name is searchable too.
      return (
        matchesRecurringSearch(entry, recurringSearch, {
          accountName: entry.account_id ? accountsById.get(entry.account_id)?.name : undefined,
          categoryName,
        }) ||
        matchesRecurringSearch(entry, recurringSearch, {
          accountName: entry.transfer_to_account_id ? accountsById.get(entry.transfer_to_account_id)?.name : undefined,
        })
      )
    })
    const groups = new Map(groupByKind(matching).map((group) => [group.key, group]))
    const accountNames = new Map([...accountsById].map(([id, account]) => [id, account.name]))
    return KIND_ORDER.flatMap((key) => {
      let state = sectionStates[key] ?? DEFAULT_SECTION_STATE
      // An account the address names that neither the page's accounts nor the section's entries hold is not a filter.
      if (state.accountId !== null && accountsLoaded && !accountsById.has(state.accountId)) {
        const held = recurringAccountOptions(groupByKind(recurringEntries).find((g) => g.key === key)?.entries ?? [])
        if (!held.some((option) => option.id === state.accountId)) state = { ...state, accountId: null }
      }
      const group: KindGroup = groups.get(key) ?? { key, label: KIND_LABELS[key], entries: [] }
      // A section with a filter on stays with its header and Clear filters though the search or tag leaves it nothing, after
      // a reload too; one Clear filters left stays while this page has seen it.
      const stays = hasRecurringFilter(state) || (knownSections.has(key) && heldSections.has(key))
      if (group.entries.length === 0 && !stays) return []
      // The archive is split out after the search and tag filter, then both lists take the section's sort and filters.
      const { live, archived } = splitArchived(group.entries)
      const visible = viewRecurringEntries(live, state)
      const archivedVisible = viewRecurringEntries(archived, state)
      const options = recurringAccountOptions(group.entries, accountNames)
      if (state.accountId !== null && !options.some((option) => option.id === state.accountId)) {
        options.push({ id: state.accountId, name: accountNames.get(state.accountId) ?? `Account ${state.accountId}` })
      }
      // The filter's dropdown (STU-820): an id the page's accounts hold shows its logo and bank line in its type group;
      // the rest (a counterpart not loaded, an "Account N") are name-only rows after them.
      const known = options.flatMap((option) => {
        const account = accountsById.get(option.id)
        return account ? [account] : []
      })
      const unresolved = options.filter((option) => !accountsById.has(option.id))
      const accountGroups: PickerGroup[] = [
        ...accountPickerGroups(known),
        ...(unresolved.length > 0
          ? [{ key: 'unresolved', label: 'Other accounts', options: unresolved.map((option) => ({ id: option.id, label: option.name })) }]
          : []),
      ]
      return [
        {
          group,
          state,
          visible,
          page: clampRecurringPage(state.page, visible.length),
          archivedVisible,
          archivedPage: clampRecurringPage(state.archivedPage, archivedVisible.length),
          // The header counts the live entries (paused included) after the search, before the section's filters.
          liveCount: live.length,
          options,
          accountGroups,
        },
      ]
    })
  }, [recurringEntries, recurringSearch, sectionStates, heldSections, knownSections, accountsById, accountsLoaded, categoriesById])

  // After a reload that leaves fewer pages (a delete, a pause), the page held moves to the last one that exists.
  useEffect(() => {
    setSectionStates((prev) => {
      let next = prev
      for (const section of recurringSections) {
        const held = prev[section.group.key]
        const current = next[section.group.key]
        if (held && current && (held.page !== section.page || held.archivedPage !== section.archivedPage)) {
          next = { ...next, [section.group.key]: { ...current, page: section.page, archivedPage: section.archivedPage } }
        }
      }
      return next
    })
  }, [recurringSections])

  const renderSectionControls = (section: (typeof recurringSections)[number]) => {
    const { group, state, options, accountGroups } = section
    const key = group.key
    const label = group.label
    return (
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2" data-testid={`${key}-controls`}>
        <label className="inline-flex items-center gap-2 text-sm text-body">
          <span>Sort</span>
          <select
            aria-label={`Sort ${label}`}
            data-testid={`${key}-sort`}
            value={state.sort}
            onChange={(event) => patchSection(key, { sort: event.target.value as RecurringSortKey })}
            className="select-field focus-ring"
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <SegmentedControl
          className="flex bg-sunken p-1"
          aria-label={`Sort order for ${label}`}
          data-testid={`${key}-direction`}
          options={DIRECTION_OPTIONS}
          value={state.direction}
          onChange={(direction) => patchSection(key, { direction })}
          segmentClassName="px-3 py-1.5 text-sm"
        />
        {key !== 'shared' && (
          <SegmentedControl
            className="flex bg-sunken p-1"
            aria-label={`Status of ${label}`}
            data-testid={`${key}-status`}
            options={STATUS_OPTIONS}
            value={state.status}
            onChange={(status: RecurringStatusFilter) => patchSection(key, { status, page: 1, archivedPage: 1 })}
            segmentClassName="px-3 py-1.5 text-sm"
          />
        )}
        {options.length > 0 && (
          <div className="inline-flex items-center gap-2 text-sm text-body">
            <span id={`${key}-account-label`}>
              Account<span className="sr-only"> for {label}</span>
            </span>
            <div className="w-60">
              <AccountSelect
                groups={accountGroups}
                value={state.accountId ?? undefined}
                onChange={(id) => patchSection(key, { accountId: typeof id === 'number' ? id : null, page: 1, archivedPage: 1 })}
                label={`Account for ${label}`}
                labelledBy={`${key}-account-label`}
                testId={`${key}-account`}
                leading={{ label: 'All accounts' }}
              />
            </div>
          </div>
        )}
      </div>
    )
  }

  // Recurring entries by kind: subscriptions, card installments, cash expenses,
  // card-billed bills, then income and transfers, then what is shared with you.
  const renderRecurringKindSections = () => {
    if (!recurringLoaded) {
      return (
        <div className="card p-6" aria-busy="true" data-testid="recurring-pending">
          <span role="status" className="sr-only">Loading recurring entries</span>
          <SkeletonRows rows={3} />
        </div>
      )
    }
    const errorAlert = recurringError && (
      <div className="card p-4 space-y-3" role="alert" data-testid="recurring-load-error">
        <p className="text-sm text-danger">Could not load recurring entries.</p>
        <Button
          variant="secondary"
          data-testid="recurring-retry"
          onClick={() => void loadBudgetEntries()}
        >
          Retry
        </Button>
      </div>
    )
    if (recurringSections.length === 0 && recurringSearch.trim() !== '') {
      return (
        <>
          {errorAlert}
          <div className="card p-6 text-center text-muted" data-testid="recurring-search-empty">
            No recurring entries match
          </div>
        </>
      )
    }
    if (recurringSections.length === 0) {
      return (
        errorAlert || (!accountsSettled ? null : (
          <EmptyState
            message="No recurring entries yet. Add your regular income, bills and subscriptions to stay ahead."
            action={canCreateRecurring ? { label: 'Add a recurring entry', onClick: openCreateModal } : undefined}
          />
        ))
      )
    }
    return (
      <>
        {errorAlert}
        {recurringSections.map((section) => {
          const { group, state, visible, page, archivedVisible, archivedPage, liveCount } = section
          const key = group.key
          return (
            <section key={key} className="space-y-3" data-testid={`kind-section-${key}`}>
              <header className="flex items-baseline gap-2 border-b border-line pb-1">
                <h2 className="text-xl font-semibold text-ink">{group.label}</h2>
                <span className="text-sm text-muted">{liveCount}</span>
              </header>
              {renderSectionControls(section)}
              {renderKindCredit(group)}
              {visible.length === 0 && archivedVisible.length > 0 && !hasRecurringFilter(state) ? (
                <p className="text-base text-body" data-testid={`${key}-all-archived`}>
                  Every entry here is archived.
                </p>
              ) : visible.length === 0 ? (
                <div className="space-y-3" data-testid={`${key}-empty`}>
                  <p className="text-base text-body">
                    No matching entries in this section.
                  </p>
                  {hasRecurringFilter(state) && (
                    <Button
                      variant="secondary"
                      data-testid={`${key}-clear-filters`}
                      onClick={() => {
                        patchSection(key, { status: 'all', accountId: null, page: 1, archivedPage: 1 })
                        setHeldSections((prev) => new Set(prev).add(key))
                        // It may not have been seen with entries yet: after a reload under a tag that leaves it none.
                        setKnownSections((prev) => new Set(prev).add(key))
                      }}
                    >
                      Clear filters
                    </Button>
                  )}
                </div>
              ) : (
                <>
                  <ListSheet>{recurringPageSlice(visible, page).map(renderBudgetEntryCard)}</ListSheet>
                  {visible.length > RECURRING_PAGE_SIZE && (
                    <Pager
                      total={visible.length}
                      page={page}
                      pageSize={RECURRING_PAGE_SIZE}
                      onPage={(next) => patchSection(key, { page: next })}
                      label={`${group.label} pages`}
                      testId={`${key}-pager`}
                    />
                  )}
                </>
              )}
              {archivedVisible.length > 0 && (
                <div className="space-y-3" data-testid={`${key}-archived`}>
                  <button
                    type="button"
                    className="focus-ring inline-flex items-center gap-1.5 text-sm text-body hover:text-ink"
                    aria-expanded={state.archivedOpen}
                    aria-controls={state.archivedOpen ? `${key}-archived-list` : undefined}
                    data-testid={`${key}-archived-toggle`}
                    onClick={() => patchSection(key, { archivedOpen: !state.archivedOpen })}
                  >
                    <span aria-hidden="true">{state.archivedOpen ? '\u25BE' : '\u25B8'}</span>
                    Archived ({archivedVisible.length})
                  </button>
                  {state.archivedOpen && (
                    <div id={`${key}-archived-list`} className="space-y-3" data-testid={`${key}-archived-list`}>
                      <ListSheet>{recurringPageSlice(archivedVisible, archivedPage).map(renderBudgetEntryCard)}</ListSheet>
                      {archivedVisible.length > RECURRING_PAGE_SIZE && (
                        <Pager
                          total={archivedVisible.length}
                          page={archivedPage}
                          pageSize={RECURRING_PAGE_SIZE}
                          onPage={(next) => patchSection(key, { archivedPage: next })}
                          label={`Archived ${group.label} pages`}
                          testId={`${key}-archived-pager`}
                        />
                      )}
                    </div>
                  )}
                </div>
              )}
            </section>
          )
        })}
      </>
    )
  }

  if (authLoading) {
  return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-ink"></div>
            </div>
    )
  }

  if (!isAuthenticated) {
    return null
  }

  return (
    <div className="page">
      <PageHeader title="Allocations">
        <Button
          variant="primary"
          onClick={activeTab === 'wishlist' ? () => setWishlistCreateOpen(true) : openCreateModal}
          // The longest label's width on a phone, so the button reads the same on every tab.
          className="w-40 sm:w-auto justify-center"
        >
          {ADD_LABEL[activeTab]}
        </Button>
      </PageHeader>
          <nav className="grid grid-cols-4 gap-1 sm:flex">
            {[
              { value: 'subscriptions' as const, label: 'Recurring' },
              { value: 'budgets' as const, label: 'Budgets' },
              { value: 'savings' as const, label: 'Savings' },
              { value: 'wishlist' as const, label: 'Wishlist' },
            ].map((tab) => {
          return (
                  <Segment
                  key={tab.value}
                  selected={activeTab === tab.value}
                  onClick={() => setActiveTab(tab.value)}
                  className="min-w-0 whitespace-nowrap px-1 py-2 text-sm sm:px-4"
                >
                  {tab.label}
                  </Segment>
              )
            })}
          </nav>

      {activeTab === 'subscriptions' && <SectionIntro title="Recurring entries" description={INTRO.subscriptions} />}
      {activeTab === 'budgets' && <SectionIntro title="Budget envelopes" description={INTRO.budgets} />}
      {activeTab === 'savings' && <SectionIntro title="Savings & investment targets" description={INTRO.savings} />}

      {activeTab === 'subscriptions' && (
        <div className="flex flex-wrap items-center gap-3" data-testid="recurring-toolbar">
          <div className="min-w-0 basis-full sm:basis-64 sm:flex-1">
            <label htmlFor="recurring-search" className="sr-only">Search recurring entries</label>
            <input
              id="recurring-search"
              type="search"
              value={recurringSearch}
              onChange={(event) => changeRecurringSearch(event.target.value)}
              placeholder="Search by name, account, category or amount"
              autoComplete="off"
              className="input-field focus-ring !h-11"
              data-testid="recurring-search"
            />
          </div>
          <TagFilter value={selectedTag} onChange={changeSelectedTag} className="max-w-56" />
        </div>
      )}

      <RefreshNotice of={[accountsView, categoriesView]} />

      {activeTab === 'subscriptions' && renderRecurringKindSections()}

      {activeTab === 'budgets' &&
        renderAllocationSection(
          budgetEnvelopes,
          'No budget envelopes yet. Create one to keep monthly spending in check.',
          'Create a budget envelope'
        )}

      {activeTab === 'savings' && (
        <PageReads.Provider value={pageReads}>
          <RankedGoals renderCard={renderAllocationCard} />
        </PageReads.Provider>
      )}

      {activeTab === 'savings' &&
        renderAllocationSection(
          savingsAndGoals,
          hasRankedGoals
            ? 'No paused or other savings goals. Your active goals are in the ranked list above.'
            : 'No savings or goal envelopes yet. Create one to start building your future plans.',
          'Create a savings target'
        )}

      {activeTab === 'wishlist' && (
        <PageReads.Provider value={pageReads}>
          <WishlistPanel
            showPurchased={choices.purchased === true}
            onShowPurchased={(show) => choose({ purchased: show ? true : undefined })}
            createOpen={wishlistCreateOpen}
            onCreateOpen={() => setWishlistCreateOpen(true)}
            onCreateClose={() => setWishlistCreateOpen(false)}
            onCreateAllocationFromItem={openAllocationFromWishlist}
          />
        </PageReads.Provider>
      )}

      {activeTab !== 'subscriptions' && activeTab !== 'wishlist' && (
        <>
          <div ref={sentinelRef} className="h-3" />
          {hasLoaded && loadMoreError && !isFetchingMore && (
            <div className="flex items-center justify-center gap-3 pb-2" role="alert" data-testid="allocations-more-error">
              <p className="text-sm text-danger">Could not load more envelopes.</p>
              <Button
                variant="secondary"
                data-testid="allocations-more-retry"
                onClick={() => void loadAllocations(false)}
              >
                Retry
              </Button>
            </div>
          )}
          {hasLoaded && !loadMoreError && (isFetchingMore || hasMoreAllocations) && (
            <p className="text-center text-xs text-muted pb-2">
              {isFetchingMore ? 'Loading more envelopes...' : 'Scroll for more envelopes'}
            </p>
          )}
          {!loadError && hasLoaded && !hasMoreAllocations && totalAllocations > 0 && (
            <p className="text-center text-xs text-muted pb-2">End of envelope list</p>
          )}
          {hasLoaded && (
            <div className="flex justify-end px-4">
              <p className="text-xs text-muted">
                Showing {allocationItems.length} of {totalAllocations} envelopes
              </p>
            </div>
          )}
        </>
      )}

      {isActionModalOpen && actionAllocation && (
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
                <h2 className="text-xl font-semibold text-ink">{actionAllocation.name}</h2>
                <p className="text-sm text-muted">{actionAllocationTypeLabel}</p>
                {!actionAllocationIsBudget && actionAllocationAccount && (
                  <p className="text-sm text-muted">{actionAllocationAccount.name}</p>
                )}
                {actionAllocationIsBudget && actionAllocationCategories.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2 text-xs">
                    {actionAllocationCategories.map((category) => (
                      <span
                        key={category.id}
                        className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-warn"
                      >
                        {categoryOptionLabel(category, categories)}
                      </span>
                    ))}
                </div>
                )}
                {actionAllocationIsBudget && (
                  <div className="mt-2 flex flex-wrap gap-2 text-xs text-body">
                    {actionBudgetCadenceLabel && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-sunken px-2 py-1">
                        Cadence: {actionBudgetCadenceLabel}
                      </span>
                    )}
                    {actionBudgetPeriodStartLabel && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-sunken px-2 py-1">
                        Starts {actionBudgetPeriodStartLabel}
                      </span>
                    )}
                    {actionBudgetPeriodEndLabel && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-sunken px-2 py-1">
                        Ends {actionBudgetPeriodEndLabel}
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1 rounded-full bg-sunken px-2 py-1" data-testid="snapshot-accounts">
                      Accounts: {budgetAccountLabel(actionAllocation)}
                    </span>
                    {actionAllocation.carry_over_from != null && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-sunken px-2 py-1" data-testid="snapshot-carry-chip">
                        Carry over on
                      </span>
                    )}
                  </div>
                )}
              </div>
                  <button
                onClick={closeActionModal}
                className="text-muted hover:text-body transition-colors duration-200"
                aria-label="Close allocation actions modal"
                  >
                <Icon name="close" />
                  </button>
                </div>
                
            <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="border border-line p-4">
                <h3 className="text-sm font-semibold text-body">
                  {actionAllocationIsBudget ? 'Budget snapshot' : 'Current progress'}
                </h3>
                {actionAllocationIsBudget ? (
                  snapshotRead === 'error' ? (
                    <div className="mt-2 space-y-3" role="alert" data-testid="snapshot-error">
                      <p className="text-sm text-danger">Could not refresh this envelope. Its figures are hidden until it loads.</p>
                      <Button variant="secondary" onClick={() => setSnapshotAttempt((n) => n + 1)}>Retry</Button>
                    </div>
                  ) : snapshotRead === 'loading' ? (
                    <div className="mt-2" data-testid="snapshot-loading">
                      <SkeletonRows rows={3} />
                    </div>
                  ) : (
                    <div className="mt-2">
                      <BudgetFigures allocation={actionAllocation} prefix="snapshot" spentLabel="Spent" />
                    </div>
                  )
                ) : (
                  <>
                    <p className="mt-2 text-lg font-bold text-ink">{formatSigned(actionAllocation.current_amount, actionAllocation.currency)}</p>
                    {excludedCurrenciesNote(actionAllocation) && (
                      <p className="text-xs text-warn">{excludedCurrenciesNote(actionAllocation)}</p>
                    )}
                    {actionAllocation.target_amount && (
                      <>
                        <p className="text-sm text-muted">Target {formatSigned(actionAllocation.target_amount, actionAllocation.currency)}</p>
                        <div className="mt-2 w-full bg-sunken rounded-full h-2">
                          <div
                            className="bg-ink h-2 rounded-full transition-all duration-300"
                            style={{
                              width: `${Math.min(
                                (actionAllocation.current_amount / actionAllocation.target_amount) * 100,
                                100
                              )}%`,
                            }}
                          />
                        </div>
                        <p className="mt-1 text-xs text-muted text-right">
                          {Math.min((actionAllocation.current_amount / actionAllocation.target_amount) * 100, 999).toFixed(1)}% funded
                        </p>
                      </>
                    )}
                  </>
                )}
              </div>

              <div className="border border-line p-4">
                <h3 className="text-sm font-semibold text-body">Details</h3>
                {actionAllocation.monthly_target != null && !actionAllocationIsBudget && (
                  <p className="mt-2 text-sm text-muted">Monthly target {formatSigned(actionAllocation.monthly_target, actionAllocation.currency)}</p>
                )}
                {actionAllocation.target_date && !actionAllocationIsBudget && (
                  <p className="mt-1 text-sm text-muted">Target date {new Date(actionAllocation.target_date).toLocaleDateString()}</p>
                )}
                <p
                  className={`mt-2 inline-flex items-center gap-2 rounded-full px-3 py-1 text-sm font-medium ${ actionAllocation.is_active ? 'text-ink' : 'bg-sunken text-body' }`}
                >
                  {actionAllocation.is_active ? 'Active' : 'Paused'}
                </p>
              </div>
            </div>

            <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
              {actionAllocationIsBudget && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setHistoryFor(actionAllocation)
                    closeActionModal()
                  }}
                  className="flex min-h-11 py-2.5 sm:col-span-2"
                  data-testid="open-budget-history"
                >
                  <Icon name="forecast" />
                  View period history
                </Button>
              )}
                  <Button
                variant="secondary"
                onClick={() => handleToggleAllocationActive(actionAllocation)}
                className="flex min-h-11 py-2.5"
              >
                <Icon name={actionAllocation.is_active ? 'pause' : 'play'} />
                <span>{actionAllocation.is_active ? 'Pause allocation' : 'Resume allocation'}</span>
                  </Button>
                  <Button
                variant="primary"
                onClick={() => openEditFromModal(actionAllocation)}
                className="flex min-h-11 py-2.5"
              >
                <Icon name="edit" />
                Edit allocation
              </Button>
              <Button
                variant="danger"
                onClick={() => handleDelete(actionAllocation.id)}
                className="flex min-h-11 py-2.5 sm:col-span-2"
              >
                <Icon name="delete" />
                Delete allocation
                  </Button>
                </div>
              </div>
          </div>
      </div>
      )}

      {/* Create/Edit Modal */}
      {isCreateModalOpen && (
        <div className="modal-backdrop fixed inset-0 z-50 overflow-y-auto bg-scrim/60">
          <div className="min-h-full flex items-center justify-center">
          <div className="bg-surface p-6 w-full max-w-2xl">
            <OverlayHostContext.Provider value={formOverlayHost.value}>
            <div className="flex items-start justify-between mb-4">
              <div className="space-y-1">
                <h2 className="text-xl font-semibold text-ink">
                  {editingAllocation
                    ? 'Edit allocation'
                    : activeTab === 'budgets'
                    ? 'Create budget envelope'
                    : 'Create savings tracker'}
            </h2>
                <p className="text-sm text-muted">
                  {activeTab === 'budgets'
                    ? 'Define how this envelope should behave and which categories it monitors.'
                    : 'Outline how you want to measure progress for this savings goal.'}
                </p>
              </div>
              <button
                onClick={closeModal}
                className="text-muted hover:text-body transition-colors duration-200"
                aria-label="Close allocation modal"
              >
                <Icon name="close" />
              </button>
                </div>
                
            <form onSubmit={handleSubmit} onChange={handleFormChange} onInvalidCapture={handleInvalid} className="space-y-5">
              <>
                  {allocationForm.allocation_type === 'savings' && (
                    <div className="space-y-3">
              <div>
                        <label className="block text-sm font-medium text-body" id="allocation-tracking-mode-label">Tracking mode</label>
                        <div className="mt-1 flex flex-wrap gap-2" role="group" aria-labelledby="allocation-tracking-mode-label">
                          {[
                            {
                              value: 'target_balance' as AllocationGoalMode,
                              label: 'Target account balance',
                              description: "Track a single account's balance against a goal.",
                            },
                            {
                              value: 'multi_account' as AllocationGoalMode,
                              label: 'Combined account total',
                              description: 'Watch a collection of accounts grow together.',
                            },
                            {
                              value: 'transaction_total' as AllocationGoalMode,
                              label: 'Savings transactions total',
                              description: 'Sum the transfers tagged as savings over time.',
                            },
                          ].map((option) => {
                            const isSelected = allocationForm.goal_mode === option.value
                            return (
                              <Segment
                                key={option.value}
                                selected={isSelected}
                                onClick={() => {
                                  setFormError('')
                                  setAllocationForm((prev) => ({
                                    ...prev,
                                    goal_mode: option.value,
                                  }))
                                }}
                                className="border px-3 py-2 text-left text-sm transition"
                              >
                                <span className="block font-semibold">{option.label}</span>
                                <span className="block text-xs text-muted">{option.description}</span>
                              </Segment>
                            )
                          })}
                        </div>
              </div>
                    </div>
                  )}
                      {needsSingleAccount && (
              <div>
                <label className="block text-sm font-medium text-body" id="allocation-account-label">Account</label>
                <div className="mt-1" ref={bindField('account_id')}>
                  <AccountSelect
                    groups={ownAccountGroups}
                    value={allocationForm.account_id || undefined}
                    unmatchedAsLeading
                    onChange={(id) => {
                      // The dropdown fires no change event on the form, so it clears as the select's did.
                      setFormError('')
                      clearFieldErrors('account_id')
                      setAllocationForm((prev) => ({
                        ...prev,
                        account_id: typeof id === 'number' ? id : 0,
                      }))
                    }}
                    dataField="account_id"
                    label="Account"
                    labelledBy="allocation-account-label"
                    describedBy={fieldProps('account_id')['aria-describedby']}
                    invalid={Boolean(fieldErrors.account_id)}
                    leading={{ label: 'Select account' }}
                  />
                </div>
                {renderFieldError('account_id')}
              </div>
                      )}
                  {allocationForm.allocation_type === 'savings' && (
                    <div className="space-y-3">
                      {allocationForm.goal_mode === 'multi_account' && (
              <div>
                          <label className="block text-sm font-medium text-body" id="allocation-savings-accounts-label">
                            Accounts to aggregate
                          </label>
                          <div className="mt-1" ref={bindField('savings_account_ids')}>
                            <AccountMultiSelect
                              groups={ownAccountGroups}
                              value={selectedSavingsAccountIds}
                              onChange={(ids) => {
                                clearFieldErrors('savings_account_ids')
                                setSelectedSavingsAccountIds(ids.filter((id): id is number => typeof id === 'number'))
                              }}
                              recentIds={recentAccounts.recentIds}
                              pinnedId={user?.main_account_id ?? undefined}
                              dataField="savings_account_ids"
                              label="Accounts to aggregate"
                              labelledBy="allocation-savings-accounts-label"
                              describedBy={fieldProps('savings_account_ids')['aria-describedby']}
                              invalid={Boolean(fieldErrors.savings_account_ids)}
                              emptyText="Choose at least one account"
                              emptyIsPrompt
                            />
                          </div>
                          {renderFieldError('savings_account_ids')}
                        </div>
                      )}
                      {allocationForm.goal_mode === 'transaction_total' && (
                        <p className="text-xs text-muted">
                          {savingsCategory
                            ? `We'll total any transactions categorized as "${savingsCategory.name}".`
                            : 'Tip: add a "Savings" category so we know which transactions to roll up.'}
                        </p>
                      )}
                    </div>
                  )}
              <div>
                <label className="block text-sm font-medium text-body">Name</label>
                <input
                  type="text"
                      value={allocationForm.name}
                      onChange={(e) =>
                        setAllocationForm((prev) => ({
                          ...prev,
                          name: e.target.value,
                        }))
                      }
                  className="mt-1 block w-full border border-line px-3 py-2"
                  required
                  ref={bindField('name')}
                  data-field="name"
                  {...fieldProps('name')}
                />
                {renderFieldError('name')}
              </div>
              
              <div>
                    <label className="block text-sm font-medium text-body">Description</label>
                    <textarea
                      value={allocationForm.description}
                      onChange={(e) =>
                        setAllocationForm((prev) => ({
                          ...prev,
                          description: e.target.value,
                        }))
                      }
                  className="mt-1 block w-full border border-line px-3 py-2"
                      rows={3}
                    />
                  </div>

                  {allocationForm.allocation_type === 'budget' && (
                    <div>
                      <label className="block text-sm font-medium text-body" id="allocation-categories-label">Tracked categories</label>
                      <div ref={bindField('category_ids')}>
                        <CategoryPicker
                          mode="multi"
                          categories={categories}
                          all={categories}
                          value={selectedBudgetCategoryIds}
                          onChange={(ids) => {
                            clearFieldErrors('category_ids')
                            setSelectedBudgetCategoryIds(ids.filter((id): id is number => typeof id === 'number'))
                          }}
                          recentIds={recentCategories.recentIds}
                          dataField="category_ids"
                          labelledBy="allocation-categories-label"
                          describedBy={fieldProps('category_ids')['aria-describedby']}
                        />
                      </div>
                    {renderFieldError('category_ids')}
                    <p className="mt-2 text-xs text-muted">
                      Transactions in these categories will roll into this envelope when they post.
                    </p>
                    <div className="mt-4">
                      <label className="block text-sm font-medium text-body" id="allocation-budget-accounts-label">Accounts</label>
                      <div className="mt-1" ref={bindField('budget_account_ids')}>
                        <AccountMultiSelect
                          groups={ownAccountGroups}
                          value={selectedBudgetAccountIds}
                          onChange={(ids) => {
                            clearFieldErrors('budget_account_ids')
                            setSelectedBudgetAccountIds(ids.filter((id): id is number => typeof id === 'number'))
                          }}
                          recentIds={recentAccounts.recentIds}
                          pinnedId={user?.main_account_id ?? undefined}
                          dataField="budget_account_ids"
                          label="Accounts"
                          labelledBy="allocation-budget-accounts-label"
                          describedBy={fieldProps('budget_account_ids')['aria-describedby']}
                          emptyText="All accounts"
                          unlisted={inactiveBudgetAccountIds.map((id) => ({ id, label: `Inactive account ${id}` }))}
                        />
                      </div>
                      {inactiveBudgetAccountIds.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-2" data-testid="budget-inactive-accounts">
                          {inactiveBudgetAccountIds.map((id) => (
                            <Segment
                              key={id}
                              selected
                              data-account-id={id}
                              onClick={() => setSelectedBudgetAccountIds((ids) => ids.filter((x) => x !== id))}
                              className="px-3 py-1 text-sm"
                            >
                              Inactive account {id}
                              <Icon name="close" />
                            </Segment>
                          ))}
                        </div>
                      )}
                      {renderFieldError('budget_account_ids')}
                    </div>
                    <p className="mt-2 text-xs text-muted" data-testid="budget-history-note">
                      Period history uses this envelope's current categories and accounts.
                    </p>
                    <div className="mt-4 space-y-2">
                      <label className="block text-sm font-medium text-body" id="allocation-cadence-label">Budget cadence</label>
                      <div className="flex flex-wrap gap-2" aria-labelledby="allocation-cadence-label" {...groupProps('period_frequency')}>
                        {budgetCadenceOptions.map((cadence) => {
                          const isSelected = allocationForm.period_frequency === cadence
                          return (
                            <Segment
                              key={cadence}
                              selected={isSelected}
                              data-selected={isSelected ? 'true' : undefined}
                              aria-describedby={fieldProps('period_frequency')['aria-describedby']}
                              onClick={() => handleBudgetCadenceSelect(cadence)}
                              className="px-3 py-1 text-sm"
                            >
                              {formatBudgetCadenceLabel(cadence)}
                            </Segment>
                          )
                        })}
                      </div>
                      {renderFieldError('period_frequency')}
                      <p className="text-xs text-muted">
                        Choose how often this envelope resets so we can bucket transactions correctly.
                      </p>
                    </div>
                    <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div>
                        <label className="block text-sm font-medium text-body">Period start</label>
                        <input
                          type="date"
                          value={allocationForm.period_start ?? ''}
                          onChange={(e) => handleBudgetPeriodStartChange(e.target.value)}
                  className="mt-1 block w-full border border-line px-3 py-2"
                  required
                          ref={bindField('period_start')}
                          data-field="period_start"
                          {...fieldProps('period_start')}
                        />
                        {renderFieldError('period_start')}
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-body">Period end (optional)</label>
                        <input
                          type="date"
                          value={allocationForm.period_end ?? ''}
                          onChange={(e) =>
                            setAllocationForm((prev) => ({
                              ...prev,
                              period_end: e.target.value || undefined,
                            }))
                          }
                          className="mt-1 block w-full border border-line px-3 py-2"
                          ref={bindField('period_end')}
                          data-field="period_end"
                          {...fieldProps('period_end')}
                        />
                        {renderFieldError('period_end')}
                      </div>
                    </div>
                    </div>
                  )}
              
                  {allocationForm.allocation_type === 'savings' && editingAllocation && (
                    <div data-testid="savings-current-progress">
                      <p className="block text-sm font-medium text-body">Current progress</p>
                      <p className="mt-1 text-lg font-semibold text-ink">{formatSigned(editingAllocation.current_amount, editingAllocation.currency)}</p>
                      {editingAllocation.current_amount_source && (
                        <p className="text-xs text-muted">{editingAllocation.current_amount_source}</p>
                      )}
                      {excludedCurrenciesNote(editingAllocation) && (
                        <p className="text-xs text-warn" data-testid="savings-excluded-note">
                          {excludedCurrenciesNote(editingAllocation)}
                        </p>
                      )}
                    </div>
                  )}

                  {allocationForm.allocation_type === 'savings' && (
                    <div>
                      <label className="block text-sm font-medium text-body" htmlFor="allocation-currency">Currency</label>
                      <select
                        id="allocation-currency"
                        value={savingsCurrency}
                        onChange={(e) =>
                          setAllocationForm((prev) => ({ ...prev, currency: e.target.value as CurrencyCode }))
                        }
                        className="mt-1 block w-full border border-line px-3 py-2"
                        data-field="currency"
                      >
                        {CURRENCY_OPTIONS.map((c) => (
                          <option key={c} value={c}>{c} ({getCurrencySymbol(c)})</option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                      <label className="block text-sm font-medium text-body">
                        {allocationForm.allocation_type === 'budget'
                          ? 'Spending limit (optional)'
                          : 'Target amount (optional)'}
                      </label>
                <div className="relative">
                {allocationForm.allocation_type === 'savings' && (
                  <span className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-muted sm:text-sm" data-testid="target-amount-symbol">
                    {getCurrencySymbol(savingsCurrency)}
                  </span>
                )}
                <input
                  type="number"
                  step="0.01"
                  min="0"
                        value={allocationForm.target_amount ?? ''}
                        onChange={(e) =>
                          setAllocationForm((prev) => ({
                            ...prev,
                            // A budget keeps a typed 0 (a limit of nothing); only an empty field means no limit.
                            target_amount:
                              prev.allocation_type === 'budget'
                                ? e.target.value === '' || Number.isNaN(parseFloat(e.target.value))
                                  ? undefined
                                  : parseFloat(e.target.value)
                                : parseFloat(e.target.value) || undefined,
                          }))
                        }
                  className={`mt-1 block w-full border border-line px-3 py-2${allocationForm.allocation_type === 'savings' ? ' pl-9' : ''}`}
                        ref={bindField('target_amount')}
                        data-field="target_amount"
                        {...fieldProps('target_amount')}
                      />
                </div>
                      {renderFieldError('target_amount')}
                      {allocationForm.allocation_type === 'budget' ? (
                        <p className="mt-1 text-xs text-muted">
                          The maximum amount available for this envelope before it resets. Leave it empty for no limit.
                        </p>
                      ) : (
                        <p className="mt-1 text-xs text-muted">
                          Optional goal amount you'd like to reach.
                        </p>
                      )}
                    </div>
              </div>

                  {allocationForm.allocation_type === 'budget' && (
                    <div className="flex items-center justify-between gap-4 border border-line px-4 py-3">
                      <div>
                        <p className="text-sm font-medium text-body" id="allocation-carry-label">Carry over to next period</p>
                        <p className="text-xs text-muted" id="allocation-carry-help" data-testid="carry-help">
                          Leftover adds to next period; overspending is taken from it. Starts this period.
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={carrySwitchOn}
                        aria-label="Carry over to next period"
                        aria-describedby="allocation-carry-help"
                        disabled={!budgetHasLimit}
                        onClick={() => setAllocationForm((prev) => ({ ...prev, carry_over: !prev.carry_over }))}
                        className={withSelection(carrySwitchOn, 'relative inline-flex h-6 w-11 shrink-0 items-center border border-line-strong disabled:opacity-50')}
                        data-testid="carry-over-switch"
                      >
                        <span
                          className={`inline-block h-4 w-4 transform transition-transform duration-fast ${ carrySwitchOn ? 'translate-x-5 bg-accent' : 'translate-x-1 bg-line-strong' }`}
                        />
                      </button>
                    </div>
                  )}
              
                  {allocationForm.allocation_type !== 'budget' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                        <label className="block text-sm font-medium text-body">
                          Monthly target (optional)
                        </label>
                <div className="relative">
                  <span className="pointer-events-none absolute inset-y-0 left-0 flex items-center pl-3 text-muted sm:text-sm" data-testid="monthly-target-symbol">
                    {getCurrencySymbol(savingsCurrency)}
                  </span>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                          value={allocationForm.monthly_target ?? ''}
                          onChange={(e) =>
                            setAllocationForm((prev) => ({
                              ...prev,
                              monthly_target: parseFloat(e.target.value) || undefined,
                            }))
                          }
                  className="mt-1 block w-full border border-line px-3 py-2 pl-9"
                  ref={bindField('monthly_target')}
                  data-field="monthly_target"
                  {...fieldProps('monthly_target')}
                />
                </div>
                {renderFieldError('monthly_target')}
                <p className="mt-1 text-xs text-muted">
                  Optional amount you'd like to set aside each month.
                </p>
              </div>
              <div>
                        <label className="block text-sm font-medium text-body">
                          Target date
                        </label>
                <input
                  type="date"
                          value={allocationForm.target_date ?? ''}
                          onChange={(e) =>
                            setAllocationForm((prev) => ({
                              ...prev,
                              target_date: e.target.value || undefined,
                            }))
                          }
                  className="mt-1 block w-full border border-line px-3 py-2"
                  ref={bindField('target_date')}
                  data-field="target_date"
                  {...fieldProps('target_date')}
                />
                {renderFieldError('target_date')}
              </div>
                    </div>
                  )}
              
                  <div className="flex items-center justify-between border border-line px-4 py-3">
              <div>
                      <p className="text-sm font-medium text-body">Allocation status</p>
                      <p className="text-xs text-muted">
                        Pause allocations to hide them from planning without losing history.
                      </p>
              </div>
                    <button
                      type="button"
                      onClick={() =>
                        setAllocationForm((prev) => ({
                          ...prev,
                          is_active: !prev.is_active,
                        }))
                      }
                      className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-sm font-semibold transition-colors duration-200 ${ allocationForm.is_active ? 'text-ink hover:bg-sunken' : 'bg-sunken text-body hover:bg-sunken' }`}
                    >
                      <Icon name={allocationForm.is_active ? 'pause' : 'play'} />
                      <span>{allocationForm.is_active ? 'Active' : 'Paused'}</span>
                    </button>
                  </div>
                </>

              {formError && (
                <p className="text-sm text-danger" role="alert" data-testid="allocation-form-error">
                  {formError}
                </p>
              )}

              <div className="flex flex-col sm:flex-row gap-3 pt-2">
                <Button
                  variant="primary"
                  type="submit"
                  className="flex-1 min-h-10 py-1.5 px-4 text-base"
                >
                  {submitButtonLabel}
                </Button>
                <Button
                  variant="quiet"
                  onClick={closeModal}
                  className="flex-1 min-h-10 py-1.5 px-4 text-base"
                >
                  Cancel
                </Button>
              </div>
            </form>
            {/* The account pickers' lists open here (STU-820), over the dialog rather than under it. */}
            <div ref={formOverlayHost.hostRef} className="contents" data-overlay-host="" />
            </OverlayHostContext.Provider>
          </div>
          </div>
        </div>
      )}

      {historyFor && (
        <BudgetEnvelopeDetail
          key={historyFor.id}
          allocation={historyFor}
          refresh={refreshEnvelope}
          restoreFocus={() => document.querySelector<HTMLElement>(`article[data-allocation-id="${historyFor.id}"]`)}
          onClose={() => setHistoryFor(null)}
        />
      )}

      {reviewFor && (
        <InstallmentReviewDialog
          key={reviewFor.entryId}
          entryId={reviewFor.entryId}
          name={reviewFor.name}
          onClose={() => setReviewFor(null)}
          onReviewed={() => void loadBudgetEntriesRef.current()}
        />
      )}

      {markPaidFor && (
        <MarkPaidDialog
          entryId={markPaidFor.entry.id}
          name={markPaidFor.entry.name}
          occurrenceDate={markPaidFor.entry.next_occurrence.slice(0, 10)}
          entry={markPaidFor.entry}
          action={markPaidFor.action}
          onClose={() => setMarkPaidFor(null)}
          onPaid={() => void loadBudgetEntriesRef.current()}
        />
      )}

      {recurringModal && (
        <RecurringEntryFormModal
          key={recurringModal.entry?.id ?? 'new'}
          entry={recurringModal.entry}
          accounts={accounts}
          categories={categories}
          budgetEnvelopes={budgetEnvelopes}
          onClose={() => setRecurringModal(null)}
          onSaved={handleBudgetEntrySaved}
          onStale={() => void loadBudgetEntriesRef.current()}
          onDeleted={handleBudgetEntryDeleted}
        />
      )}
    </div>
  )
}

