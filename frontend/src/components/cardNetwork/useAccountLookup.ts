import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useDispatch, useStore } from 'react-redux'
import { QueryStatus } from '@reduxjs/toolkit/query'
import type { Account } from '@tally-trace/shared'
import { accountingApi } from '../../store/api'
import type { AppDispatch, RootState } from '../../store'

/**
 * Accounts by id, for the logos beside account names (STU-813): an account in `known` (a list the page already
 * loaded) is read from it; any other id in `ids` is fetched through the account detail API once for each `answer` of
 * the data that names it (the request that answer came from), so rows naming the same account share one request.
 * An account fetched under an earlier answer is not shown: a lookup never outlives the data it came from, so a card
 * the caller may no longer read (a 404 or 403, once it is deactivated or no longer shared) loses its logo with the
 * data's next answer. While the data is fetched again (`answer` undefined) the last answer's accounts stay. `ids`
 * should hold only ids the caller can see (a redacted account has none). Nothing is fetched until `known` has loaded.
 *
 * An answer's request for an id can find one made under an earlier answer still in flight (STU-816). The API cache
 * then skips the new request and hands back the earlier one's result, which may predate the data. So the lookup waits
 * for that request, ignores its result, and asks again, but only while the ask still stands: the hook is mounted, its
 * latest answer is still the one asked under, and the id is still wanted and still not in `known`. When that request
 * settles while the cache still holds the id as pending (a request the cache no longer tracks, after a save dropped the
 * entry mid-flight), the lookup asks again only once the entry leaves pending, never straight away. The store can
 * hold a newer answer before the page renders it: `newest` reads the latest successful answer the store holds, even
 * while a later request is out (undefined when there is none), and an ask made under any other answer then lapses,
 * leaving the newer answer to ask.
 *
 * The lookup returns the account, or undefined while it is unknown, still loading or its request failed.
 */
export function useAccountLookup(
  known: readonly Account[] | undefined,
  ids: readonly (number | null | undefined)[],
  answer: string | undefined,
  newest: () => string | undefined,
): (id: number | null | undefined) => Account | undefined {
  const dispatch = useDispatch<AppDispatch>()
  const store = useStore<RootState>()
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
  const wantedIds = useMemo(() => new Set(wanted === '' ? [] : wanted.split(',').map(Number)), [wanted])

  // What the latest commit saw, read by an ask that waited. Written at commit, never during a render, so a render React
  // abandons changes nothing.
  const latest = useRef({ answer: current, wanted: wantedIds, byId, newest })
  useLayoutEffect(() => {
    latest.current = { answer: current, wanted: wantedIds, byId, newest }
  })
  const mounted = useRef(false)
  // The store subscriptions of asks waiting for a pending entry to settle, each its own unsubscribe.
  const waits = useRef(new Set<() => void>())
  useEffect(() => {
    mounted.current = true
    const pending = waits.current
    return () => {
      mounted.current = false
      for (const stop of pending) stop()
      pending.clear()
    }
  }, [])

  useEffect(() => {
    if (known === undefined || current === undefined || wantedIds.size === 0) return
    const ask = (id: number, under: string) => {
      // Unsubscribed, so a later save does not refetch it, and asked of the API each time, never a cached answer.
      const request = dispatch(accountingApi.endpoints.getAccount.initiate(id, { subscribe: false, forceRefetch: true }))
      if (accountingApi.endpoints.getAccount.select(id)(store.getState()).requestId !== request.requestId) {
        // Skipped: a request made under an earlier answer is in flight. Its result is not this answer's; once it
        // settles, ask again if the ask still stands.
        const stands = () => {
          const now = latest.current
          // The store can hold a newer answer than the latest commit saw; that answer asks for itself once rendered.
          const ahead = now.newest()
          if (ahead !== undefined && ahead !== under) return false
          return mounted.current && now.answer === under && now.wanted.has(id) && !now.byId.has(id)
        }
        const pending = () => accountingApi.endpoints.getAccount.select(id)(store.getState()).status === QueryStatus.pending
        const again = () => {
          if (!stands()) return
          if (!pending()) return ask(id, under)
          // Still pending: a request the cache no longer tracks, so asking now would be skipped and settle at once,
          // over and over. Wait for the entry to leave pending (or for the ask to lapse), then ask.
          const stop = store.subscribe(() => {
            if (stands() && pending()) return
            stop()
            waits.current.delete(stop)
            if (stands()) ask(id, under)
          })
          waits.current.add(stop)
        }
        request.then(again, again)
        return
      }
      const keep = (account: Account | null) => {
        if (asked.current.get(id) === under) setFetched((prev) => new Map(prev).set(id, { answer: under, account }))
      }
      request
        .unwrap()
        .then(keep)
        .catch(() => keep(null))
    }
    for (const id of wantedIds) {
      if (byId.has(id) || asked.current.get(id) === current) continue
      asked.current.set(id, current)
      ask(id, current)
    }
  }, [byId, current, dispatch, known, store, wantedIds])

  return useCallback(
    (id: number | null | undefined) => {
      if (id == null) return undefined
      const entry = fetched.get(id)
      return byId.get(id) ?? (entry !== undefined && entry.answer === current ? entry.account ?? undefined : undefined)
    },
    [byId, current, fetched],
  )
}
