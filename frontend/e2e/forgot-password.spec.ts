// STU-1034: a forgotten password is reset on the website. Every answer is made up (support/mockApi.ts): no real email,
// account or server.
import { expect, test } from '@playwright/test'
import type { Page, Request, Route } from '@playwright/test'
import type { TokenResponse, User } from '@tally-trace/shared'
import { landingStubs } from './support/landing'
import { apiRoute, errorRoute, loginRoute, meRoute, mockApi } from './support/mockApi'
import type { ApiMock } from './support/mockApi'
import { signedIn } from './support/signedIn'

const user: User = {
  id: 1,
  email: 'ada@example.com',
  first_name: 'Ada',
  last_name: 'Tester',
  default_currency: 'PHP',
  is_active: true,
  is_verified: true,
  onboarding_completed: true,
  created_at: '2026-01-01T00:00:00',
}
const session: TokenResponse = { access_token: 'e2e-access-token', token_type: 'bearer', expires_in: 3600 }

const LINK_TOKEN = 'made-up-reset-token'
const RESET = `/reset-password?token=${LINK_TOKEN}`
const GOOD = 'Abcdef1!'
const EMAIL_ERROR = 'Please enter a valid email address'
const SEND_FAILED = "We couldn't send the link. Check your connection, then try again."
const RULES_ERROR = 'Password does not meet all requirements'
const MISMATCH = 'Passwords do not match'
const CHANGED = 'Password changed. Sign in with your new password.'
const SIGNS_OUT = 'Saving it signs you out on every device.'
const NOT_SAVED = "Your password wasn't saved: something went wrong on our side. Try again in a moment."

const emailField = (page: Page) => page.getByLabel('Email address')
const passwordField = (page: Page) => page.getByLabel('New password', { exact: true })
const confirmField = (page: Page) => page.getByLabel('Confirm password', { exact: true })
const linkButton = (page: Page) => page.getByRole('button', { name: 'Email me a link' })
const saveButton = (page: Page) => page.getByRole('button', { name: 'Save new password' })
const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name })

async function fillPasswords(page: Page, password: string, confirm = password): Promise<void> {
  await passwordField(page).fill(password)
  await confirmField(page).fill(confirm)
}

interface Sent {
  bodies: unknown[]
  methods: string[]
  release: () => void
}

/**
 * Answers one of the two password requests, one reply per call (the last repeats): `'offline'` for no connection.
 * With `held`, no answer comes until `release`.
 */
async function answer(page: Page, path: 'forgot-password' | 'reset-password', replies: ({ status: number; body?: unknown } | 'offline')[], held = false): Promise<Sent> {
  let release: () => void = () => undefined
  const released = new Promise<void>((resolve) => (release = resolve))
  const bodies: unknown[] = []
  const methods: string[] = []
  await page.route(`**/api/v1/auth/${path}`, async (route: Route) => {
    bodies.push(route.request().postDataJSON() as unknown)
    methods.push(route.request().method())
    const reply = replies[Math.min(bodies.length, replies.length) - 1]
    if (held) await released
    if (reply === 'offline') return route.abort('internetdisconnected')
    await route.fulfill({ status: reply.status, contentType: 'application/json', body: JSON.stringify(reply.body ?? { message: 'ok' }) })
  })
  return { bodies, methods, release }
}

const probe = apiRoute('GET', '/e2e-probe', { ok: true })
const fake = (page: Page): Promise<ApiMock> => mockApi(page, [], { allow: [probe] })
/** A call of its own that goes through the same fake, after anything a press could have sent. */
async function settled(page: Page): Promise<void> {
  expect(await page.evaluate(() => fetch('/api/v1/e2e-probe').then((r) => r.status))).toBe(200)
}
/** What this browser keeps of a session. */
const storedSession = (page: Page) => page.evaluate(() => ['access_token', 'refresh_token', 'user'].map((key) => localStorage.getItem(key)))
/** The session `signedIn` puts there. */
const SEEDED = ['e2e-access-token', null, JSON.stringify(user)]
const NOBODY = [null, null, null]
/** The whole of the address after the site's own name. */
const wholeAddress = (page: Page) => page.url().replace(new URL(page.url()).origin, '')
/** A move inside the app, as a link to `address` would make it. */
const moveTo = (page: Page, address: string) => page.evaluate((to) => window.history.pushState({}, '', to), address)
const loadingScreen = (page: Page) => page.getByRole('status').filter({ hasText: 'Loading' })
const signUp = (page: Page) => page.getByRole('heading', { name: 'Create your account' })

test('from sign in to forgot password', async ({ page }) => {
  await fake(page)
  await page.goto('/login')
  const link = page.getByRole('link', { name: 'Forgot password?' })
  await expect(link).toHaveAttribute('href', '/forgot-password')

  for (const how of ['press', 'keyboard'] as const) {
    const typed = `${how}@example.com`
    await emailField(page).fill(typed)
    if (how === 'press') await link.click()
    else await link.press('Enter')
    await expect(heading(page, 'Forgot your password?')).toBeVisible()
    await expect(emailField(page)).toHaveValue(typed)
    expect(wholeAddress(page)).toBe('/forgot-password')
    expect(await page.evaluate(() => JSON.stringify(window.history.state)), 'not in the history either').not.toContain(typed)

    await page.getByRole('link', { name: 'Back to sign in' }).click()
    await expect(heading(page, 'Sign in')).toBeVisible()
    expect(wholeAddress(page)).toBe('/login')
  }
})

