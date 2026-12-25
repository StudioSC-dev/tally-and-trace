import { useNavigate, useRouterState } from '@tanstack/react-router'
import { useAddress } from '../hooks/useAddress'
import { useAfterSaves, usePageReads } from '../hooks/useAfterSaves'
import {
  useLazyGetAllocationsQuery,
  useLazyGetAllocationQuery,
  useGetAccountsQuery,
  useGetCategoriesQuery,
  useGetRankedAllocationsQuery,
  useCreateAllocationMutation,
  useUpdateAllocationMutation,
  useDeleteAllocationMutation,
} from '../store/api'
import type { Allocation, BudgetEntry, Account, Category, WishlistItem } from '../store/api'
import { categoryOptionLabel, toWireWallTime, isLimited, fieldErrorProps, withoutError } from '@tally-trace/shared'
import type { FieldErrors } from '@tally-trace/shared'
import { accountPickerGroups, parseAllocationsTab } from '@tally-trace/shared'
import type { AllocationsTab } from '@tally-trace/shared'
import { useState, useEffect, useId, useMemo, useRef, useCallback } from 'react'
import { useAuth } from '../contexts/AuthContext'
import { useCurrency } from '../hooks/useCurrency'
import { useConfirm } from '../hooks/useConfirm'
import { CategoryPicker } from '../components/GroupedPicker'
import { AccountMultiSelect } from '../components/AccountMultiSelect'
import { AccountSelect } from '../components/AccountSelect'
import { Dialog } from '../components/Dialog'
import { onDialogOpened } from '../components/openDialogs'
import { useRecentPicks } from '../hooks/useRecentPicks'
import { PageReads } from '../hooks/useFirstRead'
import { useRequestGeneration } from '../hooks/useRequestGeneration'
import { BudgetFigures } from '../components/BudgetFigures'
import { budgetLimit } from '../utils/budgetFigures'
import { BudgetEnvelopeDetail } from '../components/BudgetEnvelopeDetail'
import { formatSigned } from '../utils/amount'
import { CURRENCY_CONFIGS, getCurrencySymbol } from '../utils/currency'
import type { CurrencyCode } from '../utils/currency'
import { WishlistPanel } from '../components/plans/WishlistTab'
import { RecurringTab } from '../components/plans/RecurringTab'
import type { RecurringForm } from '../components/plans/RecurringTab'
import { PageHeader } from '../components/PageHeader'
import { SectionIntro } from '../components/SectionIntro'
import { EmptyState } from '../components/EmptyState'
import { LoadFailed, Outline, RefreshNotice } from '../components/Kept'
import { useKept } from '../hooks/useKept'
import { currentSessionGeneration } from '../store/baseQuery'
import { recall, refuse, remember, viewKey } from '../store/visitCache'
import { RankedGoals } from '../components/RankedGoals'
import { apiErrorMessage, isRefusal } from '../utils/apiError'
import { startOfDay } from '../utils/startOfDay'
import { SkeletonRows } from '../components/Loading'
import { Segment } from '../components/SegmentedControl'
import { Switch } from '../components/Switch'
import { Button } from '../components/Button'
import { Icon } from '../components/Icon'
import { readAllocations } from '../addresses/allocations'
import { useSaving } from '../hooks/useSaving'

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
const ADD_LABEL: Record<AllocationsTab, string> = {
  subscriptions: 'Add recurring entry',
  budgets: 'Add budget',
  savings: 'Add savings goal',
  wishlist: 'Add wishlist item',
}

/** What each tab's `SectionIntro` says under its heading (Wishlist's lives in `WishlistPanel`). */
const INTRO = {
  budgets: 'Monthly spending limits by category.',
  savings: 'Long-term goals and rainy-day funds.',
}

