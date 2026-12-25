import { useEffect, useMemo, useRef, useState } from 'react'
import { useUpdateAccountMutation } from '../store/api'
import type { Account } from '../store/api'
import { isAccountActive } from '../utils/accountActive'
import { apiErrorMessage } from '../utils/apiError'
import { useLatestRef } from './useRequestGeneration'
import { useSaving } from './useSaving'

/** One place for this save's state, so that it outlives the page it was made on. */
const SHARED = { fixedCacheKey: 'account-active' }

/**
 * Making an account active or inactive, one save at a time. `account` is as it was until the reply, then as the server
 * left it, while the page's own read is on its way. A refusal leaves it alone and says why.
 */
export function useAccountActive(record: Account) {
  const [updateAccount] = useUpdateAccountMutation(SHARED)
  const { saving, save } = useSaving()
  // What the last save returned, until the page has read the account again.
  const [saved, setSaved] = useState<{ over: Account; active: boolean } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const active = saved?.over === record ? saved.active : isAccountActive(record)
  const account = useMemo(() => (active === isAccountActive(record) ? record : { ...record, is_active: active }), [record, active])

  const toggle = () =>
    save(async () => {
      setError(null)
      try {
        await updateAccount({ id: record.id, data: { is_active: !active } }).unwrap()
        setSaved({ over: record, active: !active })
      } catch (caught) {
        setError(apiErrorMessage(caught) || 'Could not update the account. Please try again.')
      }
    })

  return { account, active, saving, error, toggle }
}

/**
 * Runs `reload` when a change of Active settles after the page it was made on was left: for a list a page holds itself,
 * which the tags of that save don't reach. `reload` is given a number of its own, for `usePageReads`.
 */
export function useAfterAccountActive(reload: (save: number) => void): void {
  const [, { isSuccess, fulfilledTimeStamp }] = useUpdateAccountMutation(SHARED)
  const settled = isSuccess ? fulfilledTimeStamp : undefined
  const seen = useRef(settled)
  const latest = useLatestRef(reload)
  useEffect(() => {
    if (settled === undefined || settled === seen.current) return
    seen.current = settled
    latest.current(settled)
  }, [settled, latest])
}