for (const which of ['forgot', 'reset'] as const) {
  for (const who of ['signed out', 'signed in'] as const) {
    test(`back to sign in: ${which}, ${who}`, async ({ page }) => {
      if (who === 'signed in') await signedIn(page, user)
      const api = await mockApi(page, [], { allow: who === 'signed in' ? landingStubs() : [] })
      const sent = await answer(page, 'reset-password', [{ status: 400, body: { detail: 'Invalid or expired token' } }])
      const address = which === 'forgot' ? '/forgot-password' : RESET
      await page.goto(address)
      const back = page.getByRole('link', { name: 'Back to sign in' })
      await expect(back).toBeVisible()
      const put = who === 'signed in' ? SEEDED : NOBODY
      const home = who === 'signed in' ? '/' : '/login'
      expect(await storedSession(page), 'on arrival').toEqual(put)
      await back.click()
      await expect(heading(page, who === 'signed in' ? 'Home' : 'Sign in')).toBeVisible()
      expect(wholeAddress(page)).toBe(home)
      expect(await storedSession(page), 'after going back').toEqual(put)

      if (which === 'reset') {
        // A link the server refuses signs nobody out, and neither does asking for another.
        await page.goto(address)
        expect(await storedSession(page), 'on arrival').toEqual(put)
        await fillPasswords(page, GOOD)
        await saveButton(page).click()
        await expect(heading(page, "This link doesn't work any more")).toBeVisible()
        expect(await storedSession(page), 'after the refusal').toEqual(put)
        await page.getByRole('button', { name: 'Email me a new link' }).click()
        await expect(heading(page, 'Forgot your password?')).toBeVisible()
        expect(wholeAddress(page)).toBe('/forgot-password')
        expect(await storedSession(page), 'after asking for another').toEqual(put)
        expect(sent.bodies).toHaveLength(1)
      }
      expect(api.count('POST', '/auth/logout')).toBe(0)
    })
  }
}

test('asking for a link', async ({ page }) => {
  await fake(page)
  const sent = await answer(page, 'forgot-password', [{ status: 200, body: { message: 'first words' } }, { status: 200, body: { message: 'other words' } }], true)
  await page.goto('/forgot-password')

  await linkButton(page).click()
  await expect(page.getByText(EMAIL_ERROR), 'an empty field is told too').toBeVisible()
  await emailField(page).fill('not-an-email')
  await expect(page.getByText(EMAIL_ERROR)).toBeVisible()
  await expect(linkButton(page)).toBeDisabled()
  await emailField(page).press('Enter')
  await settled(page)
  expect(sent.bodies, 'nothing is sent').toEqual([])

  await emailField(page).fill('  ada@example.com  ')
  await linkButton(page).click()
  const sending = page.getByRole('button', { name: 'Sending…' })
  await expect(sending).toBeVisible()
  await sending.click({ force: true })
  await emailField(page).press('Enter')
  await settled(page)
  expect(sent.bodies).toEqual([{ email: 'ada@example.com' }])
  sent.release()

  const confirmation = async (address: string) => {
    await expect(heading(page, 'Check your email')).toBeVisible()
    await expect(page.getByText(`If ${address} has an account, a link to choose a new password is on its way. It works once, for 4 hours. If it doesn't come in a few minutes, look in your spam folder.`)).toBeVisible()
    const words = await page.locator('h1').locator('xpath=ancestor::div[1]').innerText()
    return { words: words.replace(address, '<address>'), buttons: await page.getByRole('button').allInnerTexts() }
  }
  const first = await confirmation('ada@example.com')
  expect(first.buttons).toEqual(['Use another address'])
  expect(first.words).not.toContain('first words')

  await page.getByRole('button', { name: 'Use another address' }).click()
  await expect(emailField(page)).toBeFocused()
  await emailField(page).fill('bea@example.com')
  await emailField(page).press('Enter')
  const second = await confirmation('bea@example.com')
  expect(sent.bodies).toEqual([{ email: 'ada@example.com' }, { email: 'bea@example.com' }])
  expect(sent.methods).toEqual(['POST', 'POST'])
  expect(second, 'the same words and buttons for another address').toEqual(first)
})

const ASK_FAILURES = [
  { how: 'no connection', reply: 'offline' as const },
  { how: '500', reply: { status: 500, body: { detail: 'server words' } } },
  { how: '422', reply: { status: 422, body: { detail: [{ loc: ['body', 'email'], msg: 'server words' }] } } },
  { how: '404 no such account', reply: { status: 404, body: { detail: 'server words: there is no such account' } } },
]
for (const { how, reply } of ASK_FAILURES) {
  test(`asking fails: ${how}`, async ({ page }) => {
    await fake(page)
    const sent = await answer(page, 'forgot-password', [reply, { status: 200 }])
    await page.goto('/forgot-password')
    await emailField(page).fill('ada@example.com')
    await linkButton(page).click()
    await expect(page.getByRole('alert')).toHaveText(SEND_FAILED)
    await expect(page.getByText('server words')).toHaveCount(0)
    await expect(emailField(page)).toHaveValue('ada@example.com')
    await linkButton(page).click()
    await expect(heading(page, 'Check your email')).toBeVisible()
    expect(sent.bodies).toHaveLength(2)
  })
}

for (const which of ['forgot', 'reset'] as const) {
  test(`public page stays open: ${which}`, async ({ page }) => {
    // Put there once, not on every load as `signedIn` does: a session that ran out must stay gone.
    await page.addInitScript((saved) => {
      if (sessionStorage.getItem('seeded')) return
      sessionStorage.setItem('seeded', '1')
      localStorage.setItem('access_token', 'e2e-access-token')
      localStorage.setItem('user', saved)
    }, JSON.stringify(user))
    await mockApi(page, [meRoute(user)], { allow: landingStubs() })
    // From `expired` on, every call but the page's own is refused, the refresh among them.
    let expired = false
    let refused = 0
    await page.route('**/api/v1/**', async (route) => {
      if (!expired || /forgot-password|reset-password/.test(route.request().url())) return route.fallback()
      refused += 1
      await route.fulfill({ status: 401, contentType: 'application/json', body: '{"detail":"expired"}' })
    })
    const sent = await answer(page, `${which}-password`, [{ status: 200 }])
    await page.goto(which === 'forgot' ? '/forgot-password' : RESET)
    if (which === 'forgot') await emailField(page).fill('ada@example.com')
    else await fillPasswords(page, GOOD)
    const address = page.url()

    expired = true
    // The app's own form for a new entry reads what it needs, and is refused.
    await page.locator('[data-add-entry]').filter({ visible: true }).click()
    await expect.poll(() => page.evaluate(() => localStorage.getItem('access_token'))).toBeNull()
    expect(refused).toBeGreaterThan(1)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(page.url()).toBe(address)
    if (which === 'forgot') {
      await expect(emailField(page)).toHaveValue('ada@example.com')
      await linkButton(page).click()
      await expect(heading(page, 'Check your email')).toBeVisible()
    } else {
      await expect(passwordField(page)).toHaveValue(GOOD)
      await expect(confirmField(page)).toHaveValue(GOOD)
      await saveButton(page).click()
      await expect(page.getByText(CHANGED)).toBeVisible()
      await expect(page).toHaveURL(/\/login\?/)
    }
    expect(sent.bodies).toHaveLength(1)
  })
}

