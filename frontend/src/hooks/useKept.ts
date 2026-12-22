import { allow, isRefused, recall, refuse, remember } from '../store/visitCache'
import { apiErrorStatus } from '../utils/apiError'

/** What `useKept` reads from an RTK Query hook's result. */
export interface KeptSource<T> {
  currentData?: T
  error?: unknown
  isSuccess: boolean
  isFetching: boolean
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
  /** Other views of the same item, dropped with this one. */
  dropPrefix?: string
}

const REFUSALS: readonly number[] = [403, 404]

/**
 * A query's figures for one view (`key`, from `viewKey`), kept on screen across refreshes and returns (STU-970).
 * `currentData`, never `data`: another filter, page or account must not show under this one.
 */
export function useKept<T>(key: string, query: KeptSource<T>, { refusals = REFUSALS, dropPrefix }: KeptOptions = {}): Kept<T> {
  const status = apiErrorStatus(query.error)
  const refused = status !== undefined && refusals.includes(status)
  if (refused) refuse(key, dropPrefix)
  else if (query.isSuccess && !query.isFetching && query.currentData !== undefined) allow(key)

  let data: T | undefined
  if (!refused && !isRefused(key)) {
    if (query.currentData !== undefined) remember(key, query.currentData)
    data = query.currentData ?? recall<T>(key)
  }

  // RTK keeps `error` while a retry is in flight, so a notice stays up until a read works.
  const errored = query.error !== undefined && !query.isSuccess
  return {
    data,
    phase: data !== undefined ? 'ready' : errored && !query.isFetching ? 'error' : 'pending',
    refused,
    failed: errored && !refused,
    retrying: query.isFetching,
    retry: () => void query.refetch(),
  }
}
