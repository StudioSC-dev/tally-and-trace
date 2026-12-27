import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { shallowEqual, useDispatch, useSelector } from 'react-redux'
import { Link } from '@tanstack/react-router'
import {
  CAP_REASON,
  DUE_PAGE_SIZE,
  atCap,
  batchConfirmMessage,
  batchSummary,
  cleanIds,
  effectiveDuePage,
  effectiveSelection,
  LIMITED_ROWS,
  cardDueMarker,
  dayEndWire,
  dueRecurringRows,
  dueReviewNotice,
  duePendingRows,
  dueStatementRows,
  dueTodayLines,
  formatEntryDate,
  dueTabBadge,
  entryDue,
  freshFor,
  mergeUpcoming,
  occurrenceCreditCheck,
  orderSubscriptionRows,
  subscriptionPastRows,
  notPostedRows,
  orderDueRows,
  pageWindow,
  pendingLinkIds,
  postedOnOpenText,
  postedResultText,
  postNowCount,
  postNowText,
  reviewBatchItems,
  reviewSelectedText,
  selectAll,
  selectAllState,
  shouldPostOnOpen,
  TO_PAY_DAYS,
  toggleSelection,
  toPayBy,
  UPCOMING_LIMIT,
  upcomingShownText,
  upcomingWindow,
} from '@tally-trace/shared'
import type {
  Account,
  BatchFailure,
  BudgetEntry,
  DueBadge,
  DuePageState,
  EntryDue,
  Transaction,
  CreditCheck,
  DashboardDue,
  DueLists,
} from '@tally-trace/shared'
import { useConfirm } from '../../hooks/useConfirm'
import { useManilaDay } from '../../hooks/useManilaDay'
import { useLatestRef } from '../../hooks/useRequestGeneration'
import { useToday } from '../../hooks/useToday'
import { useTopBar } from '../../hooks/useTopBar'
import {
  accountingApi,
  useGetDashboardDueQuery,
  useGetDashboardSnapshotQuery,
  useGetInstallmentPlansQuery,
  useGetTransactionsQuery,
  useGetUpcomingOccurrencesQuery,
  usePostDueInstallmentsMutation,
  usePostDueInstallmentsOnOpenMutation,
  useReviewInstallmentsMutation,
} from '../../store/api'
import type { AppDispatch, RootState } from '../../store'
import type { CurrencyCode } from '../../utils/currency'
import { apiErrorMessage } from '../../utils/apiError'
import { useKept } from '../../hooks/useKept'
import { viewKey } from '../../store/visitCache'
import { SlowReload } from '../Loading'
import { Pager } from '../Pager'
import { DueEmpty } from '../due/DueEmpty'
import { DueRow } from '../due/DueRow'
import { DueToPay } from '../due/DueToPay'
import { entryItem, limitedItem, missedItem, notPostedItem, occurrenceItem, pendingItem, planItem, statementItem, upcomingTransactionItem } from '../due/dueItem'
import type { DueItem, DueLookups } from '../due/dueItem'
import { useDueSaves } from '../due/dueSaves'
import { useDueActions } from '../due/useDueActions'
import type { DueEntryActions } from '../due/useDueActions'
import type { DueTab } from '../../addresses/allocations'
import { Select } from '../Select'
import { Tab, Tabs } from '../Tabs'
import { Button } from '../Button'
import { LoadFailed, Outline, RefreshNotice } from '../Kept'

/**
 * The due list: every recurring occurrence the caller can record and every pending
 * transaction that is overdue or tied to the schedule, in one place. Everything comes from one
 * request, `GET /dashboard/due` (STU-599, STU-603; `docs/dashboard-due.md`): the due lists, the
 * unposted rows ("Load more" is its next `unposted_page`), the rows missed occurrences link and the
 * occurrence lists. Against an API without that route (404) the card reads the older queries: the
 * dashboard snapshot, the window's batches of 1000 and the linked rows in batches of 500. An owner or admin also gets one
 * row per card with an owed closed statement (`card_statements_due`), with Pay; the server
 * decides closed and overdue on the Manila day, so the snapshot is refetched when that day
 * changes. The merge, the dedup and the labels live in `@tally-trace/shared` (`dueSection.ts`).
 *
 * Card installments (STU-343 Plan B): each missed installment row says whether it
 * auto-posts, with Review where the caller can review it; a reviewed installment whose
 * only due month is today gets a compact line; installments that are not reviewed yet are
 * listed in a notice, each with Review; "Post N due installment months now" posts every
 * month the snapshot counts as postable (`postNowCount`); and a card's statement row
 * counts its installment months not posted yet, listing a card for those alone.
 *
 * It is always open (STU-993). Its title has "To pay by" beside it, which no filter changes, and its filters are ARIA tabs
 * from 768 px and a picker on a phone, built from `TABS` (STU-485, STU-511). Every row is a `DueRow`, whose look, menu,
 * details and forms (`components/due`) know nothing of this list. "Due and overdue" (the default) holds what is owed, with the review notice, today lines, the page-open status and
 * Post now; "Not posted yet" holds the one-off pending rows (no recurring link) dated today or
 * earlier, each with "logged N days ago" on the Manila day; "Upcoming" holds the fixed window
 * from the Manila day (T+1 to T+30, whatever the page's month and filters): the unposted
 * transactions (`is_posted=false`, so a posted one leaves the list and the badge, STU-917),
 * soonest first, and the occurrences of entries no other tab lists (`plan=none`), as compact
 * rows; "Subscriptions" holds the open-ended subscriptions (`plan_kind` `subscription`):
 * missed, today's and overdue rows from the snapshot and the same window's occurrences, card
 * rows with the owner's credit check; "Installments" holds one row per active installment plan
 * with its next charge and "N of M left". Each windowed tab reads `currentData` for
 * arguments built from `today`, and the snapshot and the plans must be for that day
 * (`freshFor`), so a new Manila day reads "…" until its data lands. Every panel shell stays
 * mounted; only the selected panel has content. The page keeps the filter; each filter's page is component state only.
 */

const WINDOW_DAYS = 30
const PAGE = 1000
const NO_TRANSACTIONS: readonly Transaction[] = []
const NO_PAGES: readonly number[] = []
/** The most ids one transactions request may name (the API's `ids` limit). */
const IDS_PER_REQUEST = 500
/** The most occurrences one window request lists (the API's `limit` maximum); its `total` stays exact. */
const OCCURRENCE_LIMIT = 500

/** The tabs whose badge `dueTabBadge` decides from their sources. */
type WindowBadgeTab = 'upcoming' | 'subscriptions' | 'installments'

/** One tab of the card: its label, its test-id slug, its badge's test id, and whether it lists the window batches (so "Load more" applies). */
interface TabSpec {
  id: DueTab
  label: string
  slug: string
  badgeTestId: string
  usesWindow: boolean
}

const TABS: readonly TabSpec[] = [
  { id: 'due', label: 'Due and overdue', slug: 'due', badgeTestId: 'due-count', usesWindow: true },
  { id: 'not_posted', label: 'Not posted yet', slug: 'not-posted', badgeTestId: 'due-not-posted-count', usesWindow: true },
  { id: 'upcoming', label: 'Upcoming', slug: 'upcoming', badgeTestId: 'due-upcoming-count', usesWindow: false },
  { id: 'subscriptions', label: 'Subscriptions', slug: 'subscriptions', badgeTestId: 'due-subscriptions-count', usesWindow: false },
  { id: 'installments', label: 'Installments', slug: 'installments', badgeTestId: 'due-installments-count', usesWindow: false },
]

