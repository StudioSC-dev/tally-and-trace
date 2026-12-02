import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useDispatch } from 'react-redux'
import type { Account } from '@tally-trace/shared'
import { accountingApi } from '../../store/api'
import type { AppDispatch } from '../../store'

/**
 * Accounts by id, for the logos beside account names (STU-813): an account in `known` (a list the page already
 * loaded) is read from it; any other id in `ids` is fetched once through the account detail API, and the answer is
 * kept, so rows naming the same account share one request. `ids` should hold only ids the caller can see (a redacted
 * account has none). Nothing is fetched until `known` has loaded.
 *
 * The lookup returns the account, or undefined while it is unknown, still loading or its request failed.
 */
export function useAccountLookup(
  known: readonly Account[] | undefined,
  ids: readonly (number | null | undefined)[],
): (id: number | null | undefined) => Account | undefined {
  const dispatch = useDispatch<AppDispatch>()
  const [fetched, setFetched] = useState<ReadonlyMap<number, Account | null>>(() => new Map())
  const asked = useRef(new Set<number>())
  const byId = useMemo(() => new Map((known ?? []).map((account) => [account.id, account] as const)), [known])
  // One stable key for the ids, so a new array with the same ids asks for nothing.
  const wanted = useMemo(
    () => [...new Set(ids.filter((id): id is number => id != null))].sort((a, b) => a - b).join(','),
    [ids],
  )

  useEffect(() => {
    if (known === undefined || wanted === '') return
    for (const id of wanted.split(',').map(Number)) {
      if (byId.has(id) || asked.current.has(id)) continue
      asked.current.add(id)
      // Unsubscribed: the answer is kept here, so a later save does not refetch it.
      dispatch(accountingApi.endpoints.getAccount.initiate(id, { subscribe: false }))
        .unwrap()
        .then((account) => setFetched((prev) => new Map(prev).set(id, account)))
        .catch(() => setFetched((prev) => new Map(prev).set(id, null)))
    }
  }, [byId, dispatch, known, wanted])

  return useCallback(
    (id: number | null | undefined) => (id == null ? undefined : byId.get(id) ?? fetched.get(id) ?? undefined),
    [byId, fetched],
  )
}