const SAVES = [
  { who: 'signed out', logout: 'answered' },
  { who: 'signed in', logout: 'answered' },
  { who: 'signed in', logout: 'no connection' },
] as const
for (const { who, logout } of SAVES) {
  test(`a new password is saved: ${who}${logout === 'answered' ? '' : ', signing out with no connection'}`, async ({ page }) => {
    const spaced = `  ${GOOD}  `
    if (who === 'signed in') await signedIn(page, user)
    await mockApi(page, [], { allow: [probe, ...(who === 'signed in' ? landingStubs() : [])] })
    let signedOut = 0
    let signOutMethod = ''
    await page.route('**/api/v1/auth/logout', async (route) => {
      signedOut += 1
      signOutMethod = route.request().method()
      if (logout === 'no connection') return route.abort('internetdisconnected')
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"message":"ok"}' })
    })
    const sent = await answer(page, 'reset-password', [{ status: 200 }], true)
    const before = who === 'signed in' ? '/' : '/login'
    await page.goto(before)
    await page.goto(RESET)
    if (who === 'signed in') await page.evaluate(() => localStorage.setItem('refresh_token', 'left-over'))
    await expect(page.getByText(SIGNS_OUT)).toBeVisible()
    const whole = await storedSession(page)
    expect(whole).toEqual(who === 'signed in' ? ['e2e-access-token', 'left-over', JSON.stringify(user)] : NOBODY)
    await fillPasswords(page, spaced)
    await saveButton(page).click()
    const saving = page.getByRole('button', { name: 'Saving…' })
    await expect(saving).toBeVisible()
    await saving.click({ force: true })
    await confirmField(page).press('Enter')
    await settled(page)
    expect(sent.bodies).toEqual([{ token: LINK_TOKEN, new_password: spaced }])
    expect(sent.methods).toEqual(['POST'])
    expect(signedOut, 'nobody is signed out before the save has worked').toBe(0)
    expect(await storedSession(page), 'the session is whole while the save is out').toEqual(whole)
    sent.release()

    await expect(heading(page, 'Sign in')).toBeVisible()
    await expect(page.getByText(CHANGED)).toBeVisible()
    await expect.poll(() => signedOut).toBe(who === 'signed in' ? 1 : 0)
    expect(signOutMethod).toBe(who === 'signed in' ? 'POST' : '')
    expect(await storedSession(page)).toEqual([null, null, null])
    expect(sent.bodies).toHaveLength(1)

    await page.goBack()
    await expect.poll(() => new URL(page.url()).pathname).toBe(before)
    await expect(passwordField(page)).toHaveCount(0)
  })
}

const UNSAVABLE = [
  { why: 'fewer than 8 characters', password: 'Abcde1!', confirm: 'Abcde1!', told: RULES_ERROR },
  { why: 'no uppercase letter', password: 'abcdef1!', confirm: 'abcdef1!', told: RULES_ERROR },
  { why: 'no lowercase letter', password: 'ABCDEF1!', confirm: 'ABCDEF1!', told: RULES_ERROR },
  { why: 'no number', password: 'Abcdefg!', confirm: 'Abcdefg!', told: RULES_ERROR },
  { why: 'no special character', password: 'Abcdefg1', confirm: 'Abcdefg1', told: RULES_ERROR },
  { why: 'the two differ', password: GOOD, confirm: `${GOOD}x`, told: MISMATCH },
]
for (const { why, password, confirm, told } of UNSAVABLE) {
  test(`a password that can't be saved: ${why}`, async ({ page }) => {
    await fake(page)
    const sent = await answer(page, 'reset-password', [{ status: 200 }])
    await page.goto(RESET)
    await fillPasswords(page, password, confirm)
    await saveButton(page).click()
    const field = told === MISMATCH ? confirmField(page) : passwordField(page)
    await expect(field).toHaveAttribute('aria-invalid', 'true')
    await expect(field).toHaveAccessibleDescription(told)
    await expect(page.locator('li svg[data-icon="requirement-unmet"]')).toHaveCount(told === MISMATCH ? 0 : 1)
    await settled(page)
    expect(sent.bodies).toEqual([])
  })
}

const DEAD_LINKS = [
  { why: '400', address: RESET, reply: { status: 400, body: { detail: 'Invalid or expired token' } } },
  { why: 'token too short', address: '/reset-password?token=zq7short', reply: { status: 422, body: { detail: [{ loc: ['body', 'token'], msg: 'String should have at least 10 characters', input: 'zq7short' }] } } },
  {
    why: 'token and password both named',
    address: '/reset-password?token=echoed',
    reply: {
      status: 422,
      body: {
        detail: [
          { loc: ['body', 'token'], msg: 'echoed token words', input: 'echoed' },
          { loc: ['body', 'new_password'], msg: 'echoed password words', input: GOOD },
        ],
      },
    },
  },
  { why: 'no token', address: '/reset-password', reply: undefined },
  { why: 'empty token', address: '/reset-password?token=', reply: undefined },
]
for (const { why, address, reply } of DEAD_LINKS) {
  test(`a link that doesn't work: ${why}`, async ({ page }) => {
    await fake(page)
    const sent = await answer(page, 'reset-password', [reply ?? { status: 200 }])
    await page.goto(address)
    if (reply) {
      await fillPasswords(page, GOOD)
      await saveButton(page).click()
    }
    await expect(heading(page, "This link doesn't work any more")).toBeVisible()
    await expect(page.getByText('It may have been used already, or be more than 4 hours old.')).toBeVisible()
    await expect(page.locator('input[type="password"], input[autocomplete="new-password"]')).toHaveCount(0)
    // The case's own token, where it has one: neither it nor the password is in the page's words or in any field.
    const token = new URL(address, 'http://site').searchParams.get('token')
    const markers = token ? [token, GOOD] : [GOOD]
    const shown = await page.locator('body').innerText()
    const values = await page.locator('input, textarea').evaluateAll((all) => all.map((field) => (field as HTMLInputElement).value))
    expect(markers.filter((marker) => [shown, ...values].some((text) => text.includes(marker)))).toEqual([])
    await page.getByRole('button', { name: 'Email me a new link' }).click()
    await expect(heading(page, 'Forgot your password?')).toBeVisible()
    await expect(page).toHaveURL(/\/forgot-password$/)
    await settled(page)
    expect(sent.bodies).toEqual(reply ? [{ token, new_password: GOOD }] : [])
  })
}

