// STU-1037: two tabs of one browser that need a new access token at the same moment take turns, so both stay signed in.
// One fake server answers both tabs, as the real one does: a refresh token works once, a refusal answers 401 and clears
// the cookie, a success sets a new one. A tab that holds the turn is a held reply, or a lock the test takes itself.
import { expect, test } from '@playwright/test'
import type { BrowserContext, Page, Route } from '@playwright/test'
import type { User } from '@tally-trace/shared'
import { avatarButton } from './support/avatarMenu'
import { HOUSEHOLD_NOW, household, householdRoutes, wishlistRoutes } from './support/fixtures/household'
import { apiRoute, meRoute, mockApi } from './support/mockApi'

const READY_MS = 15_000
const LOCK = 'tally-trace-refresh'
const OLD_TOKEN = 'tok-old'
const LIVE_TOKEN = 'tok-live'
const JUN_TOKEN = 'jun-tok'
const AGAIN_TOKEN = 'tok-again'
const jun: User = { ...household.user, id: household.user.id + 1, email: 'jun@example.com', first_name: 'Jun', last_name: 'Reyes' }

const onPath = (path: string) => (url: URL) => url.pathname === `/api/v1${path}`

interface Seen {
  tab: number
  path: string
  token: string | undefined
}

/** One server for every tab of the browser. The browser's cookie jar is the one `jar`, which changes when a reply arrives. */
function fakeServer() {
  let jar: string | null = 'r0'
  let valid: string | null = 'r0'
  let rotated = 0
  const live = new Set<string>()
  const state = {
    live,
    /** The cookie each refresh was sent with. */
    refreshed: [] as (string | null)[],
    seen: [] as Seen[],
    /** Answers every refresh with a refusal. */
    refuse: false,
    /** A token a sign-in gets is already expired. */
    signInDead: false,
    /** The token the next sign-in as the same person gets. */
    signInWith: undefined as string | undefined,
    /** While there is one, every answer to a refresh waits for it. */
    gate: undefined as undefined | Promise<void>,
    /** The first refresh gets no answer until the test gives one. */
    neverAnswerFirst: false,
    /** The tab whose refresh got no answer, and the means to answer it later. */
    stuck: undefined as undefined | { tab: number; route: Route },
    /** Holds every answer to a refresh, and gives back what lets them go. */
    hold: () => {
      let open: () => void = () => undefined
      state.gate = new Promise<void>((resolve) => (open = resolve))
      return open
    },
    expireAll: () => live.clear(),
    seenBy: (tab: number, path: string) => state.seen.filter((s) => s.tab === tab && s.path === path),
  }
  const refresh = async (tab: number, route: Route): Promise<void> => {
    const sent = jar
    state.refreshed.push(sent)
    if (state.neverAnswerFirst && state.refreshed.length === 1) {
      state.stuck = { tab, route }
      return
    }
    const ok = !state.refuse && sent !== null && sent === valid
    let token = ''
    if (ok) {
      rotated += 1
      valid = `r${rotated}`
      token = `tok-${rotated}`
      live.add(token)
    }
    await state.gate
    if (!ok) {
      jar = null
      await route.fulfill({ status: 401, json: { detail: 'Refresh refused' } })
      return
    }
    jar = valid
    await route.fulfill({ json: { access_token: token, token_type: 'bearer', expires_in: 900 } })
  }
  return Object.assign(state, { refresh })
}
type Server = ReturnType<typeof fakeServer>

/** Both tabs reading `/auth/me` with an old token wait for each other, so their 401s come at the same moment. */
function together(count: number) {
  let arrived = 0
  let open: () => void = () => undefined
  const gate = new Promise<void>((resolve) => (open = resolve))
  return async () => {
    arrived += 1
    if (arrived >= count) open()
    await gate
  }
}

