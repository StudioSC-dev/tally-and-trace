// STU-989: one test every page takes. A case says how to put its page in the empty, loading and error states, what
// proves each, and which figure leads. The page is checked at 1440px (desktop) and at 360px on a touch screen (phone),
// light and dark. A later page adds its own case to CASES. The API is faked in the browser; there is no backend.
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { household, mockHousehold } from './support/fixtures/household'
import { addRoutes, apiRoute, errorRoute } from './support/mockApi'
import { problemsOf, STATES } from './support/pageStates'
import type { PageCase, PageState } from './support/pageStates'
import { shot } from './support/shot'

/** The lists Settings loads: its two states each. */
const SETTINGS_LISTS = ['/categories/', '/tags/'] as const

const CASES: PageCase[] = [
  {
    name: 'settings',
    open: async (page, state) => {
      await mockHousehold(page, household)
      for (const path of SETTINGS_LISTS) {
        if (state === 'empty') await addRoutes(page, [apiRoute<never[]>('GET', path, [])])
        if (state === 'error') await addRoutes(page, [errorRoute('GET', path, 500, 'boom')])
        // Never answered, so the page stays in its loading state.
        if (state === 'loading') await page.route((url) => url.pathname === `/api/v1${path}`, () => undefined)
      }
      await page.goto('/settings')
      await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible({ timeout: 15_000 })
    },
    proof: {
      empty: (page) => ({ 'the Categories message': page.getByText('No categories yet.'), 'the Tags message': page.getByText('No tags yet.') }),
      loading: (page) => ({ 'the Categories outline': page.getByTestId('categories-pending'), 'the Tags outline': page.getByTestId('tags-pending') }),
      error: (page) => ({ 'the Categories error': page.getByTestId('categories-error'), 'the Tags error': page.getByTestId('tags-error') }),
    },
    figures: null,
  },
]

const sizeOf = (project: string): { width: number; height: number } => (project === 'phone' ? { width: 360, height: 780 } : { width: 1440, height: 900 })

for (const c of CASES) {
  for (const state of STATES) {
    for (const theme of ['light', 'dark'] as const) {
      test(`${c.name}: ${state}, ${theme}`, async ({ page }, testInfo) => {
        const touch = testInfo.project.name === 'phone'
        await page.setViewportSize(sizeOf(testInfo.project.name))
        await page.addInitScript((t) => window.localStorage.setItem('studiosc-theme', t), theme)
        const problems = await problemsOf(page, c, state, { touch })
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
        expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), 'a touch screen').toBe(touch)
        await shot(page, `${c.name}-${state}-${theme}`)
        expect(problems).toEqual([])
      })
    }
  }
}

/** A made-up page that passes, in parts, so a test can swap one part for a bad one. */
const GOOD = {
  empty: '<p id="empty">Nothing yet.</p>',
  loading: '<p id="loading">Loading</p>',
  error: '<p id="error">Could not load.</p>',
  lead: '<p class="lead" style="font-size: 32px">₱500</p>',
  other: '<p class="other" style="font-size: 18px">₱20</p>',
  control: '<button style="width: 44px; height: 44px">Add</button>',
  wide: '',
}
type Parts = typeof GOOD
const madeUp = (parts: Parts, order: (keyof Parts)[] = ['lead', 'other', 'control', 'wide']): PageCase => ({
  name: 'made up',
  open: async (page: Page, state: PageState) => {
    await page.setContent(`<!doctype html><body style="margin: 0">${parts[state]}${order.map((k) => parts[k]).join('')}</body>`)
  },
  proof: {
    empty: (page) => ({ 'the message': page.locator('#empty') }),
    loading: (page) => ({ 'the outline': page.locator('#loading') }),
    error: (page) => ({ 'the error': page.locator('#error') }),
  },
  figures: (page) => ({ leading: page.locator('.lead'), others: page.locator('.other') }),
})

test('the checks catch a bad page', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 })
  const check = (c: PageCase, state: PageState = 'empty', touch = true): Promise<string[]> => problemsOf(page, c, state, { touch, timeout: 300 })
  for (const state of STATES) expect(await check(madeUp(GOOD), state), `a good page, ${state}`).toEqual([])

  expect(await check(madeUp({ ...GOOD, empty: '' }))).toEqual(['empty: the message does not show'])
  expect(await check(madeUp({ ...GOOD, loading: '<p id="loading" hidden>Loading</p>' }), 'loading')).toEqual(['loading: the outline does not show'])
  expect(await check(madeUp({ ...GOOD, error: '' }), 'error')).toEqual(['error: the error does not show'])

  expect(await check(madeUp({ ...GOOD, wide: '<div style="width: 400px; height: 1px"></div>' }))).toEqual(['the page is 40px wider than the screen'])

  const short = madeUp({ ...GOOD, control: '<button style="width: 60px; height: 30px">Add</button>' })
  expect(await check(short)).toEqual(['tap target "Add" is 60 by 30'])
  expect(await check(madeUp({ ...GOOD, control: '<a href="#" class="tap-target" style="display: block; width: 30px; height: 60px">Go</a>' }))).toEqual(['tap target "Go" is 30 by 60'])
  const tiny = 'position: absolute; padding: 0; border: 0; overflow: hidden; width: 1px; height: 1px'
  expect(await check(madeUp({ ...GOOD, control: `<button style="${tiny}">Add</button>` })), 'a tiny control still counts').toEqual(['tap target "Add" is 1 by 1'])
  expect(await check(madeUp({ ...GOOD, control: `<button class="sr-only" style="${tiny}">Add</button>` })), 'one hidden on purpose is exempt').toEqual([])
  expect(await check(short, 'empty', false), 'a mouse has no floor').toEqual([])
  expect(await check(madeUp({ ...GOOD, control: '<p>Read <a href="#">more</a>.</p>' })), 'a link in a sentence is exempt').toEqual([])

  const spare = '<p class="lead" hidden>₱500</p><p class="other" hidden>₱20</p>'
  expect(await check(madeUp({ ...GOOD, lead: spare + GOOD.lead })), 'hidden figures are not ordered or counted').toEqual([])

  expect(await check(madeUp(GOOD, ['other', 'lead', 'control', 'wide']))).toEqual(['the leading figure is not first'])
  expect(await check(madeUp({ ...GOOD, lead: '<p class="lead" style="font-size: 18px">₱500</p>' }))).toEqual(['the leading figure is not the largest'])
  expect(await check(madeUp({ ...GOOD, lead: '' }))).toEqual(['the page has 0 leading figures'])
  const unseen = '<p class="lead" style="font-size: 32px; visibility: hidden">₱500</p>'
  expect(await check(madeUp({ ...GOOD, lead: unseen })), 'a figure that takes room but is not drawn').toEqual(['the page has 0 leading figures'])
})
