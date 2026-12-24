// STU-985: each page's code is its own file, loaded when the page is about to be opened. The files are held, refused or
// replaced in the browser. The API is faked with the shared household fixture.
import { expect, test } from '@playwright/test'
import type { Page, Route } from '@playwright/test'
import type { BudgetEntry, PaginatedResponse, ScheduledList, Transaction } from '@tally-trace/shared'
import { HOUSEHOLD_NOW, household, householdRoutes } from './support/fixtures/household'
import { apiRoute, errorRoute, loginRoute, meRoute, mockApi, queryRoute } from './support/mockApi'
import type { ApiRoute } from './support/mockApi'
import { signedIn } from './support/signedIn'

const READY_MS = 15_000
const PAGE_FILES = /\/assets\/(Home|Accounts|AccountDetail|Household|TagSummary|Allocations|Transactions|Forecast|Settings|Login|Register|VerifyEmail)-[^/]*\.js$/

/** The queries these pages send that the shared fakes do not model. */
const listRoutes = (): ApiRoute[] => [
  queryRoute<PaginatedResponse<Transaction>>('GET', '/transactions/', () => ({
    items: household.transactions,
    total: household.transactions.length,
    has_more: false,
    skip: 0,
    limit: 100,
  })),
  queryRoute<ScheduledList>('GET', '/transactions/scheduled', () => ({ items: [], has_more: false, next_cursor: null }) as unknown as ScheduledList),
  queryRoute<PaginatedResponse<BudgetEntry>>('GET', '/budget-entries/', () => ({
    items: household.entries,
    total: household.entries.length,
    has_more: false,
    skip: 0,
    limit: 200,
  })),
]

async function signedInHousehold(page: Page): Promise<void> {
  await signedIn(page, household.user)
  await mockApi(page, [...householdRoutes(household), ...listRoutes()])
}

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name })
/** The link to a page in the bar on screen: the top bar on a desktop, the bottom tabs on a phone. */
const tab = (page: Page, name: string) => page.locator('nav').getByRole('link', { name, exact: true }).filter({ visible: true })
/** The page area's loading state, by what can be seen of it: the spinner, not the words for screen readers. */
const loading = (page: Page) => page.locator('#main-content [role="status"] [data-testid="spinner"]').filter({ visible: true })
const unavailable = (page: Page) => page.getByTestId('page-unavailable')
const pageFile = (name: string) => `**/assets/${name}-*.js`

/** The page files asked for, by page name, from now on. */
function askedFor(page: Page): string[] {
  const names: string[] = []
  page.on('request', (request) => {
    const match = PAGE_FILES.exec(request.url())
    if (match) names.push(match[1])
  })
  return names
}

/** Holds a page's file until `release` is called. `asked` resolves once it has been asked for. */
async function hold(page: Page, name: string): Promise<{ asked: Promise<void>; release: () => void }> {
  let release: () => void = () => undefined
  let seen: () => void = () => undefined
  const released = new Promise<void>((resolve) => (release = resolve))
  const asked = new Promise<void>((resolve) => (seen = resolve))
  await page.route(pageFile(name), async (route) => {
    seen()
    await released
    await route.continue()
  })
  return { asked, release }
}

async function openHome(page: Page): Promise<void> {
  await page.goto('/')
  await expect(heading(page, 'Dashboard')).toBeVisible({ timeout: READY_MS })
  await expect(page.getByRole('heading', { name: 'Available cash' })).toBeVisible({ timeout: READY_MS })
}

/** Records whether the page area was ever without anything to see from now on: text for screen readers only is not. */
async function watchForBlank(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    const seen = window as unknown as { blanks: number }
    seen.blanks = 0
    const look = () => {
      const drawn = (element: Element) => {
        const box = element.getBoundingClientRect()
        return box.width > 1 && box.height > 1 && element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
      }
      const elements = [...(document.getElementById('main-content')?.querySelectorAll('*') ?? [])]
      const seesSomething = elements.some(
        (element) =>
          !element.closest('.sr-only') &&
          drawn(element) &&
          (element.getAttribute('data-testid') === 'spinner' || [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())),
      )
      if (!seesSomething) seen.blanks += 1
    }
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, attributes: true })
    look()
  })
  return () => page.evaluate(() => (window as unknown as { blanks: number }).blanks)
}

