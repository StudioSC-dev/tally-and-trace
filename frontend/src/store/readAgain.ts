import { isAction } from '@reduxjs/toolkit'
import type { Middleware, ThunkDispatch, UnknownAction } from '@reduxjs/toolkit'
import { accountingApi } from './api'

const { internal_getRTKQSubscriptions: getSubscriptions, removeQueryResult } = accountingApi.internalActions
const { invalidateTags, getRunningQueriesThunk } = accountingApi.util

const MUTATION_ANSWERS = ['fulfilled', 'rejected'].map((end) => `${accountingApi.reducerPath}/executeMutation/${end}`)
const REFUSED_READ = `${accountingApi.reducerPath}/executeQuery/rejected`

type CacheKey = Parameters<typeof removeQueryResult>[0]['queryCacheKey']

interface RefusedRead {
  meta: { condition?: boolean; arg: { queryCacheKey: CacheKey } }
}

/**
 * Reads once more when a save lands during a read of its data (STU-1006). RTK Query reads everything the save's tags
 * name again, but refuses to start a read that is already out, and that one may have been answered without the save.
 * Each read refused that way is made when the one that is out ends, however it ends and however many saves it missed.
 * With nobody left to read for, the answer is dropped instead, as RTK Query does when tags change, so a return asks anew.
 */
export const readAgain: Middleware = (api) => {
  const dispatch = api.dispatch as ThunkDispatch<unknown, unknown, UnknownAction>
  // A refused read counts only while a save's tags are handled: a Retry or a return to the tab may join the one that is out.
  let saved = false

  const note = (key: CacheKey): void => {
    const out = dispatch(getRunningQueriesThunk()).find((read) => read.queryCacheKey === key)
    if (out === undefined) return
    // After several saves the first of these starts the read, and the rest are refused because it is out.
    void out.then(() => {
      const { getSubscriptionCount } = dispatch(getSubscriptions()) as unknown as { getSubscriptionCount: (key: CacheKey) => number }
      if (getSubscriptionCount(key) > 0) void out.refetch()
      else dispatch(removeQueryResult({ queryCacheKey: key }))
    })
  }

  return (next) => (action) => {
    if (!isAction(action)) return next(action)
    if (saved && action.type === REFUSED_READ) {
      const { meta } = action as unknown as RefusedRead
      if (meta.condition) note(meta.arg.queryCacheKey)
    }
    const before = saved
    saved = invalidateTags.match(action) || MUTATION_ANSWERS.includes(action.type)
    try {
      return next(action)
    } finally {
      saved = before
    }
  }
}