const LONG = `Aa1!${'x'.repeat(97)}`
const TOO_LONG = 'String should have at most 100 characters'
const SAVE_FAILURES = [
  { how: '422 for the password', first: LONG, then: LONG.slice(0, 100), told: TOO_LONG, reply: { status: 422, body: { detail: [{ type: 'string_too_long', loc: ['body', 'new_password'], msg: TOO_LONG, input: LONG }] } } },
  { how: '429', told: 'Too many tries. Wait a while, then try again.', reply: { status: 429, body: { detail: 'Too many requests. Try again later.' } } },
  { how: '500', told: NOT_SAVED, reply: { status: 500, body: { detail: 'server words' } } },
  { how: 'no connection', told: "Your password wasn't saved: there's no connection. Check it, then try again.", reply: 'offline' as const },
]
for (const { how, told, reply, first = GOOD, then = first } of SAVE_FAILURES) {
  test(`saving fails: ${how}`, async ({ page }) => {
    await fake(page)
    const sent = await answer(page, 'reset-password', [reply, { status: 200 }])
    await page.goto(RESET)
    await fillPasswords(page, first)
    await saveButton(page).click()
    if (how.startsWith('422')) await expect(passwordField(page)).toHaveAccessibleDescription(told)
    else await expect(page.getByRole('alert')).toHaveText(told)
    const shown = await page.locator('body').innerText()
    expect(shown).not.toContain(first)
    expect(shown).not.toContain('server words')
    await expect(passwordField(page)).toHaveValue(first)
    await expect(confirmField(page)).toHaveValue(first)

    if (then !== first) await fillPasswords(page, then)
    await saveButton(page).click()
    await expect(page.getByText(CHANGED)).toBeVisible()
    expect(sent.bodies).toEqual([
      { token: LINK_TOKEN, new_password: first },
      { token: LINK_TOKEN, new_password: then },
    ])
  })
}

interface Trace {
  transaction?: string
  spans?: { description?: string }[]
}

