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
import type { Account, Allocation, BudgetEntry, Category, FullBudgetEntry, SharedFullBudgetEntry } from '../../store/api'
import { manilaToday } from '@tally-trace/shared'
import type { CardCredit } from '@tally-trace/shared'
import type { AllocationsSearch } from '../../addresses/allocations'
import { useAuth } from '../../contexts/AuthContext'
import { useDeleteRecurringEntry } from '../../hooks/useDeleteRecurringEntry'
import { useKept } from '../../hooks/useKept'
import { useManilaDay } from '../../hooks/useManilaDay'
import { useLatestRef, useRequestGeneration } from '../../hooks/useRequestGeneration'
import { useToast } from '../../hooks/useToast'
import { currentSessionGeneration } from '../../store/baseQuery'
import { recall, refuse, remember, viewKey } from '../../store/visitCache'
import { apiErrorMessage, isRefusal } from '../../utils/apiError'
import { viewerDisplayName } from '../../utils/createdBy'
import { RecurringEntryFormModal } from '../RecurringEntryFormModal'
import type { DueEntryActions } from '../due/useDueActions'
import { PlansDue } from './PlansDue'
import { RecurringList } from './RecurringList'
import { FIRST_PLACE } from './recurringItem'
import type { RecurringLookups } from './recurringItem'
import { useMissingAccounts } from './useMissingAccounts'

/** The most entries one `GET budget-entries/` returns: the API's own cap, so the fewest requests load the tab. */
const RECURRING_FETCH_LIMIT = 200

const recurringViewKey = (tag: number | undefined, day: string): string => viewKey('allocations/recurring', { tag: tag ?? null, day })

/** What the recurring entry form is open on. */
export interface RecurringForm {
  entry: FullBudgetEntry | SharedFullBudgetEntry | null
}

interface Props {
  /** Recurring is the open tab. */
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
  /** The categories, or the allocations, are on their way. */
  categoriesLoading: boolean
  allocationsLoading: boolean
  allocationsById: ReadonlyMap<number, Allocation>
  budgetEnvelopes: Allocation[]
  /** The recurring entry form, which the page's header button opens too: null when closed, else the entry it edits (null to add one). */
  recurringModal: RecurringForm | null
  setRecurringModal: (form: RecurringForm | null) => void
  openRecurringModal: (entry?: BudgetEntry) => void
  openCreateModal: () => void
  /** An account they see takes entries, so one can be added. */
  canCreateRecurring: boolean
  /** Shown above the entries, on every tab. */
  children: ReactNode
}