async function tabsOf(context: BrowserContext, page: Page, server: Server, options: { locks?: boolean | 'rejects'; seedToken?: string; meetAtMe?: boolean; blindToStorage?: boolean; signedOut?: boolean } = {}) {
  const other = await context.newPage()
  const tabs = [page, other]
  const meet = options.meetAtMe ? together(2) : undefined
  await context.addInitScript(
    ({ token, saved, locks, blind }: { token: string; saved: string; locks: boolean | 'rejects'; blind: boolean }) => {
      if (!locks) delete (Navigator.prototype as { locks?: unknown }).locks
      // A turn that is given up can be made to say so late, when the test says, so a wait can end after a sign-in.
      const asked = LockManager.prototype.request as (...args: unknown[]) => Promise<unknown>
      LockManager.prototype.request = function (this: LockManager, ...args: unknown[]) {
        return asked.apply(this, args).catch((error: unknown) => {
          const late = (window as unknown as { lateEnd?: Promise<void> }).lateEnd
          return (late ?? Promise.resolve()).then(() => Promise.reject(error))
        }) as never
      }
      if (locks === 'rejects') LockManager.prototype.request = () => Promise.reject(new DOMException('No turns here', 'SecurityError'))
      // This tab never hears of what another tab stores: it must find out for itself.
      if (blind) window.addEventListener('storage', (event) => event.stopImmediatePropagation(), true)
      if (window.localStorage.getItem('seeded')) return
      window.localStorage.setItem('seeded', '1')
      if (!token) return
      window.localStorage.setItem('access_token', token)
      window.localStorage.setItem('user', saved)
    },
    { token: options.signedOut ? '' : (options.seedToken ?? OLD_TOKEN), saved: JSON.stringify(household.user), locks: options.locks ?? true, blind: options.blindToStorage ?? false },
  )
  for (const [index, tab] of tabs.entries()) {
    // The clock stands still: only the test moves it, so no wait ends of its own accord.
    await tab.clock.install({ time: HOUSEHOLD_NOW })
    await tab.clock.pauseAt(new Date(HOUSEHOLD_NOW.getTime() + 1000))
    await mockApi(tab, [...householdRoutes(household), ...wishlistRoutes(household), meRoute(household.user), apiRoute('POST', '/auth/logout', {})])
    const sentToken = (route: Route) => route.request().headers()['authorization']?.replace('Bearer ', '')
    await tab.route(onPath('/auth/refresh'), (route) => server.refresh(index, route))
    await tab.route(onPath('/auth/login'), async (route) => {
      const token = (route.request().postData() ?? '').includes('jun@') ? JUN_TOKEN : (server.signInWith ?? AGAIN_TOKEN)
      if (!server.signInDead) server.live.add(token)
      await route.fulfill({ json: { access_token: token, token_type: 'bearer', expires_in: 900 } })
    })
    await tab.route(onPath('/auth/me'), async (route) => {
      const token = sentToken(route)
      server.seen.push({ tab: index, path: '/auth/me', token })
      if (!token || !server.live.has(token)) {
        await meet?.()
        return route.fulfill({ status: 401, json: { detail: 'Token expired' } })
      }
      return token === JUN_TOKEN ? route.fulfill({ json: jun }) : route.fallback()
    })
    for (const path of ['/dashboard/quick-balances', '/wishlist/']) {
      await tab.route(onPath(path), (route) => {
        const token = sentToken(route)
        server.seen.push({ tab: index, path, token })
        return token && server.live.has(token) ? route.fallback() : route.fulfill({ status: 401, json: { detail: 'Token expired' } })
      })
    }
    // A request that comes after the ones sent before it, whose answer says they have been seen.
    await tab.route(onPath('/e2e-fence'), (route) => route.fulfill({ json: {} }))
  }
  return tabs
}

const home = (tab: Page) => tab.getByTestId('leading-figure')
const stored = (tab: Page) =>
  tab.evaluate(() => ({ token: window.localStorage.getItem('access_token'), user: window.localStorage.getItem('user'), old: window.localStorage.getItem('refresh_token') }))
const asksForTurn = (tab: Page) =>
  tab.evaluate(async (name) => (await navigator.locks.query()).pending?.filter((p) => p.name === name).length ?? 0, LOCK)
const holders = (tab: Page) =>
  tab.evaluate(async (name) => (await navigator.locks.query()).held?.filter((p) => p.name === name).length ?? 0, LOCK)

/** Sees a tab ask for its turn, and fails when none does. */
const waitsForTurn = (tab: Page): Promise<void> => expect.poll(() => asksForTurn(tab), { timeout: READY_MS }).toBeGreaterThan(0)

/** Ten seconds on the clock of a tab that waits: at 9,999 ms it still waits for its turn, and a millisecond later it does not. */
async function tenSecondsOn(tab: Page): Promise<void> {
  await tab.clock.runFor(9_999)
  expect(await asksForTurn(tab)).toBe(1)
  await tab.clock.runFor(1)
}

