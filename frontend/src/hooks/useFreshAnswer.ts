import { useEffect, useState } from 'react'

interface AskedQuery {
  isFetching: boolean
  isSuccess: boolean
  isError?: boolean
  requestId?: string | undefined
}

/** Whether a query's settled answer, good or bad, is to a request seen on its way while the component was mounted. */
function useAskedHere({ isFetching, requestId }: AskedQuery): boolean {
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set())
  useEffect(() => {
    if (isFetching && requestId !== undefined) setSeen((known) => (known.has(requestId) ? known : new Set(known).add(requestId)))
  }, [isFetching, requestId])
  return !isFetching && requestId !== undefined && seen.has(requestId)
}

/**
 * True once a query's answer for its current arguments comes from a request seen in flight while the dialog was open,
 * and it succeeded (or the query is skipped). A cached answer, such as the plain listing read after a refused
 * `include`, does not count until its own refetch lands. A reopened refused draft waits for this on every query it
 * reads, so it never judges the draft against cached data.
 */
export function useFreshAnswer(query: AskedQuery, skip: boolean): boolean {
  const asked = useAskedHere(query)
  return skip || (asked && query.isSuccess)
}

/** True once a request seen in flight while the dialog was open has failed. */
export function useFreshFailure(query: AskedQuery): boolean {
  const asked = useAskedHere(query)
  return asked && query.isError === true
}
