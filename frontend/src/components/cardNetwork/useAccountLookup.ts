import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useDispatch } from 'react-redux'
import type { Account } from '@tally-trace/shared'
import { accountingApi } from '../../store/api'
import type { AppDispatch } from '../../store'

/**
 * Accounts by id, for the logos beside account names (STU-813): an account in `known` (a list the page already
 * loaded) is read from it; any other id in `ids` is fetched through the account detail API once for each `answer` of
 * the data that names it (the request that answer came from), so rows naming the same account share one request.
 * An account fetched under an earlier answer is not shown: a lookup never outlives the data it came from, so a card
 * the caller may no longer read (a 404 or 403, once it is deactivated or no longer shared) loses its logo with the
 * data's next answer. While the data is fetched again (`answer` undefined) the last answer's accounts stay. `ids`
 * should hold only ids the caller can see (a redacted account has none). Nothing is fetched until `known` has loaded.
 *
 * The lookup returns the account, or undefined while it is unknown, still loading or its request failed.
 */
export function useAccountLookup(
  known: readonly Account[] | undefined,
  ids: readonly (number | null | undefined)[],
  answer: string | undefined,
): (id: number | null | undefined) => Account | undefined {
  const dispatch = useDispatch<AppDispatch>()
  // Each fetched account with the answer it was fetched under; null when its request failed.
  const [fetched, setFetched] = useState<ReadonlyMap<number, { answer: string; account: Account | null }>>(() => new Map())
  // The answer each id was last asked for under.
  const asked = useRef(new Map<number, string>())
  // The latest answer, kept while the data is fetched again.
  const [current, setCurrent] = useState(answer)
  if (answer !== undefined && answer !== current) setCurrent(answer)
  const byId = useMemo(() => new Map((known ?? []).map((account) => [account.id, account] as const)), [known])
  // One stable key for the ids, so a new array with the same ids asks for nothing.
  const wanted = useMemo(
    () => [...new Set(ids.filter((id): id is number => id != null))].sort((a, b) => a - b).join(','),
    [ids],
  )

  useEffect(() => {
    if (known === undefined || current === undefined || wanted === '') return
    for (const id of wanted.split(',').map(Number)) {
      if (byId.has(id) || asked.current.get(id) === current) continue
      asked.current.set(id, current)
      // Unsubscribed, so a later save does not refetch it, and asked of the API each time, never a cached answer.
      const keep = (account: Account | null) => {
        if (asked.current.get(id) === current) setFetched((prev) => new Map(prev).set(id, { answer: current, account }))
      }
      dispatch(accountingApi.endpoints.getAccount.initiate(id, { subscribe: false, forceRefetch: true }))
        .unwrap()
        .then(keep)
        .catch(() => keep(null))
    }
  }, [byId, current, dispatch, known, wanted])

  return useCallback(
    (id: number | null | undefined) => {
      if (id == null) return undefined
      const entry = fetched.get(id)
      return byId.get(id) ?? (entry !== undefined && entry.answer === current ? entry.account ?? undefined : undefined)
    },
    [byId, current, fetched],
  )
}
