import { useCallback, useMemo } from 'react'
import { useGetAccountsQuery } from '../store/api'
import type { Account } from '../store/api'
import { viewKey } from '../store/visitCache'
import { ACTIVE_ACCOUNTS } from './useForecastTimeline'
import { useKept } from './useKept'

/** Finds an account in the list Quick balances reads, which decides when it is read again. */
export function useListedAccount(): (id: number) => Account | undefined {
  const { data } = useKept(viewKey('accounts', ACTIVE_ACCOUNTS), useGetAccountsQuery(ACTIVE_ACCOUNTS))
  const byId = useMemo(() => new Map((data?.items ?? []).map((account) => [account.id, account])), [data])
  return useCallback((id) => byId.get(id), [byId])
}