/** Plans' Recurring tab: what is due, then every recurring entry in one list. It reads the entries and changes them. */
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
  categoriesLoading,
  allocationsLoading,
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
  // The tab stays mounted under the others, so the list keeps its sort and pages.
  const [place, setPlace] = useState(FIRST_PLACE)
  const [busyEntries, setBusyEntries] = useState<ReadonlyMap<number, 'auto-post' | 'archive'>>(() => new Map())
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

  // What is under way for an entry. The ref turns away a second press before anything has been drawn: it waits for the
  // first one's work. A failure has no dialog, so it is toasted and the row stays as it was.
  const underWay = useRef(new Map<number, { what: 'auto-post' | 'archive'; work: Promise<void> }>())
  const working = useCallback(
    (entry: BudgetEntry, what: 'auto-post' | 'archive', send: () => Promise<unknown>, failed: string): Promise<void> => {
      const first = underWay.current.get(entry.id)
      if (first) return first.work
      const show = () => setBusyEntries(new Map([...underWay.current].map(([id, busy]) => [id, busy.what])))
      const work = (async () => {
        try {
          await send()
          await loadBudgetEntriesRef.current()
        } catch (error) {
          showToast(apiErrorMessage(error) || failed)
        } finally {
          underWay.current.delete(entry.id)
          show()
        }
      })()
      underWay.current.set(entry.id, { what, work })
      show()
      return work
    },
    [loadBudgetEntriesRef, showToast]
  )
  // Turn a reviewed installment's auto-post off (it stays reviewed).
  const handleTurnOffAutoPost = useCallback(
    (entry: BudgetEntry) => working(entry, 'auto-post', () => setAutoPost({ id: entry.id, data: { enabled: false } }).unwrap(), 'Could not turn off auto-post.'),
    [working, setAutoPost]
  )
  // Archive or unarchive a finished installment.
  const handleArchive = useCallback(
    (entry: BudgetEntry, archive: boolean) =>
      working(entry, 'archive', () => (archive ? archiveEntry(entry.id) : unarchiveEntry(entry.id)).unwrap(), archive ? 'Could not archive this entry.' : 'Could not unarchive this entry.'),
    [working, archiveEntry, unarchiveEntry]
  )

  const handleBudgetEntrySaved = useCallback(async () => {
    setRecurringModal(null)
    await loadBudgetEntriesRef.current()
  }, [loadBudgetEntriesRef, setRecurringModal])
  const viewer = viewerDisplayName(user)
  // A transfer's group is told by the account it goes into, which the page's list may lack.
  const missingIds = useMemo(
    () => (active && accountsLoaded ? (shownRecurring ?? []).flatMap((entry) => (entry.view !== 'limited' && entry.transfer_to_account_id != null && !accountsById.has(entry.transfer_to_account_id) ? [entry.transfer_to_account_id] : [])) : []),
    [active, accountsLoaded, shownRecurring, accountsById],
  )
  const missing = useMissingAccounts(missingIds)
  const namedAccounts = useMemo(() => (missing.found.size > 0 ? new Map([...accountsById, ...missing.found]) : accountsById), [accountsById, missing.found])
  const look = useMemo<RecurringLookups>(
    () => ({
      today,
      accountOf: (id) => namedAccounts.get(id),
      categoryOf: (id) => categoriesById.get(id)?.name,
      envelopeOf: (id) => allocationsById.get(id)?.name,
      creditOf: (id) => creditByCard.get(id),
      viewer,
    }),
    [today, namedAccounts, categoriesById, allocationsById, creditByCard, viewer],
  )
  const entryActions: DueEntryActions = {
    edit: openRecurringModal,
    turnOffAutoPost: handleTurnOffAutoPost,
    archive: handleArchive,
    busy: (entry) => busyEntries.get(entry.id) ?? null,
  }

  return (
    <>
      {active && (
        <PlansDue
          filter={choices.due}
          onFilter={(due) => choose({ due: due === 'due' ? undefined : due })}
          onChanged={() => void loadBudgetEntriesRef.current()}
          entryActions={entryActions}
        />
      )}

      {children}

      {active && (
        <RecurringList
          place={place}
          setPlace={setPlace}
          entries={shownRecurring}
          failed={recurringError}
          onRetry={() => loadBudgetEntries()}
          choices={choices}
          choose={choose}
          accountsById={namedAccounts}
          accountsLoaded={accountsLoaded}
          accountsSettled={accountsSettled && !missing.waiting}
          look={look}
          credit={{ byCard: creditByCard, loaded: creditData !== undefined, failed: creditError !== undefined, retry: () => void refetchCredit() }}
          entryActions={entryActions}
          onDelete={(entry) => void handleDeleteBudgetEntry(entry)}
          onChanged={() => void loadBudgetEntriesRef.current()}
          onAdd={canCreateRecurring ? openCreateModal : undefined}
        />
      )}

      {recurringModal && (
        <RecurringEntryFormModal
          key={recurringModal.entry?.id ?? 'new'}
          entry={recurringModal.entry}
          accounts={accounts}
          categories={categories}
          categoriesLoading={categoriesLoading}
          budgetEnvelopes={budgetEnvelopes}
          budgetEnvelopesLoading={allocationsLoading}
          onClose={() => setRecurringModal(null)}
          onSaved={handleBudgetEntrySaved}
          onStale={() => void loadBudgetEntriesRef.current()}
          onDeleted={handleBudgetEntryDeleted}
        />
      )}
    </>
  )
}
