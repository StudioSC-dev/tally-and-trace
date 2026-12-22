import { useKept } from '../../hooks/useKept'
import type { Kept, KeptSource } from '../../hooks/useKept'
import { viewKey } from '../../store/visitCache'

/** One Household section's figures. A refusal (the share is gone) drops every section of that Household. */
export function useHouseholdKept<T>(sharerId: number, name: string, args: unknown, query: KeptSource<T>): Kept<T> {
  const prefix = `household:${sharerId}:`
  return useKept(`${prefix}${viewKey(name, args)}`, query, { dropPrefix: prefix })
}