async function bothBarsStay(page: Page): Promise<void> {
  await expect(page.locator('nav.spine')).toBeVisible()
  await expect(tab(page, 'Accounts')).toBeVisible()
}

test.describe('Pages loaded on their own (STU-985)', () => {
  test('loads on hover, focus and touch', async ({ page }) => {
    await signedInHousehold(page)
    const asked = askedFor(page)
    await openHome(page)
    expect(asked, 'Home asked for its own page only').toEqual(['Home'])

    await tab(page, 'Accounts').hover()
    await expect.poll(() => asked).toEqual(['Home', 'Accounts'])
    await tab(page, 'Transactions').focus()
    await expect.poll(() => asked).toEqual(['Home', 'Accounts', 'Transactions'])
    await tab(page, 'Allocations').dispatchEvent('touchstart')
    await expect.poll(() => asked).toEqual(['Home', 'Accounts', 'Transactions', 'Allocations'])

    // All three on one link, then the click: still once.
    for (const name of ['Accounts', 'Transactions', 'Allocations']) {
      await tab(page, name).hover()
      await tab(page, name).focus()
      await tab(page, name).dispatchEvent('touchstart')
      await tab(page, name).click()
      await expect(heading(page, name)).toBeVisible({ timeout: READY_MS })
    }
    expect(asked, 'each page file was asked for once, and no other').toEqual(['Home', 'Accounts', 'Transactions', 'Allocations'])
  })

  test('no blank on open', async ({ page }) => {
    await page.clock.install({ time: HOUSEHOLD_NOW })
    await signedInHousehold(page)
    await openHome(page)
    const file = await hold(page, 'Accounts')
    const blanks = await watchForBlank(page)
    await page.clock.pauseAt(new Date(HOUSEHOLD_NOW.getTime() + 60_000))

    await tab(page, 'Accounts').click()
    await file.asked
    await page.clock.runFor(900)
    await expect(heading(page, 'Dashboard'), 'the page you are on stays').toBeVisible()
    await expect(loading(page)).toHaveCount(0)
    await bothBarsStay(page)

    await page.clock.runFor(200)
    await expect(loading(page), 'after a second, a loading state').toBeVisible()
    await expect(heading(page, 'Dashboard')).toBeHidden()
    await bothBarsStay(page)

    await page.clock.resume()
    file.release()
    await expect(heading(page, 'Accounts')).toBeVisible({ timeout: READY_MS })
    await expect(loading(page)).toHaveCount(0)
    await expect(heading(page, 'Accounts'), 'focus follows to the new page').toBeFocused()
    await bothBarsStay(page)
    expect(await blanks(), 'the page area was never blank').toBe(0)
  })

  test('no blank on a direct visit', async ({ page }) => {
    await page.clock.install({ time: HOUSEHOLD_NOW })
    await signedInHousehold(page)
    const file = await hold(page, 'Accounts')
    // No time passes: the loading state is there at once, not after a wait.
    await page.clock.pauseAt(new Date(HOUSEHOLD_NOW.getTime() + 60_000))
    await page.goto('/accounts', { waitUntil: 'domcontentloaded' })
    await file.asked
    await expect(loading(page)).toBeVisible()
    await bothBarsStay(page)

    await page.clock.resume()
    file.release()
    await expect(heading(page, 'Accounts')).toBeVisible({ timeout: READY_MS })
    await expect(loading(page)).toHaveCount(0)
  })

  test('the last page opened is the one shown', async ({ page }) => {
    await page.clock.install({ time: HOUSEHOLD_NOW })
    await signedInHousehold(page)
    await openHome(page)
    const first = await hold(page, 'Accounts')
    const second = await hold(page, 'Transactions')
    const blanks = await watchForBlank(page)
    await page.clock.pauseAt(new Date(HOUSEHOLD_NOW.getTime() + 60_000))
    await tab(page, 'Accounts').click()
    await first.asked
    await tab(page, 'Transactions').click()
    await second.asked

    const arrived = page.waitForResponse(PAGE_FILES)
    first.release()
    const url = (await arrived).url()
    // The app's own import of the file is done by the time this one is.
    await page.evaluate(async (file) => void (await import(file)), url)
    await page.clock.runFor(100)
    await expect(heading(page, 'Dashboard'), 'the page you are on stays for the page asked for last').toBeVisible()
    await expect(heading(page, 'Accounts')).toHaveCount(0)

    await page.clock.resume()
    second.release()
    await expect(heading(page, 'Transactions')).toBeVisible({ timeout: READY_MS })
    await expect(loading(page)).toHaveCount(0)
    expect(await blanks(), 'the page area was never blank').toBe(0)
  })

  test('a third page opened as the second arrives waits for its own file', async ({ page }) => {
    await page.clock.install({ time: HOUSEHOLD_NOW })
    await signedInHousehold(page)
    await openHome(page)
    const first = await hold(page, 'Accounts')
    const second = await hold(page, 'Transactions')
    const third = await hold(page, 'Allocations')
    const blanks = await watchForBlank(page)
    await page.clock.pauseAt(new Date(HOUSEHOLD_NOW.getTime() + 60_000))
    await tab(page, 'Accounts').click()
    await first.asked
    await tab(page, 'Transactions').click()
    await second.asked
    const arrived = page.waitForResponse(PAGE_FILES)
    first.release()
    const url = (await arrived).url()
    await page.evaluate(async (file) => void (await import(file)), url)
    second.release()
    await expect(heading(page, 'Transactions')).toBeVisible({ timeout: READY_MS })

    // No time has passed since the second page arrived.
    await tab(page, 'Allocations').click()
    await third.asked
    await page.clock.runFor(100)
    await expect(heading(page, 'Transactions'), 'the page you are on stays').toBeVisible()
    expect(await blanks(), 'the page area was never blank').toBe(0)

    await page.clock.resume()
    third.release()
    await expect(heading(page, 'Allocations')).toBeVisible({ timeout: READY_MS })
  })

  test('the same page opened twice while its file is on the way', async ({ page }) => {
    await page.clock.install({ time: HOUSEHOLD_NOW })
    await signedInHousehold(page)
    await openHome(page)
    const file = await hold(page, 'Accounts')
    await page.clock.pauseAt(new Date(HOUSEHOLD_NOW.getTime() + 60_000))
    await tab(page, 'Accounts').click()
    await file.asked
    await tab(page, 'Accounts').click()
    await page.clock.runFor(1100)
    await expect(loading(page)).toBeVisible()
    await page.clock.resume()
    file.release()
    await expect(heading(page, 'Accounts')).toBeVisible({ timeout: READY_MS })
    await expect(loading(page)).toHaveCount(0)
  })

  test('going back to an address no page has drops the loading state', async ({ page }) => {
    await page.clock.install({ time: HOUSEHOLD_NOW })
    await signedInHousehold(page)
    await page.goto('/nowhere')
    await tab(page, 'Dashboard').click()
    await expect(heading(page, 'Dashboard')).toBeVisible({ timeout: READY_MS })
    const file = await hold(page, 'Accounts')
    await page.clock.pauseAt(new Date(HOUSEHOLD_NOW.getTime() + 60_000))
    await tab(page, 'Accounts').click()
    await file.asked
    await page.evaluate(() => window.history.go(-2))
    await expect(page.getByText('Not Found')).toBeVisible()
    await page.clock.runFor(2000)
    await expect(page.getByText('Not Found'), 'the page you went back to stays on screen').toBeVisible()
    await expect(loading(page)).toHaveCount(0)
    file.release()
  })

  test('a direct visit left before its file arrives never shows that page', async ({ page }) => {
    await signedInHousehold(page)
    // Every page title ever drawn, so one that comes and goes is still seen.
    await page.addInitScript(() => {
      const titles: string[] = []
      Object.assign(window, { titles })
      new MutationObserver(() => {
        for (const title of document.querySelectorAll('h1')) if (title.textContent) titles.push(title.textContent)
      }).observe(document, { subtree: true, childList: true })
    })
    const first = await hold(page, 'Accounts')
    const second = await hold(page, 'Transactions')
    await page.goto('/accounts', { waitUntil: 'domcontentloaded' })
    await first.asked
    await tab(page, 'Transactions').click()
    await second.asked
    const arrived = page.waitForResponse(/\/assets\/Accounts-[^/]*\.js$/)
    first.release()
    const url = (await arrived).url()
    await page.evaluate(async (file) => void (await import(file)), url)
    // Nothing on screen marks the arrival of a page that is not to be shown, so give it time to be drawn.
    await page.waitForTimeout(500)
    await expect(loading(page)).toBeVisible()
    second.release()
    await expect(heading(page, 'Transactions')).toBeVisible({ timeout: READY_MS })
    expect(await page.evaluate(() => (window as unknown as { titles: string[] }).titles), 'the page left was never drawn').not.toContain('Accounts')
  })

  test('a link in a dialog leaves no dialog over the loading state', async ({ page }) => {
    await signedInHousehold(page)
    await openHome(page)
    const file = await hold(page, 'AccountDetail')
    await page.getByTestId('payable-open').filter({ hasText: 'HSBC Red Mastercard statement' }).click()
    await page.getByTestId('payable-account-link').click()
    await file.asked
    await expect(loading(page)).toBeVisible({ timeout: READY_MS })
    await expect(page.getByTestId('payable-dialog')).toHaveCount(0)
    await expect(page.locator('#root')).not.toHaveAttribute('inert')
    // The bar works.
    await tab(page, 'Accounts').click()
    await expect(heading(page, 'Accounts')).toBeVisible({ timeout: READY_MS })
    file.release()
  })

  test('a place is not saved under a page still on its way', async ({ page }) => {
    await page.setViewportSize({ width: page.viewportSize()!.width, height: 400 })
    await signedInHousehold(page)
    await openHome(page)
    await page.evaluate(() => window.scrollTo(0, 300))
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(300)
    const file = await hold(page, 'Transactions')
    await tab(page, 'Transactions').click()
    await file.asked
    // Gone elsewhere while Home, scrolled, is still on screen.
    await tab(page, 'Accounts').click()
    await expect(heading(page, 'Accounts')).toBeVisible({ timeout: READY_MS })
    file.release()
    await tab(page, 'Transactions').click()
    await expect(heading(page, 'Transactions')).toBeVisible({ timeout: READY_MS })
    await expect(page.locator('#main-content [aria-busy="true"]')).toHaveCount(0, { timeout: READY_MS })
    expect(await page.evaluate(() => window.scrollY), "Transactions was never left, so it opens at the top").toBe(0)
    await tab(page, 'Dashboard').click()
    await expect.poll(() => page.evaluate(() => window.scrollY), { message: 'Home is still where it was left' }).toBe(300)
  })

  test('no blank on open after signing in', async ({ page }) => {
    await page.clock.install({ time: HOUSEHOLD_NOW })
    await mockApi(page, [loginRoute({ access_token: 'e2e-access-token', token_type: 'bearer', expires_in: 3600 }), meRoute(household.user), ...householdRoutes(household)])
    await page.goto('/login')
    await page.getByLabel('Email address').fill(household.user.email)
    await page.getByLabel('Password').fill('correct-password')
    const file = await hold(page, 'Home')
    await page.clock.pauseAt(new Date(HOUSEHOLD_NOW.getTime() + 60_000))
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await file.asked
    // The sign-in page has nothing left to show, so the loading state does not wait its second.
    await expect(loading(page)).toBeVisible()
    await bothBarsStay(page)

    await page.clock.resume()
    file.release()
    await expect(heading(page, 'Dashboard')).toBeVisible({ timeout: READY_MS })
    await expect(loading(page)).toHaveCount(0)
  })

  /** An address carrying a filter the household has, and a fragment. */
  const FILTERED = `/accounts?tag=${household.tags[0].id}#cards`
  const REFUSALS: { how: string; answer: (route: Route) => Promise<void> }[] = [
    { how: 'the file is refused', answer: (route) => route.abort() },
    // What Render sends for a file that is gone after a deploy.
    { how: 'HTML comes back in its place', answer: (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Tally</title>' }) },
  ]
  for (const { how, answer } of REFUSALS) {
    test(`offers reload when ${how}`, async ({ page }) => {
      await page.clock.install({ time: HOUSEHOLD_NOW })
      await signedInHousehold(page)
      await openHome(page)
      let documents = 0
      page.on('request', (request) => {
        if (request.resourceType() === 'document') documents += 1
      })
      await page.route(pageFile('Accounts'), answer)

      // An address with a filter and a fragment, as a link would open it.
      await page.evaluate((to) => window.history.pushState({}, '', to), FILTERED)
      const address = page.url()
      await expect(unavailable(page)).toBeVisible({ timeout: READY_MS })
      await expect(unavailable(page).getByRole('button', { name: 'Reload' })).toBeVisible()
      await expect(page).toHaveURL(address)
      await bothBarsStay(page)
      await page.clock.runFor(60_000)
      expect(documents, 'nothing reloads by itself').toBe(0)

      // The bar still works.
      await tab(page, 'Transactions').click()
      await expect(heading(page, 'Transactions')).toBeVisible({ timeout: READY_MS })
      await expect(unavailable(page)).toHaveCount(0)
      await page.evaluate((to) => window.history.pushState({}, '', to), FILTERED)
      await expect(unavailable(page)).toBeVisible({ timeout: READY_MS })

      // Off the tab: a hover still on its way would fetch the page by itself once the file is back.
      await page.mouse.move(0, 300)
      await page.unroute(pageFile('Accounts'))
      const reloaded = page.waitForRequest((request) => request.resourceType() === 'document')
      await unavailable(page).getByRole('button', { name: 'Reload' }).click()
      // The request carries no fragment, so the address bar is compared too.
      expect((await reloaded).url(), 'the same path and query').toBe(address.replace('#cards', ''))
      await expect(heading(page, 'Accounts')).toBeVisible({ timeout: READY_MS })
      expect(page.url(), 'the same address, fragment and all').toBe(address)
      expect(documents).toBe(1)
    })
  }

  test('offers reload on a direct visit', async ({ page }) => {
    await signedInHousehold(page)
    await page.route(pageFile('Accounts'), (route) => route.abort())
    await page.goto('/accounts')
    await expect(unavailable(page)).toBeVisible({ timeout: READY_MS })
    await bothBarsStay(page)
  })

  test('a failed hover is silent', async ({ page }) => {
    await signedInHousehold(page)
    await openHome(page)
    await page.route(pageFile('Accounts'), (route) => route.abort())
    const failed = page.waitForEvent('requestfailed', (request) => PAGE_FILES.test(request.url()))
    await tab(page, 'Accounts').hover()
    await failed
    await expect(heading(page, 'Dashboard')).toBeVisible()
    await expect(unavailable(page)).toHaveCount(0)
    await expect(loading(page)).toHaveCount(0)
    await expect(page).toHaveURL(/\/$/)

    await page.unroute(pageFile('Accounts'))
    const asked = askedFor(page)
    await tab(page, 'Accounts').click()
    // Chromium asks the server again. A browser that remembers the failure would offer Reload, which is fine too.
    await expect(heading(page, 'Accounts')).toBeVisible({ timeout: READY_MS })
    expect(asked, 'opening it asked for the file again').toEqual(['Accounts'])
  })

  test('a loaded page still opens', async ({ page }) => {
    await signedInHousehold(page)
    await openHome(page)
    await tab(page, 'Accounts').click()
    await expect(heading(page, 'Accounts')).toBeVisible({ timeout: READY_MS })
    await page.route('**/assets/**', (route) => route.abort())

    await tab(page, 'Transactions').click()
    await expect(unavailable(page)).toBeVisible({ timeout: READY_MS })
    await tab(page, 'Accounts').click()
    await expect(heading(page, 'Accounts')).toBeVisible()
    await expect(unavailable(page)).toHaveCount(0)
    await tab(page, 'Dashboard').click()
    await expect(heading(page, 'Dashboard')).toBeVisible()
  })

  const OWN_ERRORS: { when: string; spoil: (code: string) => string }[] = [
    { when: 'while it renders', spoil: (code) => code.replace('function LoginPage() {', 'function LoginPage() { throw new Error("the page itself broke");') },
    { when: 'while its file runs', spoil: (code) => `${code}\nthrow new Error("the page itself broke");\n` },
  ]
  for (const { when, spoil } of OWN_ERRORS) {
    test(`a page's own error still shows the crash screen: ${when}`, async ({ page, baseURL }) => {
      const TOKEN = 'made-up-verification-token'
      // Test only (see utils/sentry.ts): Sentry's client sends here, and the spec reads what it was sent.
      await page.addInitScript((dsn) => Object.assign(window, { e2eSentryDsn: dsn }), 'https://key@sentry.invalid/1')
      const sent: string[] = []
      await page.route('https://sentry.invalid/**', async (route) => {
        sent.push(route.request().postData() ?? '')
        await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
      })
      await mockApi(page, [errorRoute('POST', '/auth/verify-email', 400, 'This link has expired.')])
      await page.route(pageFile('Login'), async (route) => {
        const response = await route.fetch()
        const code = await response.text()
        const spoiled = spoil(code)
        expect(spoiled, 'the error was put in').not.toBe(code)
        await route.fulfill({ response, body: spoiled })
      })

      // The token is in the address of the page, and of the one that led to it.
      const address = `/verify-email?token=${TOKEN}#${TOKEN}`
      await page.goto(address, { referer: `${baseURL}${address}` })
      await page.getByRole('button', { name: 'Go to login' }).click()
      await expect(page.getByText('Something went wrong')).toBeVisible({ timeout: READY_MS })
      await expect(unavailable(page)).toHaveCount(0)

      const items = () => sent.flatMap((envelope) => envelope.split('\n'))
      const reports = () => items().filter((line) => line.includes('"exception"') && line.includes('the page itself broke'))
      await expect.poll(() => reports().length, { message: 'Sentry is sent the error' }).toBeGreaterThan(0)
      // The page load's trace goes a moment after the page settles.
      await expect.poll(() => items().some((line) => line.includes('"type":"transaction"')), { message: 'and a trace', timeout: READY_MS }).toBe(true)
      expect(reports(), 'one report of the error').toHaveLength(1)
      expect(items().filter((line) => line.includes(TOKEN)), 'no token is sent').toEqual([])
    })
  }

  test('a page left before its file fails does not show its crash screen', async ({ page }) => {
    await signedInHousehold(page)
    let release: () => void = () => undefined
    const released = new Promise<void>((resolve) => (release = resolve))
    await page.route(pageFile('Accounts'), async (route) => {
      await released
      const response = await route.fetch()
      await route.fulfill({ response, body: `${await response.text()}\nthrow new Error("the page itself broke");\n` })
    })
    const other = await hold(page, 'Transactions')
    await page.goto('/accounts', { waitUntil: 'domcontentloaded' })
    await tab(page, 'Transactions').click()
    await other.asked
    const arrived = page.waitForResponse(/\/assets\/Accounts-[^/]*\.js$/)
    release()
    const url = (await arrived).url()
    await page.evaluate(async (file) => void (await import(file).catch(() => undefined)), url)
    // Two frames: what the failure set off has been drawn.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await expect(page.getByText('Something went wrong')).toHaveCount(0)
    other.release()
    await expect(heading(page, 'Transactions')).toBeVisible({ timeout: READY_MS })
    await expect(page.getByText('Something went wrong')).toHaveCount(0)
  })

  test('a signed-in reader whose sign-in page file is broken is sent home', async ({ page }) => {
    await signedInHousehold(page)
    let release: () => void = () => undefined
    const released = new Promise<void>((resolve) => (release = resolve))
    await page.route('**/api/v1/auth/me', async (route) => {
      await released
      await route.fallback()
    })
    await page.route(pageFile('Login'), async (route) => {
      const response = await route.fetch()
      await route.fulfill({ response, body: `${await response.text()}\nthrow new Error("the page itself broke");\n` })
    })
    const arrived = page.waitForResponse(/\/assets\/Login-[^/]*\.js$/)
    await page.goto('/login', { waitUntil: 'domcontentloaded' })
    const url = (await arrived).url()
    await page.evaluate(async (file) => void (await import(file).catch(() => undefined)), url)
    release()
    await expect(heading(page, 'Dashboard')).toBeVisible({ timeout: READY_MS })
    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByText('Something went wrong')).toHaveCount(0)
  })

  test('signing out while the first page is on its way brings back the sign-in form', async ({ page }) => {
    await mockApi(page, [
      loginRoute({ access_token: 'e2e-access-token', token_type: 'bearer', expires_in: 3600 }),
      meRoute(household.user),
      apiRoute('POST', '/auth/logout', {}),
      ...householdRoutes(household),
    ])
    await page.goto('/login')
    await page.getByLabel('Email address').fill(household.user.email)
    await page.getByLabel('Password').fill('correct-password')
    const file = await hold(page, 'Home')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await file.asked
    await page.locator('nav').getByRole('button', { name: /MS/ }).click()
    await page.getByRole('menuitem', { name: 'Sign out' }).click()
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible({ timeout: READY_MS })
    await expect(page).toHaveURL(/\/login$/)
    await expect(loading(page)).toHaveCount(0)
    file.release()
  })

  test('a page chosen as the verification countdown ends is the one opened', async ({ page }) => {
    await page.clock.install({ time: HOUSEHOLD_NOW })
    await signedIn(page, household.user)
    await mockApi(page, [...householdRoutes(household), ...listRoutes(), apiRoute('POST', '/auth/verify-email', { message: 'Email verified' })])
    await page.clock.pauseAt(new Date(HOUSEHOLD_NOW.getTime() + 60_000))
    await page.goto('/verify-email?token=e2e')
    const starts = (seconds: string) => page.getByText(`Starting your onboarding in ${seconds}...`)
    // The clock is stopped, and the reply is put on screen on the next frame: give it frames.
    await expect
      .poll(async () => {
        await page.clock.runFor(50)
        return starts('5 seconds').count()
      }, { timeout: READY_MS })
      .toBe(1)
    for (const left of ['4 seconds', '3 seconds', '2 seconds', '1 second']) {
      await page.clock.runFor(1000)
      await expect(starts(left)).toBeVisible()
    }
    const file = await hold(page, 'Accounts')
    await tab(page, 'Accounts').click()
    await file.asked
    await page.clock.runFor(3000)
    await expect(page).toHaveURL(/\/accounts$/)
    await page.clock.resume()
    file.release()
    await expect(heading(page, 'Accounts')).toBeVisible({ timeout: READY_MS })
    await expect(page).toHaveURL(/\/accounts$/)
  })
})

test.describe('Guards do not wait for the code (STU-985)', () => {
  test('a signed-out reader is sent to sign in without the page file', async ({ page }) => {
    await mockApi(page, [])
    const file = await hold(page, 'Accounts')
    await page.goto('/accounts')
    await expect(page).toHaveURL(/\/login$/, { timeout: READY_MS })
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible({ timeout: READY_MS })
    file.release()
  })

  test('an in-app move a signed-out reader may not make does not wait for the page file', async ({ page }) => {
    await mockApi(page, [apiRoute('POST', '/auth/verify-email', { message: 'Email verified' })])
    const file = await hold(page, 'Home')
    await page.goto('/verify-email?token=e2e')
    await page.getByRole('button', { name: 'Continue now' }).click()
    await expect(page).toHaveURL(/\/login$/, { timeout: READY_MS })
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible({ timeout: READY_MS })
    file.release()
  })

  test('an in-app move a signed-in reader may not make does not wait for the page file', async ({ page }) => {
    await signedInHousehold(page)
    await openHome(page)
    const file = await hold(page, 'Login')
    await page.evaluate(() => window.history.pushState({}, '', '/accounts'))
    await expect(heading(page, 'Accounts')).toBeVisible({ timeout: READY_MS })
    await page.evaluate(() => window.history.pushState({}, '', '/login'))
    await expect(heading(page, 'Dashboard')).toBeVisible({ timeout: READY_MS })
    await expect(page).toHaveURL(/\/$/)
    file.release()
  })

  test('a signed-in reader is sent home from sign in without the page file', async ({ page }) => {
    await signedInHousehold(page)
    const file = await hold(page, 'Login')
    await page.goto('/login')
    await expect(heading(page, 'Dashboard')).toBeVisible({ timeout: READY_MS })
    file.release()
  })
})