/** Takes the turn in this tab, as a tab in the middle of its refresh does, until `letGo`. */
async function takeTurn(tab: Page): Promise<void> {
  await tab.evaluate(
    (name) =>
      new Promise<void>((granted) => {
        void navigator.locks.request(name, () => new Promise<void>((release) => {
          Object.assign(window, { letGo: release })
          granted()
        }))
      }),
    LOCK,
  )
}
const letGo = (tab: Page) => tab.evaluate(() => (window as unknown as { letGo: () => void }).letGo())

/** The tokens the tab's reads of the wishlist were sent with. Those were all sent before the wait: a retry would add another. */
const oldTokens = (server: Server): (string | undefined)[] => [...new Set(server.seenBy(1, '/wishlist/').map((s) => s.token))]

/** Goes to the wishlist, which only that page reads: nothing else a test does reads it. */
async function openWishlist(tab: Page, server: Server, index: number): Promise<void> {
  await tab.evaluate(() => window.history.pushState({}, '', '/allocations?tab=wishlist'))
  await expect.poll(() => server.seenBy(index, '/wishlist/').length).toBeGreaterThan(0)
}

/** Everything the tab does after the turn that was waited for is done, which is seen: a turn taken and let go after it. */
async function afterTheOldTurn(holder: Page, tab: Page): Promise<void> {
  await takeTurn(holder)
  await letGo(holder)
  await expect.poll(() => holders(holder)).toBe(0)
  for (let round = 0; round < 3; round++) {
    await tab.evaluate(
      () =>
        new Promise<void>((done) => {
          const channel = new MessageChannel()
          channel.port1.onmessage = () => done()
          channel.port2.postMessage(0)
        }),
    )
    await tab.evaluate(() => fetch('/api/v1/e2e-fence').then(() => undefined))
  }
}

/** A focus makes Home read its balances again, which a tab with an expired token answers with a 401. */
async function readAgain(tab: Page): Promise<void> {
  await tab.evaluate(() => window.dispatchEvent(new Event('focus')))
}

async function signOut(tab: Page): Promise<void> {
  await avatarButton(tab).click()
  await tab.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(tab).toHaveURL(/\/login/, { timeout: READY_MS })
}

async function signIn(tab: Page, email: string): Promise<void> {
  await tab.locator('input[type="email"]').fill(email)
  await tab.locator('input[type="password"]').fill('made-up-password')
  await tab.locator('button[type="submit"]').click()
  await expect(home(tab)).toBeVisible({ timeout: READY_MS })
}

test('both tabs stay signed in', async ({ context, page }) => {
  const server = fakeServer()
  const [first, second] = await tabsOf(context, page, server, { meetAtMe: true })
  // The first refresh is held until the other tab is seen waiting for its turn.
  const letThrough = server.hold()
  await Promise.all([first.goto('/'), second.goto('/')])
  await waitsForTurn(first)
  letThrough()
  for (const tab of [first, second]) await expect(home(tab)).toBeVisible({ timeout: READY_MS })
  expect(server.refreshed).toEqual(['r0'])
  for (const tab of [first, second]) {
    await expect(tab).not.toHaveURL(/\/login/)
    expect((await stored(tab)).token).toBe('tok-1')
  }
  // The next request of each tab carries the new token.
  for (const [index, tab] of [first, second].entries()) {
    const before = server.seenBy(index, '/dashboard/quick-balances').length
    await expect.poll(async () => {
      await readAgain(tab)
      return server.seenBy(index, '/dashboard/quick-balances').length
    }).toBeGreaterThan(before)
    expect(server.seenBy(index, '/dashboard/quick-balances').at(-1)?.token).toBe('tok-1')
  }
  expect(server.refreshed).toEqual(['r0'])
})

test('a refused refresh signs both out', async ({ context, page }) => {
  const server = fakeServer()
  server.refuse = true
  const [first, second] = await tabsOf(context, page, server, { meetAtMe: true })
  const letThrough = server.hold()
  await Promise.all([first.goto('/'), second.goto('/')])
  await waitsForTurn(first)
  letThrough()
  for (const tab of [first, second]) {
    await expect(tab).toHaveURL(/\/login/, { timeout: READY_MS })
    expect(await stored(tab)).toEqual({ token: null, user: null, old: null })
  }
  expect(server.refreshed).toEqual(['r0'])
})

/** Both tabs on Home with a live token; the first holds the turn; the second asks for a new token from the wishlist and waits. */
async function secondWaits(context: BrowserContext, page: Page, server: Server, options: { blindToStorage?: boolean; locks?: boolean | 'rejects' } = {}) {
  server.live.add(LIVE_TOKEN)
  const [first, second] = await tabsOf(context, page, server, { seedToken: LIVE_TOKEN, ...options })
  for (const tab of [first, second]) {
    await tab.goto('/')
    await expect(home(tab)).toBeVisible({ timeout: READY_MS })
  }
  await takeTurn(first)
  server.expireAll()
  await openWishlist(second, server, 1)
  await expect.poll(() => asksForTurn(second)).toBe(1)
  return [first, second] as [Page, Page]
}

