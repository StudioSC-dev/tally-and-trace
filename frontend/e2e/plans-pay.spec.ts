// STU-993: paying from Plans. The due list leads the Recurring tab; its payments say what the person was looking at, a
// refused one shows what is owed now, and Edit in its message opens the form there from any page. The server here keeps
// keys as `backend/app/core/idempotency.py` does and refuses as `backend/app/services/due_confirmation.py` does. Every
// figure is made up.
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { DashboardDue, PostDueInstallmentsResult } from '@tally-trace/shared'
import { household, householdDialogRoutes, householdSaveRoutes, mockHousehold, withInstallmentReview, withNothingDue } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes, apiRoute } from './support/mockApi'
import type { ApiMock } from './support/mockApi'
import { DUE_URL, expandDue } from './support/transactions'

test.use({ locale: 'en-US' })

const tabButton = (page: Page, name: string) => page.locator('main').getByRole('button', { name, exact: true })
const bar = (page: Page, name: string) => page.locator('nav').getByRole('link', { name, exact: true }).filter({ visible: true }).first()

// ─── AC2 ────────────────────────────────────────────────────────────────────────────────────────

test('due installments', async ({ page }) => {
  const POST_ON_OPEN = '/budget-entries/post-due-installments'
  const base = withInstallmentReview(withNothingDue(household))
  const postable: NonNullable<DashboardDue['installment_auto_post']>[number] = {
    entry_id: 795,
    name: 'Laptop, 12 months',
    account_name: 'HSBC Gold',
    due_count: 1,
    postable_count: 1,
    due_today_count: 0,
    oldest: '2026-03-10',
    state: 'on',
    block_reason: null,
    can_post: true,
    can_review: true,
  }
  const data: HouseholdData = { ...base, due: { ...base.due, installment_auto_post: [postable] } }
  const api: ApiMock = await mockHousehold(page, data)
  await addRoutes(page, [
    ...householdDialogRoutes(data),
    ...householdSaveRoutes(data),
    apiRoute<PostDueInstallmentsResult>('POST', POST_ON_OPEN, { trigger: 'page_open', throttled: false, posted: 1, skipped: {}, entries: [] }),
  ])
  const posts = (): number => api.count('POST', POST_ON_OPEN)
  const quiet = () => page.waitForLoadState('networkidle')

  await page.goto('/transactions')
  await expect(page.getByTestId('due-in-plans-link')).toBeVisible()
  await quiet()
  expect(posts(), 'Activity posts nothing').toBe(0)
  await page.goto('/allocations?tab=budgets')
  await expect(tabButton(page, 'Budgets')).toHaveAttribute('aria-pressed', 'true')
  await quiet()
  expect(posts(), 'nor does another tab').toBe(0)

  const entries = api.count('GET', '/budget-entries/')
  await tabButton(page, 'Recurring').click()
  await expect.poll(posts).toBe(1)
  await expandDue(page)
  await page.getByTestId('due-tab-due').click()
  await expect(page.getByTestId('due-page-open-result')).toBeVisible()
  await expect.poll(() => api.count('GET', '/budget-entries/'), 'the entries are read again after the posting').toBeGreaterThan(entries + 1)
  for (const name of ['upcoming', 'subscriptions', 'installments', 'not-posted', 'due']) await page.getByTestId(`due-tab-${name}`).click()
  await page.getByTestId('recurring-search').fill('rent')
  await expect(page).toHaveURL(/q=rent/)
  await page.getByTestId('due-section-toggle').click()
  await quiet()
  expect(posts(), 'a filter, a search or closing the list is the same visit').toBe(1)

  await tabButton(page, 'Budgets').click()
  await tabButton(page, 'Recurring').click()
  await expect.poll(posts, 'coming back is another').toBe(2)
  await bar(page, 'Activity').click()
  await expect(page.getByTestId('due-in-plans-link')).toBeVisible()
  await page.goto(DUE_URL)
  await expect.poll(posts).toBe(3)
  await quiet()
  expect(posts()).toBe(3)
})
