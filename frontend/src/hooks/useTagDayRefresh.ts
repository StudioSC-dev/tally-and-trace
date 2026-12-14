import { useDispatch } from 'react-redux'
import { accountingApi } from '../store/api'
import type { AppDispatch } from '../store'
import { useManilaDay } from './useManilaDay'

/**
 * A temporary tag with an end date archives itself at Manila midnight, with no write: the server works the flag out
 * when it builds a response. Nothing else refetches the tags within a session, so when the Manila day changes this
 * drops the cached tags and the records that carry them, and every subscribed page reads them again. It adds no
 * reads within a day. A tag read already in flight at midnight is not refetched by an invalidation and would land
 * as a pre-midnight answer, so once that tag read settles the same tags are invalidated again.
 */
export function useTagDayRefresh() {
  const dispatch = useDispatch<AppDispatch>()
  useManilaDay(() => {
    const invalidate = () => dispatch(accountingApi.util.invalidateTags(['Tag', 'Account', 'Transaction', 'BudgetEntry', 'Due']))
    // Only the tag list matters here: it is what the pickers judge by, and the records re-read with it.
    const pending = dispatch(accountingApi.util.getRunningQueryThunk('getTags', undefined))
    invalidate()
    if (pending) void pending.then(invalidate, invalidate)
  })
}
