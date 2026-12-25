// Every page a signed-in reader can open, with the routes they need over `mockHousehold` (STU-990). For the checks
// that hold on all of them: the bar, the avatar menu, what is marked, and the words.
import type { Page } from '@playwright/test'
import type { TagSummaryReport } from '@tally-trace/shared'
import { accountDetailRoutes, household, householdRoutes, householdViewRoutes, mockHousehold, tripTag } from './fixtures/household'
import type { HouseholdData } from './fixtures/household'
import { addRoutes, apiRoute } from './mockApi'
import type { ApiMock, ApiRoute } from './mockApi'

/** What shows where the reader is: a tab, the avatar on Settings, nothing on a tag. */
export type Marked = 'Home' | 'Accounts' | 'Activity' | 'Plans' | 'Forecast' | 'avatar' | 'nothing'

export interface EveryPage {
  name: string
  url: string
  marked: Marked
  /** The request the page can't show itself without, for the loading and failed states. */
  feed: string
}

const ACCOUNT_ID = 11

export const EVERY_PAGE: readonly EveryPage[] = [
  { name: 'Home', url: '/', marked: 'Home', feed: '/dashboard/snapshot' },
  { name: 'Accounts', url: '/accounts', marked: 'Accounts', feed: '/accounts/' },
  { name: 'Activity', url: '/transactions', marked: 'Activity', feed: '/transactions/' },
  { name: 'Plans', url: '/allocations', marked: 'Plans', feed: '/allocations/' },
  { name: 'Forecast', url: '/forecast', marked: 'Forecast', feed: '/forecast/timeline' },
  { name: 'one account', url: `/accounts/${ACCOUNT_ID}`, marked: 'Accounts', feed: `/accounts/${ACCOUNT_ID}` },
  { name: 'Household', url: '/accounts/household', marked: 'Accounts', feed: '/household/' },
  { name: 'a tag', url: `/tags/${tripTag.id}`, marked: 'nothing', feed: `/tags/${tripTag.id}/summary` },
  { name: 'Settings', url: '/settings', marked: 'avatar', feed: '/tags/' },
]

const tagReport: TagSummaryReport = {
  tag: { ...tripTag, archived: false },
  currency: 'PHP',
  transaction_count: 0,
  spent: '1234.00',
  money_in: '0.00',
  per_day: null,
  period: null,
  by_currency: [],
  by_category: [],
  by_account: [],
  transfer_count: 0,
  unposted_count: 0,
  unconverted_count: 0,
  rate_stale: false,
  items: [],
  row_labels: [],
}

const everyPageRoutes = (data: HouseholdData): ApiRoute[] => [
  ...householdViewRoutes(data),
  // Someone with no accounts can't open one.
  ...(data.accounts.some((a) => a.id === ACCOUNT_ID) ? accountDetailRoutes(data, ACCOUNT_ID) : []),
  apiRoute<TagSummaryReport>('GET', `/tags/${tripTag.id}/summary`, tagReport),
]

/** Answers every page above from `data` from now on, with one entry of `spent` on the tag: what a save has changed. */
export async function changeEveryPage(page: Page, data: HouseholdData, spent: string): Promise<void> {
  const tag = apiRoute<TagSummaryReport>('GET', `/tags/${tripTag.id}/summary`, { ...tagReport, transaction_count: 1, spent })
  await addRoutes(page, [...householdRoutes(data), ...everyPageRoutes(data), tag])
}

/** Signs in as the household's user with the routes of every page above. */
export async function mockEveryPage(page: Page, data: HouseholdData = household): Promise<ApiMock> {
  await mockHousehold(page, data)
  return addRoutes(page, everyPageRoutes(data))
}