test('nothing private is left behind', async ({ page }) => {
  const TOKEN = 'MARKERtoken-abcdefghijklmnop'
  const FIRST = 'MARKERfirst-Password-1!'
  const SECOND = 'MARKERsecond-Password-2!'
  const MARKERS = [TOKEN, FIRST, SECOND]
  const leaks = (text: string) => MARKERS.filter((marker) => text.includes(marker))

  // Test only (see utils/sentry.ts): Sentry's client sends here, and the spec reads what it was sent.
  await page.addInitScript((dsn) => Object.assign(window, { e2eSentryDsn: dsn }), 'https://key@sentry.invalid/1')
  const reported: string[] = []
  await page.route('https://sentry.invalid/**', async (route) => {
    reported.push(route.request().postData() ?? '')
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
  })
  const said: string[] = []
  page.on('console', (message) => said.push(`${message.text()} ${message.location().url}`))
  page.on('pageerror', (error) => said.push(`${error.message} ${error.stack}`))
  const requests: Request[] = []
  page.on('request', (request) => requests.push(request))
  // Every write to either storage, from before the page's first script.
  const written: string[] = []
  await page.exposeFunction('noteWrite', (write: string) => void written.push(write))
  await page.addInitScript(() => {
    const set = Storage.prototype.setItem
    Storage.prototype.setItem = function (key: string, value: string) {
      void (window as unknown as { noteWrite: (write: string) => Promise<void> }).noteWrite(`${key}=${value}`)
      set.call(this, key, value)
    }
  })

  // Into the built files: the app's store and router, for the spec to read, and a way to break the page.
  let exposed = 0
  await page.route('**/assets/index-*.js', async (route) => {
    const response = await route.fetch()
    let code = await response.text()
    for (const [name, make] of [['store', 'configureStore('], ['router', 'createRouter(']]) {
      const spoiled = code.replace(`const ${name} = ${make}`, `const ${name} = window.e2e_${name} = ${make}`)
      if (spoiled !== code) exposed += 1
      code = spoiled
    }
    await route.fulfill({ response, body: code })
  })
  await page.route('**/assets/ResetPassword-*.js', async (route) => {
    const response = await route.fetch()
    const code = await response.text()
    const spoiled = code.replace(/function ResetForm\([^)]*\) \{/, '$& if (window.breakPage) throw new Error("the page itself broke");')
    expect(spoiled, 'the error was put in').not.toBe(code)
    await route.fulfill({ response, body: spoiled })
  })

  await fake(page)
  const sent = await answer(page, 'reset-password', [{ status: 422, body: { detail: [{ loc: ['body', 'new_password'], msg: 'made-up refusal', input: FIRST }] } }])
  // A request of the page's load, held, so that its trace is still open when the password is sent.
  let release: () => void = () => undefined
  const released = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/api/v1/e2e-held', async (route) => {
    await released
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
  })

  /** What the browser and the app keep. `left`: the page is gone, so the router's own state is looked at too. */
  const kept = async (left = false) => {
    const held = await page.evaluate((alsoState) => {
      const app = window as unknown as { e2e_store: { getState: () => unknown }; e2e_router: { state: { location: { state: unknown } } } }
      return JSON.stringify([{ ...localStorage }, { ...sessionStorage }, app.e2e_store.getState(), alsoState ? [window.history.state, app.e2e_router.state.location.state] : null])
    }, left)
    expect(leaks(held), 'kept by the browser or the app').toEqual([])
  }

  await page.goto(`/reset-password?token=${TOKEN}`)
  await page.evaluate(() => void fetch('/api/v1/e2e-held'))
  await fillPasswords(page, FIRST, SECOND)
  expect(exposed, 'the store and the router can be read').toBe(2)
  for (const field of ['New password', 'Confirm password']) {
    const box = page.getByLabel(field, { exact: true }).locator('xpath=..')
    await box.getByRole('button', { name: 'Show password' }).click()
    await expect(page.getByLabel(field, { exact: true })).toHaveAttribute('type', 'text')
    await box.getByRole('button', { name: 'Hide password' }).click()
    await expect(page.getByLabel(field, { exact: true })).toHaveAttribute('type', 'password')
  }
  await saveButton(page).click()
  await expect(confirmField(page)).toHaveAccessibleDescription(MISMATCH)
  await settled(page)
  expect(sent.bodies, 'nothing is sent while they differ').toEqual([])
  await kept()

  await confirmField(page).fill(FIRST)
  await saveButton(page).click()
  await expect(passwordField(page)).toHaveAccessibleDescription('made-up refusal')
  release()
  await kept()

  // The trace of the page's load ends with the request in it, while the page is still open.
  const items = () => reported.flatMap((envelope) => envelope.split('\n'))
  // An envelope is lines of JSON. A transaction's own body says its type and carries its name.
  const traces = () =>
    items().flatMap((line) => {
      if (!line.startsWith('{')) return []
      const item = JSON.parse(line) as Trace & { type?: string }
      return item.type === 'transaction' && item.transaction !== undefined ? [item] : []
    })
  const coversReset = (trace: Trace) => (trace.spans ?? []).some((span) => /^POST \S*\/auth\/reset-password$/.test(span.description ?? ''))
  await expect.poll(() => traces().some(coversReset), { message: 'a trace with a span for the reset POST', timeout: 45_000 }).toBe(true)

  await page.evaluate(() => Object.assign(window, { breakPage: true }))
  await passwordField(page).press('End')
  await passwordField(page).press('x')
  await expect(page.getByText('Something went wrong')).toBeVisible()
  await kept()
  await expect.poll(() => items().some((line) => line.includes('"exception"') && line.includes('the page itself broke')), { message: 'an error report is sent' }).toBe(true)
  const before = traces().length

  await page.evaluate(() => (window as unknown as { e2e_router: { navigate: (to: unknown) => Promise<void> } }).e2e_router.navigate({ to: '/login', search: {} }))
  await expect(heading(page, 'Sign in')).toBeVisible()
  await kept(true)
  // The move away is traced too, from the address with the token.
  await expect
    .poll(() => traces().slice(before).map((trace) => trace.transaction), { message: 'a later trace, of the page that was left to', timeout: 45_000 })
    .toContain('/login')

  expect(leaks(reported.join('\n')), 'sent to Sentry').toEqual([])
  expect(leaks(said.join('\n')), 'in the console').toEqual([])
  await kept(true)
  expect(requests[0].url(), 'the page’s own request comes first').toContain(TOKEN)
  const carried: unknown[] = []
  for (const request of requests.slice(1)) {
    const at = request.url().split('?')[0]
    const headers = await request.allHeaders()
    expect(leaks(`${request.url()} ${JSON.stringify(headers)}`), `address and headers of ${at}`).toEqual([])
    const body = request.postDataBuffer()?.toString() ?? ''
    if (leaks(body).length > 0) carried.push([request.method(), new URL(request.url()).pathname, JSON.parse(body) as unknown])
  }
  expect(carried, 'only in the body of the one request').toEqual([['POST', '/api/v1/auth/reset-password', { token: TOKEN, new_password: FIRST }]])
  expect(leaks(written.join('\n')), 'written to storage').toEqual([])
  await page.evaluate(() => localStorage.setItem('canary', 'seen'))
  await expect.poll(() => written, { message: 'writes are noted' }).toContain('canary=seen')
})

const WIDTHS = [360, 390, 768, 1440]

/** Where the frame stands: the column, the card and the heading's style. */
const frame = (page: Page) =>
  page.evaluate(() => {
    const at = (element: Element) => {
      const box = element.getBoundingClientRect()
      return { x: Math.round(box.x), width: Math.round(box.width) }
    }
    const title = document.querySelector('h1')!
    const header = title.parentElement!
    const card = document.querySelector('.card')!
    const style = getComputedStyle(title)
    return {
      column: at(header.parentElement!),
      card: at(card),
      cardPadding: getComputedStyle(card).padding,
      headerMargin: getComputedStyle(header).margin,
      brand: header.firstElementChild!.textContent,
      brandClass: header.firstElementChild!.className,
      heading: [style.fontFamily, style.fontSize, style.fontWeight, style.lineHeight, style.color, style.textAlign],
    }
  })

async function fits(page: Page, touch: boolean): Promise<void> {
  const widths = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth])
  expect(widths[0], 'nothing scrolls sideways').toBeLessThanOrEqual(widths[1])
  if (!touch) return
  const small = await page.locator('.card').locator('input, button').evaluateAll((all) =>
    all.flatMap((element) => {
      const box = element.getBoundingClientRect()
      return box.height < 44 || box.width < 44 ? [`${element.outerHTML.slice(0, 80)} ${box.width}x${box.height}`] : []
    }),
  )
  expect(small, 'at least 44px on touch').toEqual([])
}

