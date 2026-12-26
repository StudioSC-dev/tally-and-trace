import { useCallback, useMemo } from 'react'
import { useGetAccountsQuery } from '../store/api'
import type { Account } from '../store/api'
import { viewKey } from '../store/visitCache'
import { ACTIVE_ACCOUNTS } from './useForecastTimeline'
import { useKept } from './useKept'

/** The accounts Quick balances reads, which decides when they are read again. Undefined until they are known. */
export const useListedAccounts = (): Account[] | undefined => useKept(viewKey('accounts', ACTIVE_ACCOUNTS), useGetAccountsQuery(ACTIVE_ACCOUNTS)).data?.items

/** Finds an account in that list. */
export function useListedAccount(): (id: number) => Account | undefined {
  const accounts = useListedAccounts()
  const byId = useMemo(() => new Map((accounts ?? []).map((account) => [account.id, account])), [accounts])
  return useCallback((id) => byId.get(id), [byId])
}