/** The turn is let go, and everything the waiting tab would do after it has been done. */
async function endOfWait(first: Page, second: Page): Promise<void> {
  await letGo(first)
  await afterTheOldTurn(first, second)
}

test('someone else signs in meanwhile', async ({ context, page }) => {
  const server = fakeServer()
  const [first, second] = await secondWaits(context, page, server)
  // Another person signs in in the first tab. The clock stands still, and the turn is still held.
  await signOut(first)
  await signIn(first, jun.email)
  await expect.poll(() => asksForTurn(second)).toBe(0)
  expect(await holders(first)).toBe(1)
  await endOfWait(first, second)
  expect(server.refreshed).toEqual([])
  expect(server.seen.filter((s) => s.tab === 1 && s.token === JUN_TOKEN)).toEqual([])
  expect(oldTokens(server)).toEqual([LIVE_TOKEN])
  const session = await stored(first)
  expect(session.token).toBe(JUN_TOKEN)
  expect(JSON.parse(session.user ?? 'null')?.email).toBe(jun.email)
})

test('signing out ends the wait', async ({ context, page }) => {
  const server = fakeServer()
  const [first, second] = await secondWaits(context, page, server)
  await signOut(second)
  // The wait is seen to end while the turn is still held, with the clock where it was.
  await expect.poll(() => asksForTurn(second)).toBe(0)
  expect(await holders(first)).toBe(1)
  await endOfWait(first, second)
  expect(server.refreshed).toEqual([])
  expect(oldTokens(server)).toEqual([LIVE_TOKEN])
  await expect(second).toHaveURL(/\/login/)
  expect(await stored(second)).toEqual({ token: null, user: null, old: null })
})

test('a stuck tab holds up nobody', async ({ context, page }) => {
  const server = fakeServer()
  server.neverAnswerFirst = true
  const [first, second] = await tabsOf(context, page, server, { meetAtMe: true })
  await Promise.all([first.goto('/'), second.goto('/')])
  // One tab has the turn and its refresh never answers; the other waits. Ten seconds pass on the clock, not in the test.
  // The turn is asked of the whole browser, so one tab can count for both.
  await expect.poll(async () => (await asksForTurn(first)) + server.refreshed.length * 10, { timeout: READY_MS }).toBe(11)
  expect(server.refreshed).toEqual(['r0'])
  const waiting = server.stuck?.tab === 0 ? second : first
  await tenSecondsOn(waiting)
  await expect(home(waiting)).toBeVisible({ timeout: READY_MS })
  expect(server.refreshed).toEqual(['r0', 'r0'])
  expect((await stored(waiting)).token).toBe('tok-1')
  await expect(waiting).not.toHaveURL(/\/login/)
})

test('a browser without locks', async ({ context, page }) => {
  const server = fakeServer()
  const tabs = await tabsOf(context, page, server, { locks: false })
  await tabs[0].goto('/')
  await expect(home(tabs[0])).toBeVisible({ timeout: READY_MS })
  expect(await tabs[0].evaluate(() => 'locks' in navigator)).toBe(false)
  expect(server.refreshed).toEqual(['r0'])
  expect((await stored(tabs[0])).token).toBe('tok-1')
})

test('signing in again as the same person ends the old wait', async ({ context, page }) => {
  const server = fakeServer()
  const [first, second] = await secondWaits(context, page, server)
  await signOut(second)
  await signIn(second, household.user.email)
  // The old wait ended while the turn was still held.
  await expect.poll(() => asksForTurn(second)).toBe(0)
  expect(await holders(first)).toBe(1)
  await endOfWait(first, second)
  expect(server.refreshed).toEqual([])
  // The old request, the only one for the wishlist, was sent once and not tried again with the new token.
  expect(oldTokens(server)).toEqual([LIVE_TOKEN])
  const session = await stored(second)
  expect(session.token).toBe(AGAIN_TOKEN)
  expect(JSON.parse(session.user ?? 'null')?.email).toBe(household.user.email)
  await expect(home(second)).toBeVisible()
})

