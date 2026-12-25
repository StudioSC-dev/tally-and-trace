import { useEffect, useState } from 'react'
import type { DashboardDue } from '@tally-trace/shared'
import { useGetDashboardDueQuery } from '../store/api'
import { apiErrorMessage, apiErrorStatus } from '../utils/apiError'
import { useFreshAnswer, useFreshFailure } from './useFreshAnswer'

interface Options<T extends object> {
  /**
   * What the due list showed as the form opened; `'read'` when the opener holds no list, so the form reads it; absent
   * when the payment isn't made from the list, and then says nothing of it.
   */
  given: T | 'read' | undefined
  /** Read the list again whatever is cached: a refused payment is checked against what is owed now. */
  afresh: boolean
  pick: (due: DashboardDue) => T
  /** What a list without a row for it says. */
  none: T
}

export interface DueAtOpen<T> {
  /** What the list showed, or null while it is being read. */
  due: T | null
  /** Why the list couldn't be read; `due` then says there is no row. An API without the list is no error. */
  error: string | null
}

export interface DueRead<T> extends DueAtOpen<T> {
  /** Reads the list again after an error, which stays until there is an answer. */
  retry: () => void
  retrying: boolean
}

/**
 * What the due list showed for a payment as its form opened (STU-993). It is read once and kept: a payment says what the
 * person was looking at, and a list refreshed under the open form is not what they pressed on.
 */
export function useDueAtOpen<T extends object>({ given, afresh, pick, none }: Options<T>): DueRead<T> {
  const query = useGetDashboardDueQuery(undefined, { skip: given !== 'read', refetchOnMountOrArgChange: afresh })
  const [kept, setKept] = useState<DueAtOpen<T>>(() => ({ due: given === undefined ? none : given === 'read' ? null : given, error: null }))
  const [retrying, setRetrying] = useState(false)
  const answered = useFreshAnswer(query, !afresh)
  const failedAfresh = useFreshFailure(query)
  const data = query.currentData
  const failed = afresh ? failedAfresh : query.isError && data === undefined
  useEffect(() => {
    if (kept.due !== null && !retrying) return
    if (failed) {
      const error = apiErrorStatus(query.error) === 404 ? null : apiErrorMessage(query.error) || "Couldn't load what is due."
      setKept({ due: none, error })
      setRetrying(false)
    } else if (answered && data !== undefined) {
      setKept({ due: pick(data), error: null })
      setRetrying(false)
    }
  }, [kept.due, retrying, failed, answered, data, query.error, pick, none])
  const retry = () => {
    void query.refetch()
    setRetrying(true)
  }
  return { ...kept, retry, retrying }
}
