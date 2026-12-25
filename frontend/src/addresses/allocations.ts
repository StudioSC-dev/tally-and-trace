import { parseAllocationsTab } from '@tally-trace/shared'
import type { AllocationsTab, RecurringStatusFilter } from '@tally-trace/shared'
import { oneOf, positiveId, textParam } from '../utils/search'

/** The due list's filters other than its first, Due and overdue. */
const OTHER_DUE_TABS = ['not_posted', 'upcoming', 'subscriptions', 'installments'] as const
/** The due list's filters. */
export type DueTab = 'due' | (typeof OTHER_DUE_TABS)[number]

/** The choices the Allocations address carries (STU-971). */
export interface AllocationsSearch {
  tab?: AllocationsTab | 'recurring'
  /** The due list's filter (STU-993); absent for Due and overdue. */
  due?: Exclude<DueTab, 'due'>
  q?: string
  tag?: number
  /** The recurring list's one status and one account. An address from before had one of each for every kind: it filters nothing. */
  status?: Exclude<RecurringStatusFilter, 'all'>
  account?: number
  purchased?: true
}

export const readAllocations = (raw: Record<string, unknown>): AllocationsSearch => ({
  // `recurring` stays as written in the URL; the page maps it to the internal `subscriptions` tab.
  tab: raw.tab === 'recurring' ? 'recurring' : parseAllocationsTab(raw.tab),
  due: oneOf(raw.due, OTHER_DUE_TABS),
  q: textParam(raw.q),
  tag: positiveId(raw.tag),
  status: oneOf(raw.status, ['active', 'paused'] as const),
  account: positiveId(raw.account),
  purchased: raw.purchased === true ? true : undefined,
})
