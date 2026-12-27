import { useEffect, useRef, useState } from 'react'

interface AskedQuery {
  isFetching: boolean
  isSuccess: boolean
  isError?: boolean
  requestId?: string | undefined
  originalArgs?: unknown
}

/**
 * Whether a query's settled answer, good or bad, is to a request made while the component was mounted: one seen on its
 * way, or one that came after another answer to the same question (or after none). The store may tell of a request a
 * frame late, and a quick answer is then never seen on its way.
 */
function useAskedHere({ isFetching, requestId, originalArgs }: AskedQuery): boolean {
  const [asked, setAsked] = useState<ReadonlySet<string>>(() => new Set())
  const before = useRef<{ requestId: string | undefined; question: string } | null>(null)
  const question = JSON.stringify(originalArgs) ?? ''
  useEffect(() => {
    const last = before.current
    before.current = { requestId, question }
    if (requestId === undefined) return
    const followed = last !== null && last.requestId !== requestId && (last.requestId === undefined || last.question === question)
    if (isFetching || followed) setAsked((known) => (known.has(requestId) ? known : new Set(known).add(requestId)))
  }, [isFetching, requestId, question])
  return !isFetching && requestId !== undefined && asked.has(requestId)
}

/**
 * True once a query's answer for its current arguments comes from a request made while the dialog was open, and it
 * succeeded (or the query is skipped). A cached answer, such as the plain listing read after a refused
 * `include`, does not count until its own refetch lands. A reopened refused draft waits for this on every query it
 * reads, so it never judges the draft against cached data.
 */
export function useFreshAnswer(query: AskedQuery, skip: boolean): boolean {
  const asked = useAskedHere(query)
  return skip || (asked && query.isSuccess)
}

/** True once a request made while the dialog was open has failed. */
export function useFreshFailure(query: AskedQuery): boolean {
  const asked = useAskedHere(query)
  return asked && query.isError === true
}
