// STU-984: the stylesheet needs CSS that came with Safari 16.4, Chrome 111 and Firefox 128. A browser without it gets a
// plain message from index.html and the app does not start. No API answers here: a page that asks for one has started.
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { household, mockHousehold } from './support/fixtures/household'

const MESSAGE = 'Your browser is too old'

/** How a browser reports each feature as missing, run before the page's own scripts. */
const MISSING: { feature: string; remove: () => void }[] = [
  {
    feature: 'colour mixing',
    remove: () => {
      const supports = CSS.supports.bind(CSS) as (...args: string[]) => boolean
      Object.defineProperty(CSS, 'supports', { value: (...args: string[]) => !args.join(' ').includes('color-mix') && supports(...args) })
    },
  },
  { feature: 'registered custom properties', remove: () => Reflect.deleteProperty(window, 'CSSPropertyRule') },
  { feature: 'cascade layers', remove: () => Reflect.deleteProperty(window, 'CSSLayerBlockRule') },
  { feature: 'CSS.supports', remove: () => Reflect.deleteProperty(window, 'CSS') },
]

/** Every request that is not for the page's own files, and every error the page throws. */
function watch(page: Page): { api: string[]; errors: string[] } {
  const seen = { api: [] as string[], errors: [] as string[] }
  page.on('request', (r) => {
    if (r.resourceType() === 'fetch' || r.resourceType() === 'xhr') seen.api.push(r.url())
  })
  page.on('pageerror', (e) => seen.errors.push(e.message))
  return seen
}

test.describe('Old browsers (STU-984)', () => {
  for (const { feature, remove } of MISSING) {
    test(`an old browser gets a message and the app does not start: no ${feature}`, async ({ page }) => {
      const seen = watch(page)
      await page.addInitScript(remove)
      await page.goto('/')
      await page.waitForLoadState('networkidle')
      await expect(page.getByRole('heading', { name: MESSAGE })).toBeVisible()
      await expect(page.getByText('Update this one, or open the page in a current version of')).toBeVisible()
      expect(await page.locator('#root').innerHTML(), 'the app rendered nothing').toBe('')
      expect(new URL(page.url()).pathname, 'the app did not redirect').toBe('/')
      expect(seen.api, 'the app asked the API for nothing').toEqual([])
      expect(seen.errors, 'the app stopped at its first line, and nothing else failed').toEqual([
        'This browser is too old for the app: index.html shows the message.',
      ])
    })
  }

  test('a current browser starts normally', async ({ page }) => {
    const seen = watch(page)
    await mockHousehold(page, household)
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Current liquidity' })).toBeVisible()
    await expect(page.getByText(MESSAGE), 'the message is not on the page, even hidden').toHaveCount(0)
    expect(await page.locator('html').getAttribute('data-old-browser')).toBeNull()
    expect(seen.errors).toEqual([])
  })
})
