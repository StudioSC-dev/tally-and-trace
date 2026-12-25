import { useEffect, useMemo, useRef } from 'react'
import { shallowEqual, useDispatch, useSelector } from 'react-redux'
import type { Account } from '@tally-trace/shared'
import { accountingApi } from '../../store/api'
import type { AppDispatch, RootState } from '../../store'
import { isRefusal } from '../../utils/apiError'

const { initiate, select } = accountingApi.endpoints.getAccount

/**
 * The accounts in `ids` that the page's list lacks (inactive, or past its first 100), each asked for by itself and read
 * again as any other read is. `waiting` until every one has answered or failed. One that failed, or that this person may
 * not see, is left out of `found`, and reading it again holds nothing up.
 */
export function useMissingAccounts(ids: readonly number[]): { found: ReadonlyMap<number, Account>; waiting: boolean } {
  const dispatch = useDispatch<AppDispatch>()
  // One stable key, so that a new array with the same ids asks for nothing.
  const wanted = [...new Set(ids)].sort((a, b) => a - b).join(',')
  const wantedIds = useMemo(() => (wanted === '' ? [] : wanted.split(',').map(Number)), [wanted])
  // A visit to the page asks for each once, whatever the cache holds.
  const asked = useRef(new Set<number>())
  useEffect(() => {
    const reads = wantedIds.map((id) => {
      const read = dispatch(initiate(id, { forceRefetch: !asked.current.has(id) }))
      asked.current.add(id)
      return read
    })
    return () => reads.forEach((read) => read.unsubscribe())
  }, [dispatch, wantedIds])

  // For each id the account, null when there is none to show, or undefined before the first answer.
  const answers = useSelector(
    (state: RootState) =>
      wantedIds.map((id) => {
        const { data, error } = select(id)(state)
        return isRefusal(error) ? null : data ?? (error === undefined ? undefined : null)
      }),
    shallowEqual,
  )
  const found = useMemo(() => new Map(answers.flatMap((account) => (account ? [[account.id, account] as const] : []))), [answers])
  return { found, waiting: answers.includes(undefined) }
}