const addDays = (day: string, n: number): string => {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

type TransactionsArgs = typeof accountingApi.endpoints.getTransactions.Types.QueryArg
type TransactionsResult = ReturnType<ReturnType<typeof accountingApi.endpoints.getTransactions.select>>

const NO_BATCHES: readonly TransactionsArgs[] = []

interface TransactionQueries {
  items: Transaction[]
  failed: boolean
  loading: boolean
  /** Some batch is loading or refetching, so the merged rows may be mid-change. */
  fetching: boolean
  /** The last batch's result. */
  last: TransactionsResult | undefined
}

/**
 * One cached transactions query per entry of `batches` (memoise the array), merged in order.
 * Each batch stays subscribed, so it refetches when transactions change, as a query hook would.
 */
function useTransactionQueries(batches: readonly TransactionsArgs[]): TransactionQueries {
  const dispatch = useDispatch<AppDispatch>()
  useEffect(() => {
    const subscriptions = batches.map((args) => dispatch(accountingApi.endpoints.getTransactions.initiate(args)))
    return () => subscriptions.forEach((subscription) => subscription.unsubscribe())
  }, [dispatch, batches])
  const selectors = useMemo(() => batches.map((args) => accountingApi.endpoints.getTransactions.select(args)), [batches])
  const results = useSelector((state: RootState) => selectors.map((select) => select(state)), shallowEqual)
  const items = useMemo(() => results.flatMap((result) => result.data?.items ?? []), [results])
  return {
    items,
    failed: results.some((result) => result.error !== undefined),
    // A batch with nothing yet (first load, or new args): its rows are missing, not gone.
    loading: results.some((result) => result.data === undefined && result.error === undefined),
    fetching: results.some((result) => result.status === 'pending'),
    last: results[results.length - 1],
  }
}

/**
 * The pending transactions with these ids: one cached query per batch of at most
 * `IDS_PER_REQUEST`, merged. Each batch stays subscribed, so it refetches when
 * transactions change, as a query hook would.
 */
function usePendingTransactionsByIds(ids: readonly number[]): { items: Transaction[]; failed: boolean; loading: boolean; fetching: boolean } {
  const batches = useMemo(() => {
    const out: { ids: number[]; is_posted: false; limit: number }[] = []
    for (let start = 0; start < ids.length; start += IDS_PER_REQUEST) {
      const batch = ids.slice(start, start + IDS_PER_REQUEST)
      out.push({ ids: batch, is_posted: false, limit: batch.length })
    }
    return out
  }, [ids])
  return useTransactionQueries(batches)
}

/** Whether a query failed because the API has no such route (an older backend). */
function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'status' in error && error.status === 404
}

interface DuePages {
  /** The unposted rows of the pages after the first, in page order. */
  items: Transaction[]
  failed: boolean
  loading: boolean
  fetching: boolean
  /** The last page's `has_more`; undefined while it has not landed. */
  hasMore: boolean | undefined
}

/**
 * The `/dashboard/due` pages after the first ("Load more"): one cached query per page number in `pages`
 * (memoise the array), each staying subscribed so the `Due` tag refetches them all together. The first
 * page is the card's own query.
 */
function useDuePages(pages: readonly number[]): DuePages {
  const dispatch = useDispatch<AppDispatch>()
  useEffect(() => {
    const subscriptions = pages.map((n) => dispatch(accountingApi.endpoints.getDashboardDue.initiate({ unposted_page: n })))
    return () => subscriptions.forEach((subscription) => subscription.unsubscribe())
  }, [dispatch, pages])
  const selectors = useMemo(() => pages.map((n) => accountingApi.endpoints.getDashboardDue.select({ unposted_page: n })), [pages])
  const results = useSelector((state: RootState) => selectors.map((select) => select(state)), shallowEqual)
  const items = useMemo(() => results.flatMap((result) => result.data?.unposted.items ?? NO_TRANSACTIONS), [results])
  return {
    items,
    failed: results.some((result) => result.error !== undefined),
    loading: results.some((result) => result.data === undefined && result.error === undefined),
    fetching: results.some((result) => result.status === 'pending'),
    hasMore: results[results.length - 1]?.data?.unposted.has_more,
  }
}

/**
 * One tab's pager window: the reader's page for today, and a list that shrank leaves the reader
 * on the last page that exists (staying there if it grows again). Only once `settled`: the window
 * batches land out of order, so a row can be briefly missing.
 */
function useClampedPage(
  count: number,
  tab: DueTab,
  state: DuePageState,
  setState: (tab: DueTab, state: DuePageState) => void,
  today: string,
  settled: boolean,
): ReturnType<typeof pageWindow> {
  const page = effectiveDuePage(state, today)
  const view = pageWindow(count, page, DUE_PAGE_SIZE)
  useEffect(() => {
    if (settled && view.page !== page) setState(tab, { page: view.page, day: today })
  }, [settled, view.page, page, today, tab, setState])
  return view
}

/**
 * What the page's transaction action modal would offer a row (STU-811): `actions` when at least one of Mark as posted,
 * Edit transaction and Delete transaction is enabled, `checking` while that waits on the transfer's destination lookup,
 * and `read_only` when it would show only the details.
 */
export type TransactionOffer = 'actions' | 'checking' | 'read_only'

interface Props {
  /** The viewer's calendar day (`YYYY-MM-DD`). */
  today: string
  /** The filter the reader has chosen, or undefined for none: the page keeps it. */
  filter: DueTab | undefined
  onFilter: (filter: DueTab) => void
  /** The page's reads the rows are named from: the notice about figures that could not be refreshed covers them too. */
  lookups: ComponentProps<typeof RefreshNotice>['of']
  /** Post a pending transaction: the page's own posting flow. */
  onPost: (transaction: Transaction) => void
  /** After a recurring occurrence is recorded: refresh the page's lists. */
  onChanged: () => void
  /** What can be done to the recurring entry behind a row. */
  entryActions?: DueEntryActions | undefined
  /** Open an Upcoming transaction in the page's action modal (Edit, Delete, Post). */
  onOpenTransaction: (transaction: Transaction) => void
  /** What that modal would offer a transaction: a pending row opens it only for `actions`. */
  transactionOffer: (transaction: Transaction) => TransactionOffer
  /**
   * Start the modal's destination lookup for a shown row whose offer is `checking`. `answer` is the request the card's
   * read last answered successfully from (undefined while it fetches): a lookup that failed is tried again once
   * another answer arrives.
   */
  onCheckTransaction: (transaction: Transaction, answer: string | undefined) => void
  /** The recurring entries, for what a row's details say and what "To pay by" adds up. Undefined until they have loaded. */
  entries: readonly BudgetEntry[] | undefined
  /** They could not be loaded. */
  entriesFailed: boolean
  /** A category's name by id. */
  categoryOf: (id: number) => string | undefined
  /** The currency "To pay by" leads with. */
  mainCurrency: CurrencyCode
  /** An account by id, from the page's list or its lookup: its name, logo and currency on the rows (STU-813). */
  accountOf: (id: number) => Account | undefined
  /** Asks the page to look up a card a statement row names, for its logo; the page asks for each account once. */
  onLookUpAccount?: (id: number) => void
}

