// The recent entries of the form for a new entry (STU-996): asked for once as it opens, and kept for the visit. A form
// shows the last answer's and keeps them, so that nothing moves under a finger; the newer answer is the next form's.
import { useCallback, useEffect, useState } from 'react'
import { useDispatch } from 'react-redux'
import { useLatestRef } from '../../hooks/useRequestGeneration'
import type { AppDispatch } from '../../store'
import { accountingApi } from '../../store/api'
import type { Transaction } from '../../store/api'
import { currentSessionGeneration } from '../../store/baseQuery'
import { orderNow, recall, remember, viewKey } from '../../store/visitCache'
import { recentEntriesOf } from './recentEntries'
import type { RecentEntry, RecentUsable } from './recentEntries'

const LAST_ANSWER = viewKey('recentEntries')

interface Answer {
  rows: Transaction[]
  /** When it was asked for: one that comes after a newer one's answer is dropped. */
  asked: number
}

/** Each opening asks for itself, also while an earlier one's request is still out. */
const ask = (asked: number) =>
  accountingApi.endpoints.getTransactions.initiate(
    { entered_by: 'me', transaction_types: ['debit'], is_posted: true, limit: 20, afterSave: asked },
    { subscribe: false },
  )

/** `waiting`: no answer yet this visit, so the place is held for this one's. */
export type RecentShown = RecentEntry[] | 'waiting'

/** `shown` is nothing when the form has no row of them: the last answer gave none. */
export function useRecentEntries(usable: RecentUsable): { shown: RecentShown | undefined; open: () => void } {
  const dispatch = useDispatch<AppDispatch>()
  const [opening, setOpening] = useState(0)
  const [shown, setShown] = useState<RecentShown>()
  const now = useLatestRef(usable)

  const open = useCallback(() => {
    const last = recall<Answer>(LAST_ANSWER)
    const kept = last && recentEntriesOf(last.rows, now.current)
    // A place that was held stays, also when nothing comes for it.
    setShown(kept?.length === 0 ? undefined : kept ?? 'waiting')
    setOpening((n) => n + 1)
  }, [now])

  useEffect(() => {
    if (opening === 0) return
    let current = true
    const show = (rows: Transaction[]) => {
      if (current) setShown((was) => (was === 'waiting' ? recentEntriesOf(rows, now.current) : was))
    }
    const visit = currentSessionGeneration()
    const asked = orderNow()
    dispatch(ask(asked)).unwrap().then(
      ({ items }) => {
        if ((recall<Answer>(LAST_ANSWER)?.asked ?? 0) < asked) remember<Answer>(LAST_ANSWER, { rows: items, asked }, visit)
        show(items)
      },
      () => show([]),
    )
    return () => {
      current = false
    }
  }, [opening, dispatch, now])

  return { shown, open }
}
