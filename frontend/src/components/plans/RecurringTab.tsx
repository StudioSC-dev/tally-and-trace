import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import type { ReactNode } from 'react'
import { useAfterSaves, usePageReads } from '../../hooks/useAfterSaves'
import {
  useLazyGetBudgetEntriesQuery,
  useGetCardCreditsQuery,
  useSetInstallmentAutoPostMutation,
  useArchiveBudgetEntryMutation,
  useUnarchiveBudgetEntryMutation,
} from '../../store/api'
import type {
  Allocation,
  BudgetEntry,
  FullBudgetEntry,
  LimitedBudgetEntry,
  SharedFullBudgetEntry,
  Account,
  Category,
} from '../../store/api'
import {
  entryCalendarDate,
  formatEntryDate,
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
  recurringActionsFor,
  settlementLabel,
  hasCreditLimit,
} from '@tally-trace/shared'
import type { CardCredit, KindGroup, KindGroupKey, RecurringAction, RecurringSectionView, RecurringSortKey, RecurringStatusFilter } from '@tally-trace/shared'
import { accountPickerGroups, manilaToday, matchesRecurringSearch } from '@tally-trace/shared'
import type { PickerGroup } from '@tally-trace/shared'
import { useAuth } from '../../contexts/AuthContext'
import { AccountSelect } from '../AccountSelect'
import { useDeleteRecurringEntry } from '../../hooks/useDeleteRecurringEntry'
import { useManilaDay } from '../../hooks/useManilaDay'
import { useLatestRef, useRequestGeneration } from '../../hooks/useRequestGeneration'
import { amountClass, formatAmount } from '../../utils/amount'
import type { AmountKind } from '../../utils/amount'
import { formatCadenceLabel, formatScheduleLabel } from '../../utils/recurringEntry'
import { createdByLabel, foldFacts, isSharedAccount, viewerDisplayName } from '../../utils/createdBy'
import { RecurringEntryFormModal } from '../RecurringEntryFormModal'
import { EntryCreditWarningRow, KindCreditLines } from '../AllocationsCredit'
import type { KindCreditState } from '../AllocationsCredit'
import { ListSheet } from '../ListSheet'
import { SectionIntro } from '../SectionIntro'
import { EmptyState } from '../EmptyState'
import { Row } from '../Row'
import { TagFilter } from '../TagFilter'
import { useKept } from '../../hooks/useKept'
import { currentSessionGeneration } from '../../store/baseQuery'
import { recall, refuse, remember, viewKey } from '../../store/visitCache'
import { MarkPaidDialog } from '../MarkPaidDialog'
import { InstallmentReviewDialog } from '../InstallmentReviewDialog'
import { useToast } from '../../hooks/useToast'
import { apiErrorMessage, isRefusal } from '../../utils/apiError'
import { SkeletonRows } from '../Loading'
import { SegmentedControl } from '../SegmentedControl'
import { Pager } from '../Pager'
import { Button } from '../Button'
import { StatusText } from '../StatusText'
import type { StatusTone } from '../StatusText'
import type { AllocationsSearch } from '../../addresses/allocations'
import { PlansDue } from './PlansDue'
import { startOfDay } from '../../utils/startOfDay'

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

const recurringViewKey = (tag: number | undefined, day: string): string => viewKey('allocations/recurring', { tag: tag ?? null, day })

/** What the recurring entry form is open on. */
export interface RecurringForm {
  entry: FullBudgetEntry | SharedFullBudgetEntry | null
}

interface Props {
  /** Recurring is the open tab. The tab stays mounted under the others, so its sections keep their sort and page. */
  active: boolean
  choices: AllocationsSearch
  choose: (patch: Partial<AllocationsSearch>) => void
  accounts: Account[]
  accountsById: ReadonlyMap<number, Account>
  accountsLoaded: boolean
  /** The accounts have loaded or failed: an empty state waits for them. */
  accountsSettled: boolean
  categories: Category[]
  categoriesById: ReadonlyMap<number, Category>
  allocationsById: ReadonlyMap<number, Allocation>
  budgetEnvelopes: Allocation[]
  /** The recurring entry form, which the page's header button opens too: null when closed, else the entry it edits (null to add one). */
  recurringModal: RecurringForm | null
  setRecurringModal: (form: RecurringForm | null) => void
  openRecurringModal: (entry?: BudgetEntry) => void
  openCreateModal: () => void
  /** An account they see takes entries, so one can be added. */
  canCreateRecurring: boolean
  /** Shown between the toolbar and the sections, on every tab. */
  children: ReactNode
}

