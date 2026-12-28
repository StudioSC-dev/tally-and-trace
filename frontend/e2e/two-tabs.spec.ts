// STU-1037: two tabs of one browser that need a new access token at the same moment take turns, so both stay signed in.
// One fake server answers both tabs, as the real one does: a refresh token works once, a refusal answers 401 and clears
// the cookie, a success sets a new one. A tab that holds the turn is a held reply, or a lock the test takes itself.
import { expect, test } from '@playwright/test'
import type { Page, Route } from '@playwright/test'
import type { User } from '@tally-trace/shared'
import { avatarButton } from './support/avatarMenu'
import { HOUSEHOLD_NOW, household, householdRoutes } from './support/fixtures/household'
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
    /** Holds the next refresh, once the other tab is waiting for its turn, or for ever. */
    holdUntil: undefined as undefined | ((tab: number) => Promise<void>),
    /** The first refresh never gets an answer. */
    neverAnswerFirst: false,
    /** The tab whose refresh never answered. */
    stuck: undefined as number | undefined,
    expireAll: () => live.clear(),
    seenBy: (tab: number, path: string) => state.seen.filter((s) => s.tab === tab && s.path === path),
  }
  const refresh = async (tab: number, route: Route): Promise<void> => {
    const sent = jar
    state.refreshed.push(sent)
    if (state.neverAnswerFirst && state.refreshed.length === 1) {
      state.stuck = tab
      return new Promise<void>(() => undefined)
    }
    const ok = !state.refuse && sent !== null && sent === valid
    let token = ''
    if (ok) {
      rotated += 1
      valid = `r${rotated}`
      token = `tok-${rotated}`
      live.add(token)
    }
    await state.holdUntil?.(tab)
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

async function tabsOf(context: import('@playwright/test').BrowserContext, page: Page, server: Server, options: { locks?: boolean; seedToken?: string; meetAtMe?: boolean } = {}) {
  const other = await context.newPage()
  const tabs = [page, other]
  const meet = options.meetAtMe ? together(2) : undefined
  await context.addInitScript(
    ({ token, saved, locks }: { token: string; saved: string; locks: boolean }) => {
      if (!locks) delete (Navigator.prototype as { locks?: unknown }).locks
      if (window.localStorage.getItem('seeded')) return
      window.localStorage.setItem('seeded', '1')
      window.localStorage.setItem('access_token', token)
      window.localStorage.setItem('user', saved)
    },
    { token: options.seedToken ?? OLD_TOKEN, saved: JSON.stringify(household.user), locks: options.locks !== false },
  )
  for (const [index, tab] of tabs.entries()) {
    // The clock stands still: only the test moves it, so no wait ends of its own accord.
    await tab.clock.install({ time: HOUSEHOLD_NOW })
    await tab.clock.pauseAt(new Date(HOUSEHOLD_NOW.getTime() + 1000))
    await mockApi(tab, [...householdRoutes(household), meRoute(household.user), apiRoute('POST', '/auth/logout', {})])
    const sentToken = (route: Route) => route.request().headers()['authorization']?.replace('Bearer ', '')
    await tab.route(onPath('/auth/refresh'), (route) => server.refresh(index, route))
    await tab.route(onPath('/auth/login'), async (route) => {
      const token = (route.request().postData() ?? '').includes('jun@') ? JUN_TOKEN : AGAIN_TOKEN
      server.live.add(token)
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
    await tab.route(onPath('/dashboard/quick-balances'), (route) => {
      const token = sentToken(route)
      server.seen.push({ tab: index, path: '/dashboard/quick-balances', token })
      return token && server.live.has(token) ? route.fallback() : route.fulfill({ status: 401, json: { detail: 'Token expired' } })
    })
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

/** Waits for a tab to ask for its turn. Where no tab does, it gives up after a while, so the count of refreshes tells. */
const waitsForTurn = (tab: Page): Promise<void> =>
  expect.poll(() => asksForTurn(tab), { timeout: 3_000 }).toBeGreaterThan(0).catch(() => undefined)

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

/** Both tabs signed in with a live token, on Home. */
async function bothSignedIn(context: import('@playwright/test').BrowserContext, page: Page, server: Server) {
  server.live.add(LIVE_TOKEN)
  const tabs = await tabsOf(context, page, server, { seedToken: LIVE_TOKEN })
  for (const tab of tabs) {
    await tab.goto('/')
    await expect(home(tab)).toBeVisible({ timeout: READY_MS })
  }
  return tabs as [Page, Page]
}

test('both tabs stay signed in', async ({ context, page }) => {
  const server = fakeServer()
  const [first, second] = await tabsOf(context, page, server, { meetAtMe: true })
  // The first refresh is held until the other tab is waiting for its turn.
  server.holdUntil = async () => {
    await waitsForTurn(first)
  }
  await Promise.all([first.goto('/'), second.goto('/')])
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
  server.holdUntil = async () => {
    await waitsForTurn(first)
  }
  await Promise.all([first.goto('/'), second.goto('/')])
  for (const tab of [first, second]) {
    await expect(tab).toHaveURL(/\/login/, { timeout: READY_MS })
    expect(await stored(tab)).toEqual({ token: null, user: null, old: null })
  }
  expect(server.refreshed).toEqual(['r0'])
})

test('someone else signs in meanwhile', async ({ context, page }) => {
  const server = fakeServer()
  const [first, second] = await bothSignedIn(context, page, server)
  await takeTurn(first)
  server.expireAll()
  await readAgain(second)
  await expect.poll(() => asksForTurn(second)).toBe(1)
  // Another person signs in in the first tab. The clock stands still, and the turn is still held.
  await signOut(first)
  await signIn(first, jun.email)
  await expect.poll(() => asksForTurn(second)).toBe(0)
  expect(await holders(first)).toBe(1)
  await letGo(first)
  await expect.poll(() => holders(first)).toBe(0)
  await second.waitForTimeout(300)
  expect(server.refreshed).toEqual([])
  expect(server.seenBy(1, '/dashboard/quick-balances').filter((s) => s.token === JUN_TOKEN)).toEqual([])
  expect(server.seenBy(1, '/auth/me').filter((s) => s.token === JUN_TOKEN)).toEqual([])
  const session = await stored(first)
  expect(session.token).toBe(JUN_TOKEN)
  expect(JSON.parse(session.user ?? 'null')?.email).toBe(jun.email)
})

test('signing out ends the wait', async ({ context, page }) => {
  const server = fakeServer()
  const [first, second] = await bothSignedIn(context, page, server)
  await takeTurn(first)
  server.expireAll()
  await readAgain(second)
  await expect.poll(() => asksForTurn(second)).toBe(1)
  await signOut(second)
  // The wait is seen to end while the turn is still held, with the clock where it was.
  await expect.poll(() => asksForTurn(second)).toBe(0)
  expect(await holders(first)).toBe(1)
  await letGo(first)
  await expect.poll(() => holders(first)).toBe(0)
  await second.waitForTimeout(300)
  expect(server.refreshed).toEqual([])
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
  const waiting = server.stuck === 0 ? second : first
  await waiting.clock.runFor(9_999)
  expect(server.refreshed).toHaveLength(1)
  await waiting.clock.runFor(1)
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
  const [first, second] = await bothSignedIn(context, page, server)
  await takeTurn(first)
  server.expireAll()
  await readAgain(second)
  await expect.poll(() => asksForTurn(second)).toBe(1)
  await signOut(second)
  await signIn(second, household.user.email)
  // The old wait ended while the turn was still held.
  await expect.poll(() => asksForTurn(second)).toBe(0)
  expect(await holders(first)).toBe(1)
  await second.waitForLoadState('networkidle')
  const sentBefore = server.seen.filter((s) => s.tab === 1).length
  await letGo(first)
  await expect.poll(() => holders(first)).toBe(0)
  await second.waitForTimeout(300)
  expect(server.refreshed).toEqual([])
  // The old request is not tried again with the new token, and the new session is whole.
  expect(server.seen.filter((s) => s.tab === 1)).toHaveLength(sentBefore)
  const session = await stored(second)
  expect(session.token).toBe(AGAIN_TOKEN)
  expect(JSON.parse(session.user ?? 'null')?.email).toBe(household.user.email)
  await expect(home(second)).toBeVisible()
})