test('a request that waited for another one of its tab keeps its own session', async ({ context, page }) => {
  const server = fakeServer()
  server.live.add(LIVE_TOKEN)
  const [first, second] = await tabsOf(context, page, server, { seedToken: LIVE_TOKEN })
  for (const tab of [first, second]) {
    await tab.goto('/')
    await expect(home(tab)).toBeVisible({ timeout: READY_MS })
  }
  await takeTurn(first)
  server.expireAll()
  // The new session happens to hold the token the second request was sent with, so a refresh for it would show.
  server.signInWith = 'tok-other'
  // Home's balances are sent with one token and wait for their turn; the wishlist is sent with another.
  await readAgain(second)
  await expect.poll(() => asksForTurn(second)).toBe(1)
  await second.evaluate(() => window.localStorage.setItem('access_token', 'tok-other'))
  await openWishlist(second, server, 1)
  // The first request is told late that it has lost its turn, after the sign-in, which is when the second goes on.
  await second.evaluate(() => Object.assign(window, { lateEnd: new Promise<void>((open) => Object.assign(window, { endNow: open })) }))
  await signOut(second)
  await signIn(second, household.user.email)
  await second.evaluate(() => (window as unknown as { endNow: () => void }).endNow())
  await endOfWait(first, second)
  expect(server.refreshed).toEqual([])
  expect(oldTokens(server)).toEqual(['tok-other'])
  const session = await stored(second)
  expect(session.token).toBe('tok-other')
  expect(JSON.parse(session.user ?? 'null')?.email).toBe(household.user.email)
})

/** Another person's session is in storage, and this tab was never told. */
async function otherPersonStored(first: Page): Promise<void> {
  await first.evaluate(
    ({ token, saved }: { token: string; saved: string }) => {
      window.localStorage.setItem('access_token', token)
      window.localStorage.setItem('user', saved)
    },
    { token: JUN_TOKEN, saved: JSON.stringify(jun) },
  )
}

async function expectJunLeftWhole(server: Server, first: Page, second: Page): Promise<void> {
  expect(server.refreshed).toEqual([])
  expect(server.seen.filter((s) => s.tab === 1 && s.token === JUN_TOKEN)).toEqual([])
  expect(oldTokens(server)).toEqual([LIVE_TOKEN])
  for (const tab of [first, second]) {
    const session = await stored(tab)
    expect(session.token).toBe(JUN_TOKEN)
    expect(JSON.parse(session.user ?? 'null')?.email).toBe(jun.email)
  }
}

test('a turn that finds someone else stored does nothing', async ({ context, page }) => {
  const server = fakeServer()
  const [first, second] = await secondWaits(context, page, server, { blindToStorage: true })
  server.live.add(JUN_TOKEN)
  await otherPersonStored(first)
  await endOfWait(first, second)
  await expectJunLeftWhole(server, first, second)
})

test('ten seconds on when someone else is stored does nothing', async ({ context, page }) => {
  const server = fakeServer()
  const [first, second] = await secondWaits(context, page, server, { blindToStorage: true })
  server.live.add(JUN_TOKEN)
  await otherPersonStored(first)
  await tenSecondsOn(second)
  await expect.poll(() => asksForTurn(second)).toBe(0)
  expect(await holders(first)).toBe(1)
  await endOfWait(first, second)
  await expectJunLeftWhole(server, first, second)
})

test('a tab that starts up finds someone else stored and leaves them alone', async ({ context, page }) => {
  const server = fakeServer()
  const [first, second] = await tabsOf(context, page, server, { blindToStorage: true })
  server.live.add(JUN_TOKEN)
  await first.goto('/api/v1/e2e-fence')
  await takeTurn(first)
  await second.goto('/')
  await waitsForTurn(second)
  await otherPersonStored(first)
  await endOfWait(first, second)
  expect(server.refreshed).toEqual([])
  const session = await stored(second)
  expect(session.token).toBe(JUN_TOKEN)
  expect(JSON.parse(session.user ?? 'null')?.email).toBe(jun.email)
})

test('a sign-in that does not know its person yet does not go on with another token', async ({ context, page }) => {
  const server = fakeServer()
  server.signInDead = true
  const [first, second] = await tabsOf(context, page, server, { signedOut: true, blindToStorage: true })
  server.live.add(JUN_TOKEN)
  await first.goto('/api/v1/e2e-fence')
  await takeTurn(first)
  // Signing in stores the token first, and the person after the first read of them, which is refused and waits for its turn.
  await second.goto('/login')
  await second.locator('input[type="email"]').fill(household.user.email)
  await second.locator('input[type="password"]').fill('made-up-password')
  await second.locator('button[type="submit"]').click()
  await waitsForTurn(second)
  expect((await stored(second)).user).toBeNull()
  await otherPersonStored(first)
  await endOfWait(first, second)
  expect(server.refreshed).toEqual([])
  expect(server.seen.filter((s) => s.tab === 1 && s.token === JUN_TOKEN)).toEqual([])
  const session = await stored(second)
  expect(session.token).toBe(JUN_TOKEN)
  expect(JSON.parse(session.user ?? 'null')?.email).toBe(jun.email)
})