const FRAMED = [
  { name: 'forgot password', address: '/forgot-password', file: 'ForgotPassword' },
  { name: 'reset password', address: RESET, file: 'ResetPassword' },
]
for (const { name, address, file } of FRAMED) {
  test(`the frame of sign in: ${name}`, async ({ page }, info) => {
    test.setTimeout(90_000)
    await fake(page)
    await answer(page, 'forgot-password', [{ status: 200 }])
    const touch = info.project.name === 'phone'
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme })
      for (const width of WIDTHS) {
        await test.step(`${width} ${theme}`, async () => {
          await page.setViewportSize({ width, height: 900 })
          await page.goto('/login')
          await expect(heading(page, 'Sign in')).toBeVisible()
          await page.evaluate(() => document.fonts.ready)
          const signIn = await frame(page)
          await page.goto(address)
          await expect(page.getByRole('link', { name: 'Back to sign in' })).toBeVisible()
          await page.evaluate(() => document.fonts.ready)
          await expect.poll(() => frame(page)).toEqual(signIn)
          if (file === 'ResetPassword') {
            await fillPasswords(page, 'abc', 'abd')
            await saveButton(page).click()
            await expect(page.getByText(RULES_ERROR)).toBeVisible()
            await fits(page, touch)
          } else {
            await fits(page, touch)
            await emailField(page).fill(`${'a-very-long-address-'.repeat(4)}@example.com`)
            await linkButton(page).click()
            await expect(heading(page, 'Check your email')).toBeVisible()
            await fits(page, touch)
          }
        })
      }
    }

    await page.route(`**/assets/${file}-*.js`, (route) => route.abort())
    await page.goto(address)
    await expect(page.getByTestId('page-unavailable')).toBeVisible()
    await expect(page.getByTestId('page-unavailable').getByRole('button')).toBeVisible()
  })
}

/** STU-1033: the two older pages of the account, in each of their states, with what they say. */
const OLDER: ReadonlyArray<{ name: string; open: (page: Page) => Promise<void> }> = [
  {
    name: 'sign up',
    open: async (page) => {
      await page.goto('/register')
      await expect(signUp(page)).toBeVisible()
      await expect(page.getByText('Or sign in to your existing account')).toBeVisible()
      await expect(page.getByRole('link', { name: 'sign in to your existing account' })).toHaveAttribute('href', '/login')
      for (const [id, type, auto] of [
        ['firstName', 'text', null],
        ['lastName', 'text', null],
        ['email', 'email', 'email'],
        ['password', 'password', 'new-password'],
        ['confirmPassword', 'password', 'new-password'],
      ] as const) {
        const field = page.locator(`#${id}`)
        await expect(field).toHaveAttribute('name', id)
        await expect(field).toHaveAttribute('type', type)
        expect(await field.getAttribute('autocomplete'), id).toBe(auto)
      }
      await expect(page.getByRole('button', { name: 'Create account' })).toBeVisible()
    },
  },
  {
    name: 'verify email, waiting',
    open: async (page) => {
      await page.route('**/api/v1/auth/verify-email', () => new Promise<void>(() => undefined))
      await page.goto('/verify-email?token=made-up')
      await expect(heading(page, 'Verifying your email...')).toBeVisible()
      await expect(page.getByTestId('spinner')).toBeVisible()
    },
  },
  {
    name: 'verify email, done',
    open: async (page) => {
      await page.clock.install()
      await page.goto('/verify-email?token=made-up')
      await expect(heading(page, 'Email verified!')).toBeVisible()
      await expect(page.getByText('Your email has been successfully verified. Starting your onboarding in 5 seconds...')).toBeVisible()
      await expect(page.getByRole('button', { name: 'Continue now' })).toBeVisible()
      await page.clock.runFor(1000)
      await expect(page.getByText('Starting your onboarding in 4 seconds...')).toBeVisible()
    },
  },
  {
    name: 'verify email, failed',
    open: async (page) => {
      await page.goto('/verify-email')
      await expect(heading(page, 'Verification failed')).toBeVisible()
      await expect(page.getByText('No verification token provided.')).toBeVisible()
      await expect(page.getByRole('button', { name: 'Go to login' })).toBeVisible()
    },
  },
]

for (const older of OLDER)
  test(`the same frame as sign in: ${older.name}`, async ({ page }) => {
    await mockApi(page, [apiRoute<{ message: string }>('POST', '/auth/verify-email', { message: 'Email verified' })])
    for (const width of [360, 1440]) {
      await test.step(`${width}`, async () => {
        await page.setViewportSize({ width, height: 900 })
        await page.goto('/login')
        await expect(heading(page, 'Sign in')).toBeVisible()
        await page.evaluate(() => document.fonts.ready)
        const signIn = await frame(page)
        await older.open(page)
        await page.evaluate(() => document.fonts.ready)
        await expect.poll(() => frame(page)).toEqual(signIn)
        expect(signIn.brand).toBe('Tally & Trace')
        await fits(page, false)
      })
    }
  })

test('ready for a password manager', async ({ page }) => {
  await fake(page)
  const asked = await answer(page, 'forgot-password', [{ status: 200 }])
  const saved = await answer(page, 'reset-password', [{ status: 200 }])

  await page.goto('/forgot-password')
  await expect(emailField(page)).toHaveAttribute('autocomplete', 'email')
  const askForm = page.locator('form').filter({ has: emailField(page) })
  await expect(askForm.getByRole('button', { name: 'Email me a link' })).toHaveAttribute('type', 'submit')
  await emailField(page).fill('ada@example.com')
  await emailField(page).press('Enter')
  await expect(heading(page, 'Check your email')).toBeVisible()
  expect(asked.bodies).toHaveLength(1)

  await page.goto(RESET)
  await expect(passwordField(page)).toHaveAttribute('autocomplete', 'new-password')
  await expect(confirmField(page)).toHaveAttribute('autocomplete', 'new-password')
  const saveForm = page.locator('form').filter({ has: passwordField(page) }).filter({ has: confirmField(page) })
  await expect(saveForm.getByRole('button', { name: 'Save new password' })).toHaveAttribute('type', 'submit')
  await fillPasswords(page, GOOD)
  await confirmField(page).press('Enter')
  await expect(page.getByText(CHANGED)).toBeVisible()
  expect(saved.bodies).toHaveLength(1)
})