/** Plans' Recurring tab: what is due, then the entries by kind, with their search, filters and dialogs. */
export function RecurringTab({
  active,
  choices,
  choose,
  accounts,
  accountsById,
  accountsLoaded,
  accountsSettled,
  categories,
  categoriesById,
  allocationsById,
  budgetEnvelopes,
  recurringModal,
  setRecurringModal,
  openRecurringModal,
  openCreateModal,
  canCreateRecurring,
  children,
}: Props) {
  const { isAuthenticated, isLoading: authLoading, user } = useAuth()
  const [reviewFor, setReviewFor] = useState<{ entryId: number; name: string } | null>(null)
  const [turningOffId, setTurningOffId] = useState<number | null>(null)
  // The entries whose Archive or Unarchive is in flight; each finishes on its own.
  const [archivingIds, setArchivingIds] = useState<ReadonlySet<number>>(() => new Set())
  const [markPaidFor, setMarkPaidFor] = useState<{ entry: FullBudgetEntry | SharedFullBudgetEntry; action: RecurringAction } | null>(null)
  const recurringSearch = choices.q ?? ''
  const [triggerBudgetEntries] = useLazyGetBudgetEntriesQuery()
  const [setAutoPost] = useSetInstallmentAutoPostMutation()
  const [archiveEntry] = useArchiveBudgetEntryMutation()
  const [unarchiveEntry] = useUnarchiveBudgetEntryMutation()
  const showToast = useToast()
  const beginBudgetEntriesRequest = useRequestGeneration()
  const readEntries = usePageReads()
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
  const deleteRecurringEntry = useDeleteRecurringEntry()
  // The server fills this only for cards the caller owns or administers that have a limit.
  const creditByCard = useMemo(() => {
    const map = new Map<number, CardCredit>()
    creditData?.items.forEach((credit) => map.set(credit.account_id, credit))
    return map
  }, [creditData])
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
  // The loader runs only while Recurring is the open tab; the ref lets a refresh a dialog asks for later see that.
  const recurringOpenRef = useRef(active)
  // The lazy query stays subscribed to its last page (and refetches it when an entry changes elsewhere), so the
  // loader keeps that request to end the subscription when Recurring closes.
  const budgetEntriesRequestRef = useRef<{ unsubscribe: () => void } | null>(null)
  const endBudgetEntriesSubscription = useCallback(() => {
    budgetEntriesRequestRef.current?.unsubscribe()
    budgetEntriesRequestRef.current = null
  }, [])
  useEffect(() => {
    recurringOpenRef.current = active
  }, [active])

  // Pages through `GET budget-entries/` by `after_id`, from the first request, so an entry that is deleted or moves
  // between two requests cannot make the next one skip another. The list is replaced only once every page has come.
  // `dayChanged`: the reload after Manila midnight, asked under its own cache key so it cannot join an earlier request.
  const loadBudgetEntries = useCallback(async (dayChanged = false, save?: number) => {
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
        const params = { limit: RECURRING_FETCH_LIMIT, after_id: afterId, ...(dayChanged ? { manilaDay: manilaToday() } : {}), ...tagParam }
        const page = await readEntries((afterSave) => {
          const request = triggerBudgetEntries({ ...params, afterSave })
          budgetEntriesRequestRef.current = request
          return request.unwrap()
        }, save)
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
  }, [isAuthenticated, triggerBudgetEntries, readEntries, beginBudgetEntriesRequest, selectedTag])
  const loadBudgetEntriesRef = useLatestRef(loadBudgetEntries)
  useAfterSaves((save) => {
    void loadBudgetEntries(false, save)
  })

  useEffect(() => {
    if (authLoading || !isAuthenticated) {
      return
    }
    if (!active) {
      // Leaving Recurring ends a load in flight: it asks for no further page and sets nothing.
      beginBudgetEntriesRequest(true)
      endBudgetEntriesSubscription()
      return
    }
    recurringOpenRef.current = true
    loadBudgetEntries()
  }, [authLoading, isAuthenticated, loadBudgetEntries, active, beginBudgetEntriesRequest, endBudgetEntriesSubscription])

  // Leaving the Allocations route ends the load too, and the subscription with it.
  useEffect(
    () => () => {
      beginBudgetEntriesRequest(true)
      endBudgetEntriesSubscription()
    },
    [beginBudgetEntriesRequest, endBudgetEntriesSubscription]
  )

  // After a recurring entry is deleted, from its card or its form: close the form and
  // reload the list, so the card goes at once.
  const handleBudgetEntryDeleted = useCallback(async () => {
    setRecurringModal(null)
    await loadBudgetEntriesRef.current()
  }, [loadBudgetEntriesRef, setRecurringModal])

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
  }, [loadBudgetEntriesRef, setRecurringModal])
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
              className="tap-target text-sm text-danger hover:underline pointer-coarse:-my-3"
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
        className={canEdit ? 'hover:bg-sunken cursor-pointer' : ''}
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
        // On a phone "Due in 3 days" and "Not reviewed" are never cut, so beside a button and a long amount they take a line of their own.
        wideMeta={actions.length > 0 && (dueIndicator(entry) !== null || showAutoPost)}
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
                  className="tap-target text-sm text-danger hover:underline pointer-coarse:-my-3"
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
          strip
          className="flex p-1"
          aria-label={`Sort order for ${label}`}
          data-testid={`${key}-direction`}
          options={DIRECTION_OPTIONS}
          value={state.direction}
          onChange={(direction) => patchSection(key, { direction })}
          segmentClassName="px-3 py-1.5 text-sm"
        />
        {key !== 'shared' && (
          <SegmentedControl
            strip
            className="flex p-1"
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
                    className="tap-target focus-ring inline-flex items-center gap-1.5 text-sm text-body hover:text-ink"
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

  return (
    <>
      {active && (
        <PlansDue
          filter={choices.due}
          onFilter={(due) => choose({ due: due === 'due' ? undefined : due })}
          onChanged={() => void loadBudgetEntriesRef.current()}
          entryActions={{
            edit: openRecurringModal,
            turnOffAutoPost: handleTurnOffAutoPost,
            archive: (entry) => handleArchive(entry, true),
            busy: (entry) => (turningOffId === entry.id ? 'auto-post' : archivingIds.has(entry.id) ? 'archive' : null),
          }}
        />
      )}

      {active && <SectionIntro title="Recurring entries" description="Regular income, bills and subscriptions." />}

      {active && (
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

      {children}

      {active && renderRecurringKindSections()}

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
          due="read"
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
    </>
  )
}
