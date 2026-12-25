import { KIND_ORDER, parseAllocationsTab } from '@tally-trace/shared'
import type { AllocationsTab, KindGroupKey, RecurringStatusFilter } from '@tally-trace/shared'
import { oneOf, positiveId, textParam } from '../utils/search'

/** The due list's filters other than its first, Due and overdue. */
const OTHER_DUE_TABS = ['not_posted', 'upcoming', 'subscriptions', 'installments'] as const
/** The due list's filters. */
export type DueTab = 'due' | (typeof OTHER_DUE_TABS)[number]

/** The choices the Allocations address carries (STU-971). Each section's filters are keyed by its kind. */
export interface AllocationsSearch {
  tab?: AllocationsTab | 'recurring'
  /** The due list's filter (STU-993); absent for Due and overdue. */
  due?: Exclude<DueTab, 'due'>
  q?: string
  tag?: number
  status?: Partial<Record<KindGroupKey, Exclude<RecurringStatusFilter, 'all'>>>
  account?: Partial<Record<KindGroupKey, number>>
  purchased?: true
}

/** The per-section values `read` accepts, or undefined for none. */
function bySection<T>(value: unknown, read: (item: unknown) => T | undefined): Partial<Record<KindGroupKey, T>> | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const raw = value as Record<string, unknown>
  const found: Partial<Record<KindGroupKey, T>> = {}
  for (const key of KIND_ORDER) {
    const item = read(raw[key])
    if (item !== undefined) found[key] = item
  }
  return Object.keys(found).length > 0 ? found : undefined
}

export const readAllocations = (raw: Record<string, unknown>): AllocationsSearch => ({
  // `recurring` stays as written in the URL; the page maps it to the internal `subscriptions` tab.
  tab: raw.tab === 'recurring' ? 'recurring' : parseAllocationsTab(raw.tab),
  due: oneOf(raw.due, OTHER_DUE_TABS),
  q: textParam(raw.q),
  tag: positiveId(raw.tag),
  status: bySection(raw.status, (item) => oneOf(item, ['active', 'paused'] as const)),
  account: bySection(raw.account, positiveId),
  purchased: raw.purchased === true ? true : undefined,
})