/** The last batch review's outcome: its line and one failure per entry that was not reviewed, kept for its Manila day. */
interface BatchResultView {
  day: string
  text: string | null
  failures: BatchFailure[]
}

/**
 * Row actions are secondary buttons (docs/design-system.md, "Button"). On a fine pointer each keeps the height it had
 * before the Button migration: an action that was outlined keeps its padding, and one that was filled had no border,
 * so it takes 2px less padding and a 24px floor. On a coarse pointer the 44px floor in index.css sizes them all.
 */
const ROW_ACTION = 'px-2.5 py-1 text-xs'
const WAS_FILLED_ROW_ACTION = 'min-h-6 px-2.5 py-0.5 text-xs'

/** A filter's rows as the due row takes them: those of the page shown, and any one of them all by its key. */
interface Listed {
  page: () => DueItem[]
  itemOf: (key: string) => DueItem | undefined
}
function listedOf<Row>(all: readonly Row[], shown: readonly Row[], toItem: (row: Row) => DueItem): Listed {
  return {
    page: () => shown.map(toItem),
    itemOf: (key) => {
      for (const row of all) {
        const item = toItem(row)
        if (item.key === key) return item
      }
      return undefined
    },
  }
}

export function DueAndOverdueSection({
  today,
  filter,
  onFilter,
  lookups,
  onPost,
  onChanged,
  onOpenTransaction,
  transactionOffer,
  onCheckTransaction,
  entryActions,
  entries,
  entriesFailed,
  categoryOf,
  mainCurrency,
  accountOf,
  onLookUpAccount,
}: Props) {
  const panelId = useId()
  const wide = useTopBar()
  const tab = filter ?? 'due'
  // Whether the review notice is expanded.
  const [noticeOpen, setNoticeOpen] = useState(false)
  // Batch review: the ticked ids, whether a batch runs, and the last run's result (kept until the next run or the next day).
  const askConfirm = useConfirm()
  const [reviewBatch] = useReviewInstallmentsMutation()
  const [selected, setSelected] = useState<ReadonlySet<number>>(() => new Set())
  const [batching, setBatching] = useState(false)
  const [batchResult, setBatchResult] = useState<BatchResultView | null>(null)
  // Post now: its last run's count and error, kept until the next run.
  const [postDue, { isLoading: posting }] = usePostDueInstallmentsMutation()
  const [posted, setPosted] = useState<number | null>(null)
  const [postError, setPostError] = useState<string | null>(null)
  // The page-open run (quiet: no loader, no toast): the months it posted, for a status line.
  const [postOnOpen] = usePostDueInstallmentsOnOpenMutation()
  const [openPosted, setOpenPosted] = useState<number | null>(null)
  const changedRef = useLatestRef(onChanged)
  // How many batches of the window query are loaded ("Load more") and the day they were: a new day is one batch.
  const [loaded, setLoaded] = useState({ count: 1, day: today })
  const batchCount = loaded.day === today ? loaded.count : 1
  // A payment was just recorded on a shown row: the rows stand still for a moment, and so does the page they are on.
  const still = useSelector((state: RootState) => state.outbox.onRows.some((save) => save.outcome !== undefined))
  // Each tab's page the reader chose and the day they chose it on: a new day is page 1, whatever else is loading.
  const [pageStates, setPageStates] = useState<Record<DueTab, DuePageState>>(() => ({
    due: { page: 1, day: today },
    not_posted: { page: 1, day: today },
    upcoming: { page: 1, day: today },
    subscriptions: { page: 1, day: today },
    installments: { page: 1, day: today },
  }))
  const setPageState = useCallback(
    (id: DueTab, state: DuePageState) => setPageStates((prev) => ({ ...prev, [id]: state })),
    [],
  )

  // The card's one request (docs/dashboard-due.md): the due lists, the pending rows they link, both
  // occurrence lists and the unposted rows. An API without the route answers 404; the card then reads
  // the older queries (snapshot, linked ids, the window batches, the occurrences) until it has one, with the
  // refetch-on-mount they always had: the fallback behaves as the card did before `/dashboard/due`.
  // Read again on every return, with this visit's last answer on screen meanwhile (STU-970).
  const dueQuery = useGetDashboardDueQuery(undefined, { refetchOnMountOrArgChange: true, refetchOnFocus: true })
  const legacy = isNotFound(dueQuery.error)
  const dueView = useKept(viewKey('dashboard/due'), dueQuery, { refusals: [403] })
  const snapshotQuery = useGetDashboardSnapshotQuery(
    {},
    { skip: !legacy, refetchOnMountOrArgChange: true, refetchOnFocus: true },
  )
  const source = legacy ? snapshotQuery : dueQuery
  // A `/dashboard/due` answer dated another Manila day is not this day's data (a statement may have closed, a
  // row become overdue): it is treated as not loaded, so its rows, badge and the page-open decision wait for a
  // refetch of the new day. The older API's snapshot keeps the behavior it always had.
  const dueRaw: DashboardDue | undefined = legacy ? undefined : dueView.data
  const dueStale = dueRaw !== undefined && !freshFor(dueRaw.today, today)
  const dueData: DashboardDue | undefined = dueStale ? undefined : dueRaw
  const snapshot: DueLists | undefined = legacy ? snapshotQuery.data : dueData
  const {
    isSuccess: snapshotSuccess,
    isFetching: sourceFetching,
    isError: sourceIsError,
    error: sourceError,
  } = source
  // A failed refresh keeps the figures (with a notice); only a read with nothing to show is an error here.
  const snapshotIsError = sourceIsError && snapshot === undefined
  const snapshotError = snapshot === undefined ? sourceError : undefined
  const snapshotLoading = (snapshot === undefined && !sourceIsError) || dueStale
  const refetchSource = () => void (legacy ? snapshotQuery.refetch() : dueQuery.refetch())
  // A cached answer of another day (the page was left open past midnight, or the cache outlived it) is refetched
  // once per day; the card shows no rows from it meanwhile.
  const staleRefetchedFor = useRef<string | null>(null)
  useEffect(() => {
    if (!dueStale || sourceFetching || staleRefetchedFor.current === today) return
    staleRefetchedFor.current = today
    void dueQuery.refetch()
  }, [dueStale, sourceFetching, today, dueQuery])
  // Consumed when this mount's first settled read is evaluated, whether or not a POST is sent.
  const pageOpenDone = useRef(false)
  // Older API only: the snapshot already cached when the fallback began is never the basis of the page-open POST.
  const legacyStartId = useRef<string | null | undefined>(undefined)
  if (legacy && legacyStartId.current === undefined) {
    legacyStartId.current = snapshotQuery.isFetching ? null : snapshotQuery.requestId ?? null
  }
  // Page-open auto-post (Q1): once per mount, decided by a settled read. An answer still cached when the card
  // mounts is as good a decision as a fresh one: the POST is throttled by the server and recomputes what is
  // postable. A failed refetch consumes nothing.
  useEffect(() => {
    if (pageOpenDone.current) return
    if (snapshot === undefined || !snapshotSuccess || sourceFetching || sourceIsError) return
    if (legacy && (snapshotQuery.requestId ?? null) === legacyStartId.current) return
    pageOpenDone.current = true
    if (!shouldPostOnOpen(snapshot)) return
    // Fired and forgotten: an error is swallowed (Post now stays available) and nothing awaits it in a render path.
    postOnOpen()
      .unwrap()
      .then((result) => {
        setOpenPosted(result.posted)
        if (result.posted > 0) changedRef.current()
      })
      .catch(() => undefined)
  }, [snapshot, snapshotSuccess, sourceFetching, sourceIsError, postOnOpen, legacy, snapshotQuery.requestId, changedRef])
  // A new Manila day can close a statement or make one overdue.
  useManilaDay(refetchSource)
  const endDate = dayEndWire(addDays(today, WINDOW_DAYS))
  // Older API only: every loaded batch stays subscribed, so all of them refetch together when transactions change.
  const windowBatches = useMemo(
    () =>
      legacy
        ? Array.from({ length: batchCount }, (_, i) => ({ is_posted: false, end_date: endDate, limit: PAGE, offset: i * PAGE }))
        : NO_BATCHES,
    [legacy, endDate, batchCount],
  )
  const windowResult = useTransactionQueries(windowBatches)
  const linkIds = useMemo(() => (legacy && snapshot ? pendingLinkIds(snapshot) : []), [legacy, snapshot])
  const legacyLinked = usePendingTransactionsByIds(linkIds)
  const linkedTxns: readonly Transaction[] = legacy ? legacyLinked.items : dueData?.linked_pending ?? NO_TRANSACTIONS
  const linkedFailed = legacyLinked.failed
  const linkedLoading = legacyLinked.loading
  // "Load more": the next unposted page of the same endpoint.
  const extraPages = useMemo(
    () => (legacy || batchCount < 2 ? NO_PAGES : Array.from({ length: batchCount - 1 }, (_, i) => i + 2)),
    [legacy, batchCount],
  )
  const duePages = useDuePages(extraPages)
  const windowState = legacy
    ? { loading: windowResult.loading, failed: windowResult.failed, fetching: windowResult.fetching }
    : { loading: duePages.loading, failed: duePages.failed, fetching: duePages.fetching }
  // Stale-data guard: every query the rows come from. The row actions wait while any of them refetches.
  const listsFetching = sourceFetching || windowState.fetching || legacyLinked.fetching
  // Upcoming: the fixed window from the Manila day. Its arguments come from `today`, so a new
  // day is a new cache entry, and `currentData` reads it as not loaded until it lands. `is_posted: false` is
  // asked of the server, not filtered here: the badge reads the response's `total` (STU-917).
  const upcomingRange = useMemo(() => upcomingWindow(today), [today])
  const upcomingArgs = { start_date: upcomingRange.start, end_date: upcomingRange.end, is_posted: false, order: 'asc' as const, limit: UPCOMING_LIMIT, offset: 0 }
  const upcomingTxnResult = useGetTransactionsQuery(upcomingArgs, { refetchOnMountOrArgChange: true })
  const upcomingTxnView = useKept(viewKey('transactions', upcomingArgs), upcomingTxnResult)
  const upcomingOccResult = useGetUpcomingOccurrencesQuery(
    { start_date: upcomingRange.start, end_date: upcomingRange.end, plan: 'none', limit: OCCURRENCE_LIMIT },
    { skip: !legacy, refetchOnMountOrArgChange: true },
  )
  // Subscriptions: the same window's occurrences of `plan_kind` `subscription` entries.
  const subscriptionOccResult = useGetUpcomingOccurrencesQuery(
    { start_date: upcomingRange.start, end_date: upcomingRange.end, plan: 'subscription', limit: OCCURRENCE_LIMIT },
    { skip: !legacy, refetchOnMountOrArgChange: true },
  )
  // Installments: one row per active plan. `day` is only the cache key, so a new day is a new request.
  const plansResult = useGetInstallmentPlansQuery({ day: today }, { refetchOnMountOrArgChange: true })
  const plansView = useKept(viewKey('installment-plans', { day: today }), plansResult)
  // The viewer's local day: an Upcoming transaction's Planned / Pending / Posted label only.
  const localDay = useToday()

  // The unposted rows: the older API's window batches, or `/dashboard/due`'s pages.
  const windowTxns = useMemo(
    () => (legacy ? windowResult.items : [...(dueData?.unposted.items ?? NO_TRANSACTIONS), ...duePages.items]),
    [legacy, windowResult.items, dueData, duePages.items],
  )
  const hasMore = legacy
    ? windowResult.last?.data?.has_more === true
    : (batchCount > 1 ? duePages.hasMore : dueData?.unposted.has_more) === true

  const recurring = useMemo(() => (snapshot ? dueRecurringRows(snapshot, today) : []), [snapshot, today])
  const pending = useMemo(
    () => (snapshot ? duePendingRows(windowTxns, linkedTxns, snapshot, today) : []),
    [snapshot, windowTxns, linkedTxns, today],
  )
  const statements = useMemo(() => (snapshot ? dueStatementRows(snapshot) : []), [snapshot])
  // Each statement row's card, for its network logo: from the page's list, or looked up by the page when it lacks it.
  useEffect(() => {
    if (onLookUpAccount) for (const row of statements) onLookUpAccount(row.cardId)
  }, [statements, onLookUpAccount])
  const reviewNotice = useMemo(() => (snapshot ? dueReviewNotice(snapshot) : null), [snapshot])
  // Only ticked rows that are still clean in the current snapshot count, so a refetch drops a stale tick with no effect.
  const effective = useMemo(() => effectiveSelection(selected, reviewNotice), [selected, reviewNotice])
  const cleanCount = cleanIds(reviewNotice).length
  const allState = selectAllState(selected, reviewNotice)
  const capped = atCap(selected, reviewNotice)
  const limitId = `${panelId}-limit`
  const todayLines = useMemo(() => (snapshot ? dueTodayLines(snapshot) : []), [snapshot])
  const postNow = snapshot ? postNowText(postNowCount(snapshot)) : null
  const openPostedText = openPosted === null ? null : postedOnOpenText(openPosted)
  // Overdue rows first, across every kind, so page 1 is where they are.
  const rows = useMemo(() => orderDueRows(recurring, pending, statements), [recurring, pending, statements])
  const count = rows.length
  const loading = snapshotLoading || windowState.loading
  // First-load flags only: a refetch keeps the previous rows. A linked batch that lands adds rows, so the count waits for it.
  const countPending = loading || linkedLoading
  const view = useClampedPage(count, 'due', pageStates.due, setPageState, today, !countPending && !windowState.fetching && !still)
  const visible = count > 0 ? rows.slice(view.from - 1, view.to) : []
  // Not posted yet: the window's one-off rows only, so its count never waits for the linked batches.
  const notPosted = useMemo(() => notPostedRows(windowTxns, today), [windowTxns, today])
  const notPostedCount = notPosted.length
  const notPostedView = useClampedPage(
    notPostedCount,
    'not_posted',
    pageStates.not_posted,
    setPageState,
    today,
    !loading && !windowState.fetching && !still,
  )
  const notPostedVisible = notPostedCount > 0 ? notPosted.slice(notPostedView.from - 1, notPostedView.to) : []
  // The Upcoming, Subscriptions and Installments badges are decided by `dueTabBadge` from each source's
  // state and the tab's last complete total for the Manila day, kept here when the rule marks a figure complete.
  const lastComplete = useRef<Partial<Record<WindowBadgeTab, { day: string; total: number }>>>({})
  const keptFor = (id: WindowBadgeTab) => {
    const kept = lastComplete.current[id]
    return kept !== undefined && kept.day === today ? kept.total : undefined
  }
  // Upcoming: both sources soonest first, merged and cut at UPCOMING_LIMIT; the badge is the exact total.
  const upcomingTxns = upcomingTxnView.data
  const upcomingTxnFailed = upcomingTxnResult.isError && upcomingTxns === undefined
  // The occurrences: the older API's own queries, or `/dashboard/due`'s lists while they are for today.
  const dueFresh = dueData !== undefined
  const upcomingOccs = legacy ? upcomingOccResult.currentData : dueFresh ? dueData?.upcoming_occurrences : undefined
  const upcomingOccFetching = legacy ? upcomingOccResult.isFetching : sourceFetching
  const upcomingOccFailed = legacy ? upcomingOccResult.isError : snapshotIsError
  const upcomingFailed = upcomingTxnFailed || upcomingOccFailed
  const upcomingPending =
    (upcomingTxns === undefined && !upcomingTxnFailed) || (upcomingOccs === undefined && !upcomingOccFailed)
  const upcomingRows = useMemo(
    () => mergeUpcoming(upcomingTxns?.items ?? [], upcomingOccs?.items ?? [], UPCOMING_LIMIT),
    [upcomingTxns, upcomingOccs],
  )
  const upcomingBadge = dueTabBadge(
    [
      { hasData: upcomingTxns !== undefined, fresh: true, fetching: upcomingTxnResult.isFetching, failed: upcomingTxnFailed, count: upcomingTxns?.total ?? 0 },
      { hasData: upcomingOccs !== undefined, fresh: true, fetching: upcomingOccFetching, failed: upcomingOccFailed, count: upcomingOccs?.total ?? 0 },
    ],
    keptFor('upcoming'),
  )
  const upcomingShown = upcomingBadge.figure === 'pending' ? null : upcomingShownText(upcomingBadge.figure)
  const upcomingCount = upcomingRows.length
  const upcomingView = useClampedPage(
    upcomingCount,
    'upcoming',
    pageStates.upcoming,
    setPageState,
    today,
    !upcomingPending && !upcomingTxnResult.isFetching && !upcomingOccFetching && !still,
  )
  const upcomingVisible = upcomingCount > 0 ? upcomingRows.slice(upcomingView.from - 1, upcomingView.to) : []
  const retryUpcoming = () => {
    void upcomingTxnResult.refetch()
    if (legacy) void upcomingOccResult.refetch()
    else refetchSource()
  }
  // Subscriptions: the snapshot's rows dated today or earlier, only while the snapshot is for
  // today, and the window's occurrences. While either has failed the badge is the last complete total (D7).
  const snapshotFresh = snapshot !== undefined && freshFor(snapshot.today, today)
  const subscriptionPast = useMemo(
    () => (snapshot !== undefined && snapshotFresh ? subscriptionPastRows(snapshot, today) : []),
    [snapshot, snapshotFresh, today],
  )
  const subscriptionOccs = legacy ? subscriptionOccResult.currentData : dueFresh ? dueData?.subscription_occurrences : undefined
  const subscriptionOccFetching = legacy ? subscriptionOccResult.isFetching : sourceFetching
  const subscriptionFailed = legacy ? subscriptionOccResult.isError : snapshotIsError
  const subscriptionPending =
    (!snapshotFresh && !snapshotIsError) || (subscriptionOccs === undefined && !subscriptionFailed)
  const subscriptionRows = useMemo(
    () => orderSubscriptionRows(subscriptionPast, subscriptionOccs?.items ?? []),
    [subscriptionPast, subscriptionOccs],
  )
  const subscriptionBadge = dueTabBadge(
    [
      { hasData: snapshot !== undefined, fresh: snapshotFresh, fetching: sourceFetching, failed: snapshotIsError, count: subscriptionPast.length },
      { hasData: subscriptionOccs !== undefined, fresh: true, fetching: subscriptionOccFetching, failed: subscriptionFailed, count: subscriptionOccs?.total ?? 0 },
    ],
    keptFor('subscriptions'),
  )
  const subscriptionCount = subscriptionRows.length
  const subscriptionView = useClampedPage(
    subscriptionCount,
    'subscriptions',
    pageStates.subscriptions,
    setPageState,
    today,
    !subscriptionPending && !listsFetching && !subscriptionOccFetching && !still,
  )
  const subscriptionVisible =
    subscriptionCount > 0 ? subscriptionRows.slice(subscriptionView.from - 1, subscriptionView.to) : []
  // The card credit check of an entry's occurrence on `day` (owner or admin only), from a snapshot for today.
  const creditFor = (entryId: number, day: string): CreditCheck | undefined =>
    snapshot !== undefined && snapshotFresh ? occurrenceCreditCheck(snapshot.card_charges, entryId, day) : undefined
  // Installments: the plans, only while they are for today; its badge follows the shared rule (D7).
  const plans = plansView.data
  const plansFresh = plans !== undefined && freshFor(plans.today, today)
  const planItems = useMemo(() => (plans !== undefined && plansFresh ? plans.items : []), [plans, plansFresh])
  const plansFailed = plansResult.isError && plans === undefined
  const plansPending = !plansFresh && !plansFailed
  const planCount = planItems.length
  const planBadge = dueTabBadge(
    [{ hasData: plans !== undefined, fresh: plansFresh, fetching: plansResult.isFetching, failed: plansFailed, count: planCount }],
    keptFor('installments'),
  )
  // Keep each window tab's total for the day when its rule marks it complete.
  useEffect(() => {
    const complete: [WindowBadgeTab, DueBadge][] = [['upcoming', upcomingBadge], ['subscriptions', subscriptionBadge], ['installments', planBadge]]
    for (const [id, badge] of complete) {
      if (badge.complete && typeof badge.figure === 'number') lastComplete.current[id] = { day: today, total: badge.figure }
    }
  })
  const planView = useClampedPage(
    planCount,
    'installments',
    pageStates.installments,
    setPageState,
    today,
    !plansPending && !plansResult.isFetching && !still,
  )
  const planVisible = planCount > 0 ? planItems.slice(planView.from - 1, planView.to) : []
  // Each tab's badge: "…" while its count is not settled.
  const figure = (badge: DueBadge) => ({ pending: badge.figure === 'pending', count: badge.figure === 'pending' ? 0 : badge.figure })
  const badges: Record<DueTab, { pending: boolean; count: number }> = {
    due: { pending: countPending, count },
    not_posted: { pending: loading, count: notPostedCount },
    upcoming: figure(upcomingBadge),
    subscriptions: figure(subscriptionBadge),
    installments: figure(planBadge),
  }
  const selectedUsesWindow = TABS.find((spec) => spec.id === tab)?.usesWindow === true

  const titleId = `${panelId}-title`
  const tabId = (id: DueTab) => `${panelId}-tab-${id}`
  const tabPanelId = (id: DueTab) => `${panelId}-panel-${id}`
  const loadMore = () => setLoaded({ count: batchCount + 1, day: today })

  const postDueNow = async () => {
    setPosted(null)
    setPostError(null)
    try {
      const result = await postDue().unwrap()
      setPosted(result.posted)
      onChanged()
    } catch (caught) {
      setPostError(apiErrorMessage(caught) || 'Could not post the due installment months. Please try again.')
    }
  }

  const batchBusy = listsFetching || batching

  const reviewSelected = () => {
    if (!snapshot || reviewNotice === null) return
    const items = reviewBatchItems(snapshot, effective)
    if (items.length === 0) return
    // Names are captured now, so a failure still names a row that has left the list.
    const names = new Map(reviewNotice.entries.map((e) => [e.entryId, e.name] as const))
    void askConfirm({
      title: 'Turn on auto-post',
      message: batchConfirmMessage(items.length),
      confirmLabel: 'Turn on auto-post',
      pendingLabel: 'Saving…',
      tone: 'default',
      action: async () => {
        setBatching(true)
        try {
          const result = await reviewBatch({ items }).unwrap()
          setBatchResult({ day: today, ...batchSummary(result, names) })
          setSelected(new Set())
          onChanged()
        } finally {
          setBatching(false)
        }
      },
    })
  }

  // Stale-data guard (STU-605, STU-603): while any query the rows come from refetches (`listsFetching`: the
  // Due read, its later pages, or on an older API the snapshot, window and linked batches), a row's record, post and
  // pay actions wait, so nothing is recorded from figures about to change. Upcoming and Subscriptions occurrences come
  // from the Due read or, on an older API, from their own queries.
  const occurrencesFetching = listsFetching || upcomingOccFetching || subscriptionOccFetching

  // The form confirms what the list shows as it opens: the marker of the entry's row and its held payments (STU-993).
  const entryDueOf = (entryId: number): EntryDue | undefined =>
    snapshot &&
    entryDue(
      {
        ...snapshot,
        linked_pending: [...linkedTxns],
        unposted: { items: windowTxns },
        ...(upcomingOccs ? { upcoming_occurrences: upcomingOccs } : {}),
        ...(subscriptionOccs ? { subscription_occurrences: subscriptionOccs } : {}),
      },
      entryId,
    )

  // The shown page's rows, as the due row takes them: `dueSection.ts` made them, and these add the names they are read with.
  const entriesById = useMemo(() => new Map((entries ?? []).map((entry) => [entry.id, entry])), [entries])
  const look: DueLookups = { today, localDay, entryOf: (id) => entriesById.get(id), accountOf, categoryOf, creditFor }
  const listed: Record<DueTab, Listed> = {
    due: listedOf(rows, visible, (row) => {
      if (row.kind === 'pending') return pendingItem(row, look)
      if (row.kind === 'statement') return statementItem(row, look)
      if (row.view === 'limited') return limitedItem(row, look)
      return row.kind === 'missed' ? missedItem(row, look) : entryItem(row, look)
    }),
    not_posted: listedOf(notPosted, notPostedVisible, (row) => notPostedItem(row, look)),
    upcoming: listedOf(upcomingRows, upcomingVisible, (row) =>
      row.kind === 'transaction'
        ? upcomingTransactionItem(row.transaction, row.key, look)
        : occurrenceItem(row.occurrence, row.key, upcomingOccs?.auto_post_scheduled ?? false, look),
    ),
    subscriptions: listedOf(subscriptionRows, subscriptionVisible, (row) => {
      if (row.kind === 'missed') return missedItem(row, look, 'subscription')
      if (row.kind === 'recurring') return entryItem(row, look, 'subscription')
      const occ = row.occurrence
      return occurrenceItem(occ, row.key, subscriptionOccs?.auto_post_scheduled ?? false, look, creditFor(occ.entry_id, occ.occurrence_date))
    }),
    installments: listedOf(planItems, planVisible, (plan) => planItem(plan, plans?.auto_post_scheduled ?? false, look)),
  }
  // The read each filter's rows come from, by its request: what tells a payment's row that the new list is there.
  const read = (result: { isSuccess: boolean; isFetching: boolean; requestId?: string | undefined }): string | undefined =>
    result.isSuccess && !result.isFetching ? result.requestId : undefined
  const listRead = snapshotSuccess && !listsFetching ? source.requestId : undefined
  const reads: Record<DueTab, (string | undefined)[]> = {
    due: [listRead],
    not_posted: [listRead],
    upcoming: [read(upcomingTxnResult), listRead],
    subscriptions: [listRead],
    installments: [read(plansResult)],
  }
  const answers = reads[tab]
  const { items, still: standing, stateOf } = useDueSaves({
    items: listed[tab].page(),
    // The page as chosen: a shorter list moves it back only once the rows have had their say.
    view: `${tab} ${effectiveDuePage(pageStates[tab], today)}`,
    answer: answers.includes(undefined) ? undefined : answers.join(' '),
  })

  const transactionOpens = (txn: Transaction): boolean => tab === 'upcoming' || transactionOffer(txn) === 'actions'
  const actions = useDueActions({
    // Rows that stand still while the new list is there are out of date.
    waits: (item) =>
      (item.kind === 'occurrence' ? occurrencesFetching : listsFetching || (item.kind === 'installment' && plansResult.isFetching)) ||
      (standing && !answers.includes(undefined)),
    stateOf,
    itemOf: listed[tab].itemOf,
    entryDueOf,
    cardDueOf: (cardId) => ({ marker: snapshot ? cardDueMarker(snapshot, cardId) : null }),
    onChanged,
    onPost,
    // A held row opens the page's action dialog once the lists are settled and the dialog would offer an enabled
    // change; an upcoming one opens it always, as in the Scheduled view.
    openTransaction: (txn) => (tab === 'upcoming' || (!listsFetching && transactionOpens(txn)) ? () => onOpenTransaction(txn) : null),
    transactionOpens,
    postDue: { run: postDueNow, busy: posting },
    ...(entryActions ? { entryActions } : {}),
  })
  const { review } = actions

  // The pending transactions on the shown tab's page: one waiting on its transfer's destination starts the lookup.
  const shownTransactions: readonly Transaction[] =
    tab === 'due'
      ? visible.flatMap((row) => (row.kind === 'pending' ? [row.transaction] : []))
      : tab === 'not_posted'
        ? notPostedVisible.map((row) => row.transaction)
        : NO_TRANSACTIONS
  // Each successful answer of the card's read (a refetch on focus, say) checks them again, even when its data is
  // unchanged. An answer is known by its request's id, not its time: two answers can share a clock reading.
  const answer = snapshotSuccess && !sourceFetching ? source.requestId : undefined
  useEffect(() => {
    for (const txn of shownTransactions) if (transactionOffer(txn) === 'checking') onCheckTransaction(txn, answer)
  }, [shownTransactions, transactionOffer, onCheckTransaction, answer])

  const toPay = snapshot !== undefined && entries !== undefined ? toPayBy(snapshot, entries, accountOf, today, mainCurrency) : null

  const list = (
    <ul className="divide-y divide-line" data-testid="due-list">
      {items.map((item) => (
        <DueRow key={item.key} item={item} actions={actions} />
      ))}
    </ul>
  )

  /** What a filter shows until its rows are there, or have failed. */
  const outline = (loadingRows: boolean) =>
    loadingRows && !snapshotError && items.length === 0 ? <Outline label="Loading what is due" className="p-4" testId="due-rows-outline" /> : null

  // The Upcoming and Subscriptions panels are a 30-day glance: this opens the browsable list.
  const seeScheduledLink = (
    <Link
      to="/transactions"
      search={{ view: 'scheduled' }}
      className="inline-flex min-h-11 items-center text-sm underline focus-ring"
      data-testid="see-scheduled-link"
    >
      See everything scheduled
    </Link>
  )

  // The window's through line, and its note when one tab's occurrences pass the request limit.
  const throughLine = (extra: ReactNode) => (
    <p className="px-4 pt-3 text-xs text-muted" data-testid="due-through">
      Through {formatEntryDate(upcomingRange.through)}
      {extra}
    </p>
  )
  const cappedNote = (result: { items: unknown[]; total: number } | undefined) =>
    result !== undefined && result.total > result.items.length ? (
      <p className="px-4 pt-2 text-xs text-warn" data-testid="due-occurrences-capped">
        {`Only the first ${result.items.length} of ${result.total} recurring charges in this window are listed.`}
      </p>
    ) : null
  const windowError = (retry: () => void) => (
    <div className="flex flex-wrap items-center gap-3 px-4 py-3" data-testid="due-window-error">
      <p className="text-sm text-danger" role="alert">Could not load what is coming up.</p>
      <Button variant="secondary" onClick={retry} className={ROW_ACTION} data-testid="due-window-retry">
        Retry
      </Button>
    </div>
  )

  // Each tab's content, mounted only in its own panel while the tab is selected.
  const panels: Record<DueTab, () => ReactNode> = {
    due: () => (
      <>
        {reviewNotice && (
          <div className="border-b border-line px-4 py-3 space-y-2" data-testid="due-review-notice">
            <button
              type="button"
              onClick={() => setNoticeOpen((prev) => !prev)}
              aria-expanded={noticeOpen}
              className="tap-target text-sm font-medium text-warn underline underline-offset-2 focus-ring"
              data-testid="due-review-notice-toggle"
            >
              {reviewNotice.text}
            </button>
            {noticeOpen && (
              <>
                {cleanCount > 0 && (
                  <div className="flex flex-wrap items-center gap-3" data-testid="due-review-notice-header">
                    <label className="flex items-center gap-2 text-sm text-ink">
                      <input
                        type="checkbox"
                        ref={(el) => {
                          if (el) el.indeterminate = allState === 'some'
                        }}
                        checked={allState === 'all'}
                        disabled={batchBusy}
                        onChange={() => setSelected(allState === 'all' ? new Set() : selectAll(reviewNotice))}
                        className="border-line focus-ring"
                        data-testid="due-review-notice-select-all"
                      />
                      Select all
                    </label>
                    <Button
                      variant="secondary"
                      onClick={reviewSelected}
                      disabled={batchBusy || effective.size === 0}
                      className={WAS_FILLED_ROW_ACTION}
                      data-testid="due-review-selected"
                    >
                      {reviewSelectedText(effective.size)}
                    </Button>
                    {capped && (
                      <p id={limitId} className="text-xs text-muted" data-testid="due-review-notice-limit">{CAP_REASON}</p>
                    )}
                  </div>
                )}
                <ul className="space-y-2" data-testid="due-review-notice-list">
                  {reviewNotice.entries.map((entry) => {
                    const nameId = `${panelId}-name-${entry.entryId}`
                    const reasonId = `${panelId}-reason-${entry.entryId}`
                    const ticked = effective.has(entry.entryId)
                    const blockedByCap = entry.clean && capped && !ticked
                    const describedBy = !entry.clean ? reasonId : blockedByCap ? limitId : undefined
                    return (
                      <li
                        key={entry.entryId}
                        className="flex items-center justify-between gap-3"
                        data-testid="due-review-notice-entry"
                        data-source={`budget_entry:${entry.entryId}`}
                      >
                        <span className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={ticked}
                            disabled={!entry.clean || batchBusy || blockedByCap}
                            onChange={() => setSelected((prev) => toggleSelection(prev, entry.entryId, reviewNotice))}
                            aria-labelledby={nameId}
                            {...(describedBy ? { 'aria-describedby': describedBy } : {})}
                            className="border-line focus-ring"
                            data-testid="due-review-notice-select"
                          />
                          <span className="text-sm text-ink">
                            <span id={nameId}>{entry.name}</span>
                            <span className="text-xs text-muted">
                              {` · ${entry.accountName}`}
                              {entry.reason !== null && (
                                <>
                                  {' · '}
                                  <span id={reasonId} data-testid="due-review-notice-reason">{entry.reason}</span>
                                </>
                              )}
                            </span>
                          </span>
                        </span>
                        <Button
                          variant="secondary"
                          onClick={() => review(entry.entryId, entry.name)}
                          className={ROW_ACTION}
                          data-testid="due-review-notice-review"
                        >
                          Review
                        </Button>
                      </li>
                    )
                  })}
                </ul>
              </>
            )}
          </div>
        )}
        {batchResult !== null && batchResult.day === today && (batchResult.text !== null || batchResult.failures.length > 0) && (
          <div className="border-b border-line px-4 py-3 space-y-2" data-testid="due-review-batch">
            {batchResult.text !== null && (
              <p className="text-sm text-ok" role="status" data-testid="due-review-batch-result">{batchResult.text}</p>
            )}
            {batchResult.failures.length > 0 && (
              <ul className="space-y-1">
                {batchResult.failures.map((f) => (
                  <li
                    key={f.entryId}
                    className="text-sm text-danger"
                    role="alert"
                    data-testid="due-review-batch-failure"
                    data-source={`budget_entry:${f.entryId}`}
                  >
                    {f.text}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {todayLines.length > 0 && (
          <ul className="divide-y divide-line border-b border-line" data-testid="due-today-lines">
            {todayLines.map((line) => (
              <li
                key={line.key}
                className="flex items-center justify-between gap-3 px-4 py-2"
                data-testid="due-today-line"
                data-source={`budget_entry:${line.entryId}`}
                data-state={line.state}
              >
                <span className="text-sm text-ink" data-testid="due-today-text">{line.text}</span>
                {line.canReview && (
                  <Button
                    variant="secondary"
                    onClick={() => review(line.entryId, line.name)}
                    className={ROW_ACTION}
                    data-testid="due-today-review"
                  >
                    Review
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        <SlowReload active={listsFetching} className="px-4 pt-3" />
        {openPostedText !== null && (
          <p className="px-4 pt-3 text-sm text-ok" role="status" data-testid="due-page-open-result">{openPostedText}</p>
        )}
        {(postNow !== null || posted !== null || postError !== null) && (
          <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
            {postNow !== null && (
              <Button
                variant="secondary"
                onClick={() => void postDueNow()}
                disabled={posting || listsFetching}
                className={WAS_FILLED_ROW_ACTION}
                data-testid="due-post-now"
              >
                {posting ? 'Posting…' : postNow}
              </Button>
            )}
            {posted !== null && (
              <p className="text-sm text-ok" role="status" data-testid="due-post-now-result">{postedResultText(posted)}</p>
            )}
            {postError !== null && (
              <p className="text-sm text-danger" role="alert" data-testid="due-post-now-error">{postError}</p>
            )}
          </div>
        )}
        {outline(countPending)}
        {!countPending && !snapshotError && items.length === 0 && (
          <DueEmpty message="Nothing left to pay" note="You're clear for now" testId="due-empty" />
        )}
        {items.length > 0 && list}
        {count > DUE_PAGE_SIZE && (
          <div className="px-4 py-3">
            <Pager
              total={count}
              page={view.page}
              pageSize={DUE_PAGE_SIZE}
              onPage={(next) => setPageState('due', { page: next, day: today })}
              label="Due and overdue pages"
              testId="due-pager"
              disabled={loading}
            />
          </div>
        )}
      </>
    ),
    not_posted: () => (
      <>
        {outline(loading)}
        {!loading && !snapshotError && items.length === 0 && <DueEmpty message="Nothing waiting to post" testId="due-not-posted-empty" />}
        {items.length > 0 && list}
        {notPostedCount > DUE_PAGE_SIZE && (
          <div className="px-4 py-3">
            <Pager
              total={notPostedCount}
              page={notPostedView.page}
              pageSize={DUE_PAGE_SIZE}
              onPage={(next) => setPageState('not_posted', { page: next, day: today })}
              label="Not posted yet pages"
              testId="due-pager"
              disabled={loading}
            />
          </div>
        )}
      </>
    ),
    upcoming: () => (
      <>
        {throughLine(upcomingShown !== null && <span data-testid="upcoming-shown">{` · ${upcomingShown}`}</span>)}
        {cappedNote(upcomingOccs)}
        {upcomingFailed && windowError(retryUpcoming)}
        {outline(upcomingPending && !upcomingFailed)}
        {!upcomingPending && !upcomingFailed && items.length === 0 && <DueEmpty message="Nothing coming up in the next 30 days" testId="due-upcoming-empty" />}
        {items.length > 0 && list}
        {upcomingCount > DUE_PAGE_SIZE && (
          <div className="px-4 py-3">
            <Pager
              total={upcomingCount}
              page={upcomingView.page}
              pageSize={DUE_PAGE_SIZE}
              onPage={(next) => setPageState('upcoming', { page: next, day: today })}
              label="Upcoming pages"
              testId="due-pager"
              disabled={upcomingPending}
            />
          </div>
        )}
        <div className="px-4 py-3">{seeScheduledLink}</div>
      </>
    ),
    subscriptions: () => (
      <>
        {throughLine(null)}
        {cappedNote(subscriptionOccs)}
        {subscriptionFailed && windowError(() => (legacy ? void subscriptionOccResult.refetch() : refetchSource()))}
        {outline(subscriptionPending && !subscriptionFailed)}
        {!subscriptionPending && !subscriptionFailed && !snapshotError && items.length === 0 && (
          <DueEmpty message="No subscription charges due or in the next 30 days" testId="due-subscriptions-empty" />
        )}
        {items.length > 0 && list}
        {subscriptionCount > DUE_PAGE_SIZE && (
          <div className="px-4 py-3">
            <Pager
              total={subscriptionCount}
              page={subscriptionView.page}
              pageSize={DUE_PAGE_SIZE}
              onPage={(next) => setPageState('subscriptions', { page: next, day: today })}
              label="Subscriptions pages"
              testId="due-pager"
              disabled={subscriptionPending}
            />
          </div>
        )}
        <div className="px-4 py-3">{seeScheduledLink}</div>
      </>
    ),
    installments: () => (
      <>
        {plansFailed && (
          <div className="flex flex-wrap items-center gap-3 px-4 py-3" data-testid="due-plans-error">
            <p className="text-sm text-danger" role="alert">Could not load the installment plans.</p>
            <Button variant="secondary" onClick={() => void plansResult.refetch()} className={ROW_ACTION} data-testid="due-plans-retry">
              Retry
            </Button>
          </div>
        )}
        {outline(plansPending)}
        {!plansPending && !plansFailed && items.length === 0 && (
          <DueEmpty message="No active installment plans" note="Split a card purchase into months and it shows here." testId="due-installments-empty" />
        )}
        {items.length > 0 && list}
        {planCount > DUE_PAGE_SIZE && (
          <div className="px-4 py-3">
            <Pager
              total={planCount}
              page={planView.page}
              pageSize={DUE_PAGE_SIZE}
              onPage={(next) => setPageState('installments', { page: next, day: today })}
              label="Installments pages"
              testId="due-pager"
              disabled={plansPending}
            />
          </div>
        )}
      </>
    ),
  }

  const filterId = `${panelId}-filter`

  return (
    <section className="card" data-testid="due-section" data-limited-rows={LIMITED_ROWS} aria-labelledby={titleId}>
      <div className="flex flex-col gap-1 px-3 py-3 md:flex-row md:items-start md:justify-between md:gap-4 md:px-4">
        <h2 id={titleId} className="text-lg font-semibold text-ink">Due list</h2>
        <DueToPay by={addDays(today, TO_PAY_DAYS)} today={today} toPay={toPay} failed={entriesFailed || snapshotError !== undefined} />
      </div>
      {wide ? (
        <Tabs value={tab} onChange={onFilter} aria-labelledby={titleId} className="flex flex-nowrap gap-1 overflow-x-auto rounded-none border-t border-line p-1" data-testid="due-tabs">
          {TABS.map(({ id, label, slug, badgeTestId }) => {
            const badge = badges[id]
            return (
              <Tab
                key={id}
                value={id}
                id={tabId(id)}
                aria-controls={tabPanelId(id)}
                className="flex shrink-0 flex-auto items-center justify-between gap-1.5 whitespace-nowrap px-1.5 py-1.5 text-left text-sm focus-ring sm:gap-2 sm:px-3"
                data-testid={`due-tab-${slug}`}
              >
                <span>{label}</span>
                <span className="badge" data-testid={badgeTestId}>{badge.pending ? '…' : badge.count}</span>
              </Tab>
            )
          })}
        </Tabs>
      ) : (
        <div className="border-t border-line px-3 py-2">
          <Select
            label="Show"
            labelClassName="sr-only"
            id={filterId}
            value={tab}
            onChange={(picked) => onFilter(picked as DueTab)}
            choices={TABS.map(({ id, label }) => ({ value: id, label: `${label} (${badges[id].pending ? '…' : badges[id].count})` }))}
            className="select-field w-full focus-ring"
            data-testid="due-filter"
          />
        </div>
      )}
      <RefreshNotice
        className="mx-3 my-2"
        of={[
          ...lookups,
          { data: snapshot, failed: sourceError !== undefined, retrying: sourceFetching, retry: refetchSource },
          upcomingTxnView,
          plansView,
        ]}
      />
      {snapshotError && (
        <LoadFailed
          message="Could not load what is due."
          onRetry={refetchSource}
          retrying={sourceFetching}
          className="border-t border-line px-4 py-3"
          testId="due-load-failed"
        />
      )}
      {!snapshotError && (windowState.failed || linkedFailed) && (
        <p className="border-t border-line px-4 py-3 text-sm text-danger" role="alert" data-testid="due-pending-error">
          Could not load some pending transactions.
        </p>
      )}
      {TABS.map(({ id, slug }) => (
        <div
          key={id}
          {...(wide ? { role: 'tabpanel', 'aria-labelledby': tabId(id), tabIndex: 0 } : {})}
          id={tabPanelId(id)}
          hidden={tab !== id}
          className="border-t border-line focus-ring"
          data-testid={`due-panel-${slug}`}
        >
          {tab === id && panels[id]()}
        </div>
      ))}
      {hasMore && selectedUsesWindow && (
        <div className="border-t border-line px-4 py-3">
          <Button variant="secondary" onClick={loadMore} className={ROW_ACTION} data-testid="due-load-more">
            Load more
          </Button>
        </div>
      )}
      {actions.dialogs}
    </section>
  )
}