/** The sign-up form with `abc1` as its password: x, y, width, height. */
const SIGN_UP = {
  desktop: {
    card: [496, 183, 448, 682],
    fields: [[529, 242, 183, 40], [728, 242, 183, 40], [529, 328, 382, 40], [529, 414, 382, 40], [529, 500, 382, 40], [879, 510, 20, 20], [529, 730, 382, 40], [879, 740, 20, 20], [529, 790, 382, 42]],
    list: [529, 568, 382, 116],
    firstRule: [529, 568, 382, 20],
  },
  phone: {
    card: [16, 183, 358, 790],
    fields: [[49, 242, 292, 44], [49, 328, 292, 44], [49, 418, 292, 44], [49, 508, 292, 44], [49, 598, 292, 44], [309, 610, 20, 20], [49, 832, 292, 44], [309, 844, 20, 20], [49, 896, 292, 44]],
    list: [49, 670, 292, 116],
    firstRule: [49, 670, 292, 20],
  },
}
const RULES = ['At least 8 characters', 'One uppercase letter', 'One lowercase letter', 'One number', 'One special character (!@#$%^&*().-_+=)']

test('the sign-up password list', async ({ page }, info) => {
  await fake(page)
  await page.goto('/register')
  await page.locator('#password').fill('abc1')
  await page.evaluate(() => document.fonts.ready)
  const before = SIGN_UP[info.project.name as keyof typeof SIGN_UP]
  const rules = page.locator('form li')
  const measure = () =>
    page.evaluate(() => {
      const box = (element: Element) => {
        const r = element.getBoundingClientRect()
        return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]
      }
      return {
        card: box(document.querySelector('.card')!),
        fields: [...document.querySelectorAll('form input, form button')].map(box),
        list: box(document.querySelector('form ul')!),
        firstRule: box(document.querySelector('form li')!),
      }
    })
  expect(await measure()).toEqual(before)
  await expect(page.getByText('Password requirements:')).toBeVisible()
  await expect(rules).toHaveText(RULES)
  const marks = () => rules.evaluateAll((all) => all.map((rule) => `${rule.className} ${rule.querySelector('svg')?.getAttribute('data-icon')}`))
  const unmet = 'flex items-center text-muted requirement-unmet'
  const met = 'flex items-center text-ok check'
  expect(await marks()).toEqual([unmet, unmet, met, met, unmet])
  await page.locator('#password').fill(GOOD)
  await expect(rules.locator('svg[data-icon="check"]')).toHaveCount(5)
  expect(await marks()).toEqual([met, met, met, met, met])
})

for (const account of ['demo user', 'demo partner']) {
  test(`demo buttons still sign in: ${account}`, async ({ page }) => {
    const api = await mockApi(page, [loginRoute(session), meRoute(user)], { allow: landingStubs() })
    await page.goto('/login')
    await page.getByRole('button', { name: `Sign in as ${account}` }).click()
    await expect(heading(page, 'Home')).toBeVisible()
    expect(api.bodies('POST', '/auth/login')).toEqual([{ email: account === 'demo user' ? 'demo@example.com' : 'demo.partner@example.com', password: 'password123' }])
  })
}

test('resending the verification email still works', async ({ page }) => {
  const api = await mockApi(page, [errorRoute('POST', '/auth/login', 403, 'Email not verified'), apiRoute('POST', '/auth/resend-verification', { message: 'Verification email sent.' })])
  await page.goto('/login')
  await emailField(page).fill(user.email)
  await page.getByLabel('Password').fill(GOOD)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('button', { name: 'Resend verification email' }).click()
  await expect(page.getByText('Verification email sent.')).toBeVisible()
  expect(api.bodies('POST', '/auth/resend-verification')).toEqual([{ email: user.email }])
})

// Who is signed in, and where the reader is, when a save that was slow to answer works.
const second: User = { ...user, id: 2, email: 'bea@example.com', first_name: 'Bea' }

/** A held save, sent. `signedOut` counts the sign-outs. */
async function sendHeld(page: Page, who: 'signed in' | 'signed out', from?: string, held = true) {
  if (who === 'signed in') await signedIn(page, user)
  await mockApi(page, [], { allow: [probe, ...(who === 'signed in' ? landingStubs() : [])] })
  const count = { signedOut: 0 }
  await page.route('**/api/v1/auth/logout', async (route) => {
    count.signedOut += 1
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{"message":"ok"}' })
  })
  const sent = await answer(page, 'reset-password', [{ status: 200 }], held)
  await page.goto(from ?? RESET)
  if (from) {
    await expect(heading(page, 'Home').or(signUp(page))).toBeVisible()
    await moveTo(page, RESET)
  }
  await fillPasswords(page, GOOD)
  return { sent, count }
}

/** The app has had the answer and done what it does at once. */
async function answered(page: Page, release: () => void): Promise<void> {
  const reply = page.waitForResponse('**/api/v1/auth/reset-password')
  release()
  await (await reply).finished()
  await settled(page)
}

/** The paths this tab's history holds. */
const entries = (page: Page) =>
  page.evaluate(() => (window as unknown as { navigation: { entries: () => { url: string }[] } }).navigation.entries().map((entry) => new URL(entry.url).pathname))

test('a late answer leaves a second person signed in', async ({ page, context }) => {
  const { sent, count } = await sendHeld(page, 'signed in')
  await saveButton(page).click()
  await expect.poll(() => sent.bodies.length).toBe(1)

  // Another tab of the same site signs in as someone else, writing what the app writes.
  const other = await context.newPage()
  await other.route('**/blank', (route) => route.fulfill({ contentType: 'text/html', body: '<title>other tab</title>' }))
  await other.goto('/blank')
  await other.evaluate((saved) => {
    localStorage.removeItem('user')
    localStorage.setItem('access_token', 'second-token')
    localStorage.setItem('user', saved)
  }, JSON.stringify(second))
  await expect(passwordField(page), 'this tab has ended the first visit').toHaveValue('')

  await answered(page, sent.release)
  await expect(page.getByText(CHANGED)).toBeVisible()
  expect(count.signedOut).toBe(0)
  expect(await storedSession(page)).toEqual(['second-token', null, JSON.stringify(second)])
})

