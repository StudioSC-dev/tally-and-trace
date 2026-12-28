// STU-1031: the parts it touched, as they are laid out on a tablet and a desktop: the box and the type of what a person
// reads and presses in each.
import { expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { HouseholdView } from '@tally-trace/shared'
import { openAccount } from './fixtures/accountPage'
import * as kinds from './fixtures/accountPage'
import { household, householdViewRoutes, mockHousehold } from './fixtures/household'
import { chooseAction } from './accountPage'
import { endMoves } from './add'
import { BALANCE, CREDIT_LINE, DETAILS, FORECAST, HOME, NET_WORTH } from './fitted'
import type { Panel } from './fitted'
import { addRoutes, apiRoute } from './mockApi'

interface Part {
  name: string
  scope: string
  open: (page: Page) => Promise<void>
}

const ofPanel = (panel: Panel, scope = panel.scope): Part => ({
  name: panel.name,
  scope,
  open: async (page) => (await panel.prepare(page, false))(),
})

const editForm = (type: 'loan' | 'card' | 'checking'): Part => ({
  name: `Edit account, ${type}`,
  scope: '[role="dialog"]',
  open: async (page) => {
    await openAccount(page, kinds[type]())
    await chooseAction(page, 'Edit account')
    const form = page.getByRole('dialog')
    await expect(form.getByPlaceholder('Enter account name')).toBeVisible()
    if (type === 'card') await form.getByRole('button', { name: 'Show details' }).click()
    await page.waitForLoadState('networkidle')
  },
})

const tabs: Part = {
  name: "Household's tabs",
  scope: '[role="tablist"]',
  open: async (page) => {
    await mockHousehold(page, household)
    await addRoutes(page, [apiRoute<HouseholdView[]>('GET', '/household/', [{ sharer_id: household.user.id, sharer_name: 'Mara S.', is_self: true }]), ...householdViewRoutes(household).filter((route) => route.path !== '/household/')])
    await page.goto('/accounts/household?tab=transactions')
    await expect(page.getByRole('tab', { name: 'Transactions' })).toBeVisible()
    await page.waitForLoadState('networkidle')
  },
}

export const LAYOUT_PARTS: Part[] = [
  ofPanel(HOME, '[data-testid="leading-figure"]'),
  ofPanel(NET_WORTH),
  ofPanel(CREDIT_LINE),
  ofPanel(BALANCE),
  ofPanel(FORECAST),
  ofPanel(DETAILS),
  editForm('loan'),
  editForm('card'),
  editForm('checking'),
  tabs,
]

/** The first of the scope, and everything in it that is read or pressed: where each stands in it, and how large. */
export async function layoutOf(page: Page, part: Part): Promise<string[]> {
  await part.open(page)
  await page.evaluate(() => document.fonts.ready)
  await endMoves(page)
  return page
    .locator(part.scope)
    .first()
    .evaluate((root) => {
      const origin = root.getBoundingClientRect()
      return [root, ...root.querySelectorAll('h2, h3, p, dt, dd, label, legend, input, textarea, button, [role="tab"], [data-fit]')]
        .filter((node) => node.checkVisibility({ checkVisibilityCSS: true }))
        .map((node) => {
          const box = node.getBoundingClientRect()
          const place = [box.left - origin.left, box.top - origin.top, box.width, box.height].map(Math.round).join(' ')
          return `${node.tagName.toLowerCase()} ${place} ${getComputedStyle(node).fontSize}`
        })
    })
}
