// STU-1031: the fitted figures of each panel (`data-fit`, hooks/useFittedText.ts), how each panel is reached, and the
// three ways the app can be: moving, the device asking for less motion, and the Animations setting off.
import { expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { Account, CardCredit } from '@tally-trace/shared'
import { openFromList, pagesOf } from './accountPage'
import { endMoves } from './add'
import { detailsCase, mockEntries, openDetails } from './entryDetails'
import { forecastOf, planned, timelineRoute } from './forecast'
import { household, loanScheduleRoute, mockHousehold, withLoan } from './fixtures/household'
import type { HouseholdData } from './fixtures/household'
import { addRoutes, apiRoute } from './mockApi'

export const WIDTHS = [{ width: 360, height: 740 }, { width: 390, height: 844 }] as const
export const MODES = ['motion on', 'Reduce Motion', 'Animations off'] as const
export type Mode = (typeof MODES)[number]

/** Puts the app in `mode`. The page must be open: the setting is kept on the device and read at the next load. */
export async function setMode(page: Page, mode: Mode): Promise<void> {
  await page.emulateMedia({ reducedMotion: mode === 'Reduce Motion' ? 'reduce' : 'no-preference' })
  await page.evaluate((off) => (off ? localStorage.setItem('studiosc-animations', 'off') : localStorage.removeItem('studiosc-animations')), mode === 'Animations off')
}
export async function expectMode(page: Page, mode: Mode): Promise<void> {
  expect(await page.evaluate(() => [document.documentElement.getAttribute('data-animations') === 'off', matchMedia('(prefers-reduced-motion: reduce)').matches])).toEqual([mode === 'Animations off', mode === 'Reduce Motion'])
}

export interface Figure {
  text: string
  size: string
}
/** Every visible figure under `scope`, once the fonts are in and nothing is on its way. */
export async function figuresIn(page: Page, scope: string): Promise<Figure[]> {
  await page.evaluate(() => document.fonts.ready)
  await endMoves(page)
  return page.locator(`${scope} [data-fit]`).evaluateAll((all) =>
    all.filter((node) => node.checkVisibility({ checkVisibilityCSS: true })).map((node) => ({ text: node.textContent ?? '', size: getComputedStyle(node).fontSize })),
  )
}

/** What is wrong with the amounts under `scope`: cut, broken over lines, or past their box. */
export const spilled = (page: Page, scope: string): Promise<string[]> =>
  page.locator(`${scope} [data-fit]`).evaluateAll((all) =>
    all
      .filter((node) => node.checkVisibility({ checkVisibilityCSS: true }))
      .flatMap((node) => {
        const wrong: string[] = []
        const box = node.getBoundingClientRect()
        const says = `${node.textContent} at ${getComputedStyle(node).fontSize}`
        if (node.scrollWidth > node.clientWidth) wrong.push(`${says} is ${node.scrollWidth} wide in ${node.clientWidth}`)
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
        while (walker.nextNode()) {
          // A part a phone leaves out is nowhere.
          if (!walker.currentNode.parentElement?.checkVisibility()) continue
          const text = walker.currentNode.textContent ?? ''
          for (const amount of text.matchAll(/[−-]?[₱$][\d,]+(\.\d+)?/g)) {
            const range = document.createRange()
            range.setStart(walker.currentNode, amount.index)
            range.setEnd(walker.currentNode, amount.index + amount[0].length)
            const lines = [...range.getClientRects()]
            if (lines.length !== 1) wrong.push(`${says}: ${amount[0]} is on ${lines.length} lines`)
            if (lines.some((line) => line.left < box.left - 0.5 || line.right > box.right + 0.5)) wrong.push(`${says}: ${amount[0]} is outside its box`)
          }
        }
        return wrong
      }),
  )

// ─── The panels ─────────────────────────────────────────────────────────────────────────────────

/** An amount in the billions for one in the thousands: `more` where the panel is wide enough for that at its own size. */
const BY = 50_000.07
const billions = (amount: number, more = 1): number => Math.round(amount * BY * more * 100) / 100

export interface Panel {
  name: string
  /** What its figures are under. */
  scope: string
  /** How many figures it has at least. */
  figures: number
  /** Fakes the API, once, and returns what opens the panel by its usual route, as often as asked. */
  prepare: (page: Page, big: boolean) => Promise<() => Promise<void>>
}

const accountsData = (big: boolean): HouseholdData => {
  const data = withLoan(household)
  if (!big) return data
  const grown = (account: Account): Account => ({ ...account, balance: billions(account.balance), ...(account.credit_limit ? { credit_limit: billions(account.credit_limit) } : {}) })
  return { ...data, accounts: data.accounts.map(grown) }
}

const creditOf = (account: Account): CardCredit => ({
  account_id: account.id, currency: 'PHP', limit: account.credit_limit!, as_of: household.today, available_now: Math.round((account.credit_limit! + account.balance) * 100) / 100,
  available_with_planned: account.credit_limit! + account.balance, planned_by: null, complete: true, uncounted_shared: 0, unknown_count: 0,
  opening: { balance_owed: -account.balance, pending_total: 0, installment_hold: 0, missed_total: 0 }, planned_charges_total: 0, missed: [], planned_payments: [], checks: [], fx: [], fx_buffer_pct: 0,
})

async function accounts(page: Page, big: boolean): Promise<HouseholdData> {
  const data = accountsData(big)
  await mockHousehold(page, data)
  await addRoutes(page, [
    ...pagesOf(data, () => data.accounts),
    loanScheduleRoute(),
    apiRoute<{ items: CardCredit[] }>('GET', '/cards/credit', { items: data.accounts.filter((a) => a.account_type === 'credit' && a.credit_limit).map(creditOf) }),
  ])
  return data
}

const openAccountsPage = async (page: Page): Promise<void> => {
  await page.goto('/accounts')
  await expect(page.getByTestId('accounts-net-worth')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByTestId('credit-available').first()).toBeVisible()
  await page.waitForLoadState('networkidle')
}

export const HOME: Panel = {
  name: "Home's In, Out and Net",
  scope: '[data-testid="actual-totals"]',
  figures: 3,
  prepare: async (page) => {
    await mockHousehold(page, household)
    return async () => {
      await page.goto('/')
      await expect(page.getByTestId('period-net-flow')).toBeVisible({ timeout: 15_000 })
      await page.waitForLoadState('networkidle')
    }
  },
}

export const NET_WORTH: Panel = {
  name: 'Net worth, Have and Owe',
  scope: '[data-testid="net-worth-panel"]',
  figures: 3,
  prepare: async (page, big) => {
    await accounts(page, big)
    return () => openAccountsPage(page)
  },
}

export const CREDIT_LINE: Panel = {
  name: 'the credit line on Accounts',
  scope: '[data-testid="credit-section"]',
  figures: 1,
  prepare: async (page, big) => {
    await accounts(page, big)
    return () => openAccountsPage(page)
  },
}

export const BALANCE: Panel = {
  name: "an account's balance",
  scope: '[data-testid="balance-panel"]',
  figures: 1,
  prepare: async (page, big) => {
    const data = await accounts(page, big)
    const name = data.accounts.find((a) => a.id === 12)!.name
    return async () => {
      await openAccountsPage(page)
      await openFromList(page, name)
      await expect(page.getByTestId('account-detail-balance')).toBeVisible()
      await page.waitForLoadState('networkidle')
    }
  },
}

export const FORECAST: Panel = {
  name: "Forecast's figures",
  scope: '[data-testid="forecast-figures"]',
  figures: 4,
  prepare: async (page, big) => {
    const size = (amount: number): number => (big ? billions(amount, 100) : amount)
    const timeline = forecastOf(household.timeline, size(22400), [planned('2026-03-15', 'Payroll', size(41250)), planned('2026-03-20', 'Rent', size(-82000.5))])
    await mockHousehold(page, household)
    await addRoutes(page, [timelineRoute(timeline)])
    return async () => {
      await page.goto('/forecast?days=30')
      await expect(page.getByTestId('forecast-lowest')).toBeVisible({ timeout: 15_000 })
      await page.waitForLoadState('networkidle')
    }
  },
}

export const DETAILS: Panel = {
  name: "an entry's details",
  scope: '[data-testid="details-amount"]',
  figures: 1,
  prepare: async (page, big) => {
    const found = detailsCase(9601)
    const row = big ? { ...found.row, amount: billions(found.row.amount!, 100) } : found.row
    await mockEntries(page, [row])
    return async () => {
      await openDetails(page, { row, title: found.title })
      await expect(page.getByTestId('details-amount')).toBeVisible()
    }
  },
}

/** AC2: a panel's figures are as large with motion off as with it on, and in the billions each is whole. */
export async function sameFigures(page: Page, panel: Panel, big: boolean): Promise<void> {
  const open = await panel.prepare(page, big)
  for (const size of big ? [WIDTHS[0]] : WIDTHS) {
    await page.setViewportSize(size)
    let moving: Figure[] | undefined
    for (const mode of MODES) {
      if (!moving) await open()
      await setMode(page, mode)
      for (let time = 1; time <= 10; time++) {
        await open()
        await expectMode(page, mode)
        const figures = await figuresIn(page, panel.scope)
        expect(figures.length, 'its figures are there').toBeGreaterThanOrEqual(panel.figures)
        const says = `${mode} at ${size.width}, time ${time}`
        if (big) expect(await spilled(page, panel.scope), says).toEqual([])
        moving ??= figures
        expect(figures, says).toEqual(moving)
      }
    }
  }
}
