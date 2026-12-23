import { useEffect, useRef } from 'react'
import { allow, isBlocked, isRefused, recall, refuse, remember } from '../store/visitCache'
import { apiErrorStatus } from '../utils/apiError'

/** What `useKept` reads from an RTK Query hook's result. */
export interface KeptSource<T> {
  currentData?: T
  error?: unknown
  isSuccess: boolean
  isFetching: boolean
  /** The request the state above describes. */
  requestId?: string
  refetch: () => unknown
}

export interface Kept<T> {
  /** The view's last figures: the current answer, else the one this visit last showed. */
  data: T | undefined
  /** `ready` has figures, `pending` shows the outline, `error` is a first load (or a refusal) with nothing to show. */
  phase: 'ready' | 'pending' | 'error'
  /** The server says the item is missing or access is denied. */
  refused: boolean
  /** The last read failed for a passing reason. */
  failed: boolean
  retrying: boolean
  retry: () => void
}

interface KeptOptions {
  /** The statuses that mean the figures may no longer be shown. */
  refusals?: readonly number[]
  /** Other views of the same item: refused, dropped and blocked with this one. */
  dropPrefix?: string
  /** `false` for a read with narrower access than the item: refused again, it does not block the item anew. */
  repeats?: boolean
}

const REFUSALS: readonly number[] = [403, 404]

/**
 * A query's figures for one view (`key`, from `viewKey`), kept on screen across refreshes and returns (STU-970).
 * `currentData`, never `data`: another filter, page or account must not show under this one.
 */
export function useKept<T>(key: string, query: KeptSource<T>, { refusals = REFUSALS, dropPrefix, repeats }: KeptOptions = {}): Kept<T> {
  const status = apiErrorStatus(query.error)
  const refused = status !== undefined && refusals.includes(status)
  if (refused) refuse(key, { prefix: dropPrefix, error: query.error, repeats })
  const fresh = !refused && query.isSuccess && !query.isFetching && query.currentData !== undefined
  // RTK may still hold an answer from before the item was refused, or join a request sent before it: neither shows.
  const blocked = !refused && isBlocked(key, dropPrefix ?? key, fresh ? query.requestId : undefined)
  if (fresh && !blocked) allow(key)

  let data: T | undefined
  if (!refused && !blocked && !isRefused(key)) {
    if (query.currentData !== undefined) remember(key, query.currentData)
    data = query.currentData ?? recall<T>(key)
  }

  // A blocked answer that settled would stay blocked: ask once more for each.
  const stale = blocked && query.isSuccess && !query.isFetching
  const { requestId, refetch } = query
  const asked = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!stale || asked.current === requestId) return
    asked.current = requestId
    void refetch()
  }, [stale, requestId, refetch])

  // RTK drops `error` only when a read works, so a notice stays up through a retry. Not `isSuccess` or `isError`:
  // with data cached, `isSuccess` turns true partway through a retry, and `isError` is false as soon as one starts.
  const errored = query.error !== undefined
  return {
    data,
    phase: data !== undefined ? 'ready' : errored && !query.isFetching ? 'error' : 'pending',
    refused,
    failed: errored && !refused,
    retrying: query.isFetching,
    retry: () => void query.refetch(),
  }
}