/** The rows of the envelope list that were on screen, as they were answered. */
interface AllocationPage {
  items: Allocation[]
  total: number
  hasMore: boolean
}
const ALLOCATIONS_KEY = viewKey('allocations/page')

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
  const [recurringModal, setRecurringModal] = useState<RecurringForm | null>(null)
  const [isActionModalOpen, setIsActionModalOpen] = useState(false)
  const [actionAllocation, setActionAllocation] = useState<Allocation | null>(null)
  // `?tab=recurring` (or the older `subscriptions`) opens the recurring tab; its internal id stays `subscriptions`.
  const [choices, choose] = useAddress('/allocations', readAllocations)
  const activeTab: AllocationsTab = parseAllocationsTab(choices.tab) ?? 'subscriptions'
  const setActiveTab = useCallback((tab: AllocationsTab) => choose({ tab: tab === 'subscriptions' ? undefined : tab }), [choose])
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
  const formSave = useSaving(isCreateModalOpen)
  const fieldRefs = useRef<Partial<Record<AllocationFieldKey, HTMLElement | null>>>({})
  const actionsTitleId = useId()
  const formTitleId = useId()
  // The controls the browser flagged invalid in one submit attempt, in tree order.
  const invalidTargets = useRef<HTMLElement[]>([])

  // Which reads this visit to the page has made, across its tabs.
  const [pageReads] = useState(() => new Set<string>())
  const [triggerAllocations] = useLazyGetAllocationsQuery()
  const beginAllocationsRequest = useRequestGeneration()
  const readEnvelopes = usePageReads()
  // The page's reads refresh on every return, with this visit's last figures on screen meanwhile (STU-970).
  const accountsArgs = { is_active: true, limit: 100 }
  const accountsView = useKept(
    viewKey('accounts', accountsArgs),
    useGetAccountsQuery(accountsArgs, { skip: !isAuthenticated, refetchOnMountOrArgChange: true }),
  )
  const accountsData = accountsView.data
  const accountsLoaded = accountsData !== undefined
  const accountsFailed = accountsView.phase === 'error' || accountsView.refused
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
  // Every account they see is one they can only read: no recurring entry could be saved, so its Add isn't offered.
  const onlyReads = accounts.length > 0 && !canCreateRecurring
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
  // The rows this visit last showed, on screen while the reload below is out.
  const [keptPage] = useState(() => recall<AllocationPage>(ALLOCATIONS_KEY))
  const [allocationItems, setAllocationItems] = useState<Allocation[]>(() => keptPage?.items ?? [])
  const [totalAllocations, setTotalAllocations] = useState(() => keptPage?.total ?? 0)
  const [hasMoreAllocations, setHasMoreAllocations] = useState(() => keptPage?.hasMore ?? true)
  // The rows on screen as they stand now: how many a reload asks for, and where the next page starts. Every change of the
  // rows goes through `changeRows`, so a reload that is out or has failed leaves both right.
  const rowsRef = useRef(allocationItems)
  const changeRows = useCallback((change: (rows: Allocation[]) => Allocation[]) => {
    rowsRef.current = change(rowsRef.current)
    setAllocationItems(rowsRef.current)
  }, [])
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
  // `keepRows`: a reset that asks for as many rows as are on screen, so the page keeps its length and place.
  const loadAllocations = useCallback(
    async (reset = false, keepRows = false, save?: number) => {
      if (!isAuthenticated) {
        return
      }

      // A reset starts a new generation; a load-more joins it, and is dropped if a
      // reset begins before it lands.
      const isCurrent = beginAllocationsRequest(reset)
      const rows = keepRows ? Math.min(Math.max(limit, rowsRef.current.length), 1000) : limit
      // The ranked goals have their own section; the paged list holds the rest, so its pages and totals add up.
      const params = {
        ranked: false,
        limit: rows,
        offset: reset ? 0 : rowsRef.current.length,
      }

      const startedIn = currentSessionGeneration()
      try {
        if (reset) {
          setIsResetting(true)
          setIsFetchingMore(false)
        } else {
          setIsFetchingMore(true)
        }
        setLoadMoreError(false)

        const result = await readEnvelopes((afterSave) => triggerAllocations({ ...params, afterSave }).unwrap(), save)
        if (!isCurrent()) return
        changeRows((shown) => (reset ? result.items : [...shown, ...result.items]))
        setTotalAllocations(result.total)
        setHasMoreAllocations(result.has_more)
        remember<AllocationPage>(ALLOCATIONS_KEY, { items: rowsRef.current, total: result.total, hasMore: result.has_more }, startedIn)
        if (reset) setLoadError(false)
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
            changeRows(() => [])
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
    [triggerAllocations, readEnvelopes, isAuthenticated, beginAllocationsRequest, changeRows]
  )

  useEffect(() => {
    if (authLoading || !isAuthenticated) {
      return
    }
    loadAllocations(true, true)
  }, [authLoading, isAuthenticated, loadAllocations])

  useAfterSaves((save) => {
    void loadAllocations(true, true, save)
  })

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

  // Asked for by another page's button (Forecast's). It waits for the accounts, also past a read that failed, and is
  // cleared as the form opens, so Back and a reload don't open it again.
  const askedForRecurring = useRouterState({ select: ({ location }) => location.pathname === '/allocations' && location.state.addRecurring === true })
  const forgetAsked = useCallback(
    () => void navigate({ to: '/allocations', search: true, state: (state) => ({ ...state, addRecurring: undefined }), replace: true, resetScroll: false }),
    [navigate]
  )
  useEffect(() => {
    if (!askedForRecurring || !accountsLoaded) return
    if (canCreateRecurring) openCreateModal()
    forgetAsked()
  }, [askedForRecurring, accountsLoaded, canCreateRecurring, openCreateModal, forgetAsked])
  // Whatever the reader opens by hand while it waits takes its place. A change of section drops it by itself, as
  // the move starts a history state of its own.
  useEffect(() => (askedForRecurring && !accountsLoaded ? onDialogOpened(forgetAsked) : undefined), [askedForRecurring, accountsLoaded, forgetAsked])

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

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    void formSave.save(saveAllocation)
  }

  const saveAllocation = async () => {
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
      setFormError(apiErrorMessage(error) || 'Could not save this allocation. Please try again.')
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
        changeRows((shown) => shown.map((item) => (item.id === id ? fresh : item)))
        setActionAllocation((prev) => (prev && prev.id === id ? fresh : prev))
      }
      return fresh
    },
    [triggerAllocation, changeRows]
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
      changeRows((shown) => shown.map((item) => (item.id === allocation.id ? updatedAllocation : item)))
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
                        className="inline-flex items-center gap-1 rounded px-2 py-1 text-warn"
                      >
                        {categoryOptionLabel(category, categories)}
                      </span>
                    ))}
                </div>
                )}
                {isBudget && (
                  <div className="mt-2 flex flex-wrap gap-2 text-xs text-body">
                    {budgetCadenceLabel && (
                      <span className="inline-flex items-center gap-1 rounded bg-sunken px-2 py-1">
                        Cadence: {budgetCadenceLabel}
                      </span>
                    )}
                    {budgetPeriodStartLabel && (
                      <span className="inline-flex items-center gap-1 rounded bg-sunken px-2 py-1">
                        Starts {budgetPeriodStartLabel}
                      </span>
                    )}
                    {budgetPeriodEndLabel && (
                      <span className="inline-flex items-center gap-1 rounded bg-sunken px-2 py-1">
                        Ends {budgetPeriodEndLabel}
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1 rounded bg-sunken px-2 py-1" data-testid="card-accounts">
                      Accounts: {budgetScope}
                    </span>
                    {allocation.carry_over_from != null && (
                      <span className="inline-flex items-center gap-1 rounded bg-sunken px-2 py-1" data-testid="card-carry-chip">
                        Carry over on
                      </span>
                    )}
                  </div>
                )}
                {allocation.allocation_type === 'savings' && goalMode && (
                  <div className="mt-2 flex flex-wrap gap-2 text-xs text-ink">
                    <span className="inline-flex items-center gap-1 rounded px-2 py-1">
                      Goal Mode: {goalMode === 'target_balance'
                        ? 'Target Balance'
                        : goalMode === 'multi_account'
                        ? 'Combined Accounts'
                        : 'Savings Transactions'}
                    </span>
                    {goalMode === 'multi_account' && linkedAccounts.length > 0 && (
                      <span className="inline-flex items-center gap-1 rounded px-2 py-1 text-ink">
                        {linkedAccounts.join(', ')}
                      </span>
                    )}
                    {goalMode === 'transaction_total' && savingsCategoryName && (
                      <span className="inline-flex items-center gap-1 rounded px-2 py-1 text-ink">
                        Savings category: {savingsCategoryName}
                      </span>
                    )}
                  </div>
                )}
              </div>
              <span
                className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium ${ allocation.is_active ? 'text-ink' : 'bg-sunken text-body' } md:hidden`}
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
              className={`hidden md:inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium ${ allocation.is_active ? 'text-ink' : 'bg-sunken text-body' }`}
            >
              {allocation.is_active ? 'Active' : 'Paused'}
            </span>
                    </div>
        </div>
      </article>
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
            onClick={() => void loadAllocations(true, true)}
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
      <PageHeader title="Plans">
        {!(activeTab === 'subscriptions' && onlyReads) && (
          <Button
            variant="primary"
            onClick={activeTab === 'wishlist' ? () => setWishlistCreateOpen(true) : openCreateModal}
            // The longest label's width on a phone, so the button reads the same on every tab.
            className="w-40 sm:w-auto justify-center"
          >
            {ADD_LABEL[activeTab]}
          </Button>
        )}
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

      {activeTab === 'budgets' && <SectionIntro title="Budget envelopes" description={INTRO.budgets} />}
      {activeTab === 'savings' && <SectionIntro title="Savings & investment targets" description={INTRO.savings} />}

      {/* The form asked for can't open without the accounts, so the page says why and offers to read them again, above
          the due list, where it is seen. */}
      {askedForRecurring && !accountsLoaded && (accountsView.failed || accountsView.refused) && (
        <LoadFailed message="Couldn't load your accounts" onRetry={accountsView.retry} retrying={accountsView.retrying} stays testId="recurring-accounts-failed" />
      )}

      <RecurringTab
        active={activeTab === 'subscriptions'}
        choices={choices}
        choose={choose}
        accounts={accounts}
        accountsById={accountsById}
        accountsLoaded={accountsLoaded}
        accountsSettled={accountsSettled}
        categories={categories}
        categoriesById={categoriesById}
        allocationsById={allocationsById}
        budgetEnvelopes={budgetEnvelopes}
        recurringModal={recurringModal}
        setRecurringModal={setRecurringModal}
        openRecurringModal={openRecurringModal}
        openCreateModal={openCreateModal}
        canCreateRecurring={canCreateRecurring}
      >
        <RefreshNotice of={[accountsView, categoriesView]} />
      </RecurringTab>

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
        <Dialog onClose={closeActionModal} closesOutside aria-labelledby={actionsTitleId} width="max-w-2xl" className="dialog-pad">
            <div className="flex items-start justify-between gap-4">
                <div>
                <h2 id={actionsTitleId} className="text-xl font-semibold text-ink">{actionAllocation.name}</h2>
                <p className="text-sm text-muted">{actionAllocationTypeLabel}</p>
                {!actionAllocationIsBudget && actionAllocationAccount && (
                  <p className="text-sm text-muted">{actionAllocationAccount.name}</p>
                )}
                {actionAllocationIsBudget && actionAllocationCategories.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2 text-xs">
                    {actionAllocationCategories.map((category) => (
                      <span
                        key={category.id}
                        className="inline-flex items-center gap-1 rounded px-2 py-1 text-warn"
                      >
                        {categoryOptionLabel(category, categories)}
                      </span>
                    ))}
                </div>
                )}
                {actionAllocationIsBudget && (
                  <div className="mt-2 flex flex-wrap gap-2 text-xs text-body">
                    {actionBudgetCadenceLabel && (
                      <span className="inline-flex items-center gap-1 rounded bg-sunken px-2 py-1">
                        Cadence: {actionBudgetCadenceLabel}
                      </span>
                    )}
                    {actionBudgetPeriodStartLabel && (
                      <span className="inline-flex items-center gap-1 rounded bg-sunken px-2 py-1">
                        Starts {actionBudgetPeriodStartLabel}
                      </span>
                    )}
                    {actionBudgetPeriodEndLabel && (
                      <span className="inline-flex items-center gap-1 rounded bg-sunken px-2 py-1">
                        Ends {actionBudgetPeriodEndLabel}
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1 rounded bg-sunken px-2 py-1" data-testid="snapshot-accounts">
                      Accounts: {budgetAccountLabel(actionAllocation)}
                    </span>
                    {actionAllocation.carry_over_from != null && (
                      <span className="inline-flex items-center gap-1 rounded bg-sunken px-2 py-1" data-testid="snapshot-carry-chip">
                        Carry over on
                      </span>
                    )}
                  </div>
                )}
              </div>
                  <button
                onClick={closeActionModal}
                className="tap-target text-muted hover:text-body transition-colors duration-200"
                aria-label="Close allocation actions modal"
                  >
                <Icon name="close" />
                  </button>
                </div>
                
            <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="rounded border border-line p-4">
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

              <div className="rounded border border-line p-4">
                <h3 className="text-sm font-semibold text-body">Details</h3>
                {actionAllocation.monthly_target != null && !actionAllocationIsBudget && (
                  <p className="mt-2 text-sm text-muted">Monthly target {formatSigned(actionAllocation.monthly_target, actionAllocation.currency)}</p>
                )}
                {actionAllocation.target_date && !actionAllocationIsBudget && (
                  <p className="mt-1 text-sm text-muted">Target date {new Date(actionAllocation.target_date).toLocaleDateString()}</p>
                )}
                <p
                  className={`mt-2 inline-flex items-center gap-2 rounded px-3 py-1 text-sm font-medium ${ actionAllocation.is_active ? 'text-ink' : 'bg-sunken text-body' }`}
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
        </Dialog>
      )}

      {/* Create/Edit Modal */}
      {isCreateModalOpen && (
        <Dialog
          onClose={closeModal}
          values={[allocationForm, selectedBudgetCategoryIds, selectedBudgetAccountIds, selectedSavingsAccountIds]}
          aria-labelledby={formTitleId}
          width="max-w-2xl"
          className="dialog-pad"
        >
            <div className="flex items-start justify-between mb-4">
              <div className="space-y-1">
                <h2 id={formTitleId} className="text-xl font-semibold text-ink">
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
                className="tap-target text-muted hover:text-body transition-colors duration-200"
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
                                className="rounded border px-3 py-2 text-left text-sm transition"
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
                    <div className="flex items-center justify-between gap-4 rounded border border-line px-4 py-3">
                      <div>
                        <p className="text-sm font-medium text-body" id="allocation-carry-label">Carry over to next period</p>
                        <p className="text-xs text-muted" id="allocation-carry-help" data-testid="carry-help">
                          Leftover adds to next period; overspending is taken from it. Starts this period.
                        </p>
                      </div>
                      <Switch
                        on={carrySwitchOn}
                        onToggle={() => setAllocationForm((prev) => ({ ...prev, carry_over: !prev.carry_over }))}
                        disabled={!budgetHasLimit}
                        aria-label="Carry over to next period"
                        aria-describedby="allocation-carry-help"
                        data-testid="carry-over-switch"
                      />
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
              
                  <div className="flex items-center justify-between rounded border border-line px-4 py-3">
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
                      className={`tap-target inline-flex items-center gap-2 rounded px-3 py-1 pointer-coarse:shrink-0 text-sm font-semibold transition-colors duration-200 ${ allocationForm.is_active ? 'text-ink hover:bg-sunken' : 'bg-sunken text-body hover:bg-sunken' }`}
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
                  pending={formSave.saving}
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
        </Dialog>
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
    </div>
  )
}