test('a token with nobody stored is someone signing in', async ({ context, page }) => {
  const server = fakeServer()
  const [first, second] = await secondWaits(context, page, server, { blindToStorage: true })
  server.live.add(JUN_TOKEN)
  await first.evaluate((token) => {
    window.localStorage.setItem('access_token', token)
    window.localStorage.removeItem('user')
  }, JUN_TOKEN)
  await endOfWait(first, second)
  expect(server.refreshed).toEqual([])
  expect(server.seen.filter((s) => s.tab === 1 && s.token === JUN_TOKEN)).toEqual([])
  expect(await stored(second)).toEqual({ token: JUN_TOKEN, user: null, old: null })
})

test('ten seconds on when the token was already renewed sends nothing', async ({ context, page }) => {
  const server = fakeServer()
  const [first, second] = await secondWaits(context, page, server, { blindToStorage: true })
  server.live.add('tok-new')
  await first.evaluate((token) => window.localStorage.setItem('access_token', token), 'tok-new')
  await tenSecondsOn(second)
  await expect.poll(() => asksForTurn(second)).toBe(0)
  expect(await holders(first)).toBe(1)
  await endOfWait(first, second)
  expect(server.refreshed).toEqual([])
  // The old request is tried again with what the other tab stored.
  expect(oldTokens(server)).toEqual([LIVE_TOKEN, 'tok-new'])
  await expect(second).not.toHaveURL(/\/login/)
})

test('ten seconds on when the token is gone sends nothing', async ({ context, page }) => {
  const server = fakeServer()
  const [first, second] = await secondWaits(context, page, server, { blindToStorage: true })
  await first.evaluate(() => ['access_token', 'user'].forEach((key) => window.localStorage.removeItem(key)))
  await tenSecondsOn(second)
  await expect(second).toHaveURL(/\/login/, { timeout: READY_MS })
  await endOfWait(first, second)
  expect(server.refreshed).toEqual([])
  expect(await stored(second)).toEqual({ token: null, user: null, old: null })
})

for (const [how, answer] of [
  ['a refusal', (route: Route) => route.fulfill({ status: 401, json: { detail: 'Refresh refused' } })],
  ['a lost connection', (route: Route) => route.abort('connectionreset')],
] as const) {
  test(`a late ${how} leaves the token another tab renewed`, async ({ context, page }) => {
    const server = fakeServer()
    server.neverAnswerFirst = true
    const [first, second] = await tabsOf(context, page, server, { meetAtMe: true })
    await Promise.all([first.goto('/'), second.goto('/')])
    await expect.poll(async () => (await asksForTurn(first)) + server.refreshed.length * 10, { timeout: READY_MS }).toBe(11)
    const stuck = server.stuck
    if (!stuck) throw new Error('no refresh is stuck')
    const waiting = stuck.tab === 0 ? second : first
    const stuckTab = stuck.tab === 0 ? first : second
    await tenSecondsOn(waiting)
    await expect(home(waiting)).toBeVisible({ timeout: READY_MS })
    expect((await stored(waiting)).token).toBe('tok-1')
    await answer(stuck.route)
    // The tab that hung tries again with the renewed token, and both stay signed in.
    await expect(home(stuckTab)).toBeVisible({ timeout: READY_MS })
    for (const tab of [first, second]) {
      await expect(tab).not.toHaveURL(/\/login/)
      expect((await stored(tab)).token).toBe('tok-1')
    }
    expect(server.refreshed).toEqual(['r0', 'r0'])
  })
}

test('a lock that cannot be asked for still renews the sign-in once', async ({ context, page }) => {
  const server = fakeServer()
  const [first] = await tabsOf(context, page, server, { locks: 'rejects' })
  await first.goto('/')
  await expect(home(first)).toBeVisible({ timeout: READY_MS })
  expect(server.refreshed).toEqual(['r0'])
  expect((await stored(first)).token).toBe('tok-1')
  await expect(first).not.toHaveURL(/\/login/)
})
