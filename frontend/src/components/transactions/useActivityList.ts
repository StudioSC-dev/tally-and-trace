import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSelector } from 'react-redux'
import { listBounds, pageWindow } from '@tally-trace/shared'
import { useLazyGetTransactionsQuery } from '../../store/api'
import type { Transaction } from '../../store/api'
import type { RootState } from '../../store'
import { currentSessionGeneration } from '../../store/baseQuery'
import { recall, refuse, remember, viewKey } from '../../store/visitCache'
import { apiErrorStatus } from '../../utils/apiError'
import { usePageReads } from '../../hooks/useAfterSaves'
import { useLatestRef, useRequestGeneration } from '../../hooks/useRequestGeneration'
import { rangeParams } from './useActivityFilters'
import type { ActivityFilterState, TransactionQuery } from './useActivityFilters'

export const PAGE_SIZES = [25, 50, 100] as const
export type PageSize = (typeof PAGE_SIZES)[number]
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

/** One page of the list, as it was answered, with the outbox drain it was asked after. */
export interface ListPage {
  items: Transaction[]
  total: number
  drainSeq: number
}

interface Sources {
  filters: ActivityFilterState
  /** The day the list ends on: Manila's, the server's day. */
  partitionDay: string
  isAuthenticated: boolean
}

/** Activity's list under its filters: one page of rows, how its read went, and the ways to another page. */
export function useActivityList({ filters, partitionDay, isAuthenticated }: Sources) {
  const { searchTerm, selectedAccountIds, selectedCategoryNames, filterUncategorized, enteredBy, selectedTypes, selectedTag, startDate, endDate } = filters
  const [triggerTransactions] = useLazyGetTransactionsQuery()
  const beginTransactionsRequest = useRequestGeneration()
  const readPage = usePageReads()
  // The last page loaded here, under the filters and page it was asked for. Another selection's rows never show: a
  // view not loaded yet reads this visit's memory, and else shows the outline.
  const [loaded, setLoaded] = useState<{ key: string; page: ListPage } | null>(null)
  // Whether the list reflects its latest request. A failure keeps the rows already on screen and never turns them
  // into an empty list.
  const [mainCurrent, setMainCurrent] = useState(false)
  // The view whose last load failed.
  const [failedKey, setFailedKey] = useState<string | null>(null)
  const [isMainLoading, setIsMainLoading] = useState(false)
  const drainSeq = useSelector((state: RootState) => state.outbox.drainSeq)
  const drainSeqRef = useLatestRef(drainSeq)
  const [mountDrainSeq] = useState(drainSeq)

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
  // The search each list last answered, rows or failure. Until it is the one in the box, the list says it is updating,
  // from the first key (STU-1003), so the pause before the request is covered as well as the request.
  const [listAnswered, setListAnswered] = useState(() => searchTerm.trim())
  const countedKey = useMemo(
    () => JSON.stringify([startDate, endDate, selectedAccountIds, selectedCategoryNames, filterUncategorized, enteredBy, selectedTypes, effectiveSearch, selectedTag ?? null, partitionDay]),
    [startDate, endDate, selectedAccountIds, selectedCategoryNames, filterUncategorized, enteredBy, selectedTypes, effectiveSearch, selectedTag, partitionDay]
  )
  const filterKey = `${countedKey}|${pageSize}`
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
  // The count belongs to the filters, not the page or its size, so the pager stays while other rows load.
  const knownTotal = useRef<{ countedKey: string; total: number } | undefined>(undefined)
  if (shown) knownTotal.current = { countedKey, total: shown.total }
  const totalTransactions = shown?.total ?? (knownTotal.current?.countedKey === countedKey ? knownTotal.current.total : 0)
  // The outbox drain the rows on screen were loaded under: a save finished since then still shows as "Saving…".
  const listDrainSeq = shown?.drainSeq ?? loaded?.page.drainSeq ?? mountDrainSeq
  const listError = failedKey === requestKey
  // "Updating..." is for a refresh of rows on screen; a first load shows the outline.
  const isRefreshing = isMainLoading && shown !== undefined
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

  const loadTransactions = useCallback(
    async (save?: number) => {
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
        setListAnswered(effectiveSearch)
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
        const params = { ...filterParams, ...rangeParams(bounds.main), limit: pageSize, offset }
        const result = await readPage((afterSave) => triggerTransactions({ ...params, afterSave }).unwrap(), save)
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
        // Refused rows are dropped, and their count; any other failure keeps them.
        const status = apiErrorStatus(error)
        if (status === 403 || status === 404) {
          refuse(key)
          knownTotal.current = undefined
          setLoaded(null)
        }
        setFailedKey(requestKey)
        setListAnswered(effectiveSearch)
      } finally {
        if (isCurrent() && !refetching) setIsMainLoading(false)
      }
    },
    [beginTransactionsRequest, bounds.main, drainSeqRef, effectiveSearch, filterKey, filterParams, goToPage, isAuthenticated, page, pageSize, readPage, triggerTransactions]
  )

  return {
    transactions, total: totalTransactions, loaded: shown !== undefined,
    page, goToPage, pageSize, setPageSize,
    bounds: bounds.main, filterParams,
    /** The search the rows are for; what is still being typed is not in it. */
    search: effectiveSearch,
    /** The outbox drain the rows on screen were loaded under. */
    listDrainSeq,
    /** Whether the list reflects its latest request. */
    listsCurrent: mainCurrent,
    failed: listError, isRefreshing, listAnswered,
    loadTransactions,
  }
}