for (const who of ['signed in', 'signed out'] as const) {
  test(`gone by the link while the save is out: ${who}`, async ({ page }) => {
    const { sent, count } = await sendHeld(page, who)
    await saveButton(page).click()
    await page.getByRole('link', { name: 'Back to sign in' }).click()
    await expect(heading(page, who === 'signed in' ? 'Home' : 'Sign in')).toBeVisible()
    await answered(page, sent.release)

    await expect(heading(page, 'Sign in')).toBeVisible()
    await expect(page.getByText(CHANGED)).toBeVisible()
    expect(count.signedOut).toBe(who === 'signed in' ? 1 : 0)
    expect(await storedSession(page)).toEqual(NOBODY)
    // Signed in, Home stays in the history: sign in is a new entry after it.
    if (who === 'signed in') expect((await entries(page)).slice(-2)).toEqual(['/', '/login'])
  })

  test(`gone by Back while the save is out: ${who}`, async ({ page }) => {
    const from = who === 'signed in' ? '/' : '/register'
    const { sent, count } = await sendHeld(page, who, from)
    await saveButton(page).click()
    await page.goBack()
    await expect(who === 'signed in' ? heading(page, 'Home') : signUp(page)).toBeVisible()
    await answered(page, sent.release)

    if (who === 'signed in') {
      await expect(heading(page, 'Sign in')).toBeVisible()
      await expect(page.getByText(CHANGED)).toBeVisible()
      expect(count.signedOut).toBe(1)
      expect((await entries(page)).slice(-2)).toEqual(['/', '/login'])
    } else {
      await expect(signUp(page)).toBeVisible()
      expect(wholeAddress(page)).toBe('/register')
      expect(count.signedOut).toBe(0)
      await expect(page.getByText(CHANGED)).toHaveCount(0)
    }
    expect(await storedSession(page)).toEqual(NOBODY)
  })
}

test('a page still loading counts as gone', async ({ page }) => {
  let release: () => void = () => undefined
  const released = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/assets/Register-*.js', async (route) => {
    await released
    await route.fallback()
  })
  const { sent } = await sendHeld(page, 'signed out')
  await saveButton(page).click()
  await moveTo(page, '/register')
  await answered(page, sent.release)
  release()
  await expect(signUp(page)).toBeVisible()
  expect(wholeAddress(page)).toBe('/register')
})

for (const who of ['signed in', 'signed out'] as const) {
  test(`a slow sign-in page holds nothing up: ${who}`, async ({ page }) => {
    let release: () => void = () => undefined
    const released = new Promise<void>((resolve) => (release = resolve))
    await page.route('**/assets/Login-*.js', async (route) => {
      await released
      await route.fallback()
    })
    const { count } = await sendHeld(page, who, undefined, false)
    await saveButton(page).click()

    // Signed out at once, and the app's own loading screen until the page is here.
    await expect.poll(() => count.signedOut).toBe(who === 'signed in' ? 1 : 0)
    await expect.poll(() => storedSession(page)).toEqual(NOBODY)
    await expect(loadingScreen(page)).toBeVisible()
    await expect(saveButton(page)).toHaveCount(0)
    release()
    await expect(heading(page, 'Sign in')).toBeVisible()
    await expect(page.getByText(CHANGED)).toBeVisible()
  })
}

const LINK_A = '/reset-password?token=made-up-link-a'
const LINK_B = '/reset-password?token=made-up-link-b'

async function expectFresh(page: Page): Promise<void> {
  await expect(passwordField(page)).toHaveValue('')
  await expect(confirmField(page)).toHaveValue('')
  await expect(passwordField(page)).toHaveAttribute('type', 'password')
  await expect(saveButton(page)).toBeEnabled()
  await expect(page.getByText('Password requirements:')).toHaveCount(0)
  await expect(page.getByRole('alert')).toHaveCount(0)
}

test('another link starts empty', async ({ page }) => {
  await fake(page)
  await page.goto(LINK_A)
  await fillPasswords(page, GOOD)
  await page.getByRole('button', { name: 'Show password' }).first().click()
  await moveTo(page, LINK_B)
  await expectFresh(page)
})

for (const { how, first } of [
  { how: 'refused', first: { status: 400, body: { detail: 'Invalid or expired token' } } },
  { how: 'saved', first: { status: 200 } },
]) {
  test(`a late answer for the first link does nothing to the second: ${how}`, async ({ page }) => {
    await fake(page)
    const sent = await answer(page, 'reset-password', [first, { status: 200 }], true)
    await page.goto(LINK_A)
    await fillPasswords(page, GOOD)
    await saveButton(page).click()
    await moveTo(page, LINK_B)
    await expectFresh(page)
    await answered(page, sent.release)
    await expect(heading(page, 'Choose a new password')).toBeVisible()
    expect(wholeAddress(page)).toBe(LINK_B)
    await expectFresh(page)

    await fillPasswords(page, GOOD)
    await saveButton(page).click()
    await expect(page.getByText(CHANGED)).toBeVisible()
    expect(sent.bodies).toEqual([
      { token: 'made-up-link-a', new_password: GOOD },
      { token: 'made-up-link-b', new_password: GOOD },
    ])
  })
}

test('a press for another tab leaves no email here', async ({ page, context }) => {
  await fake(page)
  await page.goto('/login')
  await emailField(page).fill(user.email)
  for (const key of ['Control', 'Shift'] as const) {
    const opened = context.waitForEvent('page')
    await page.getByRole('link', { name: 'Forgot password?' }).click({ modifiers: [key] })
    await (await opened).close()
  }
  await moveTo(page, '/forgot-password')
  await expect(heading(page, 'Forgot your password?')).toBeVisible()
  await expect(emailField(page)).toHaveValue('')
})

test('an email meant for a page that failed to load is forgotten', async ({ page }) => {
  await fake(page)
  await page.goto('/login')
  await emailField(page).fill(user.email)
  await page.route('**/assets/ForgotPassword-*.js', (route) => route.abort())
  await page.getByRole('link', { name: 'Forgot password?' }).click()
  await expect(page.getByTestId('page-unavailable')).toBeVisible()
  await page.unroute('**/assets/ForgotPassword-*.js')
  await page.goBack()
  await expect(heading(page, 'Sign in')).toBeVisible()
  await moveTo(page, '/forgot-password')
  await expect(heading(page, 'Forgot your password?')).toBeVisible()
  await expect(emailField(page)).toHaveValue('')
})
