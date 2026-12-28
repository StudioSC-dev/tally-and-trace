import { fetchBaseQuery } from '@reduxjs/toolkit/query/react'
import type { BaseQueryFn, FetchArgs, FetchBaseQueryError } from '@reduxjs/toolkit/query/react'
import { stepAfter401 } from '@tally-trace/shared'

/** Pages a signed-out visitor is meant to be on: a 401 there is not an expired session. */
const PUBLIC_AUTH_PATHS = ['/login', '/register', '/verify-email', '/forgot-password', '/reset-password']

export const API_BASE = `${import.meta.env.VITE_API_URL || ''}/api/v1`

const rawBaseQuery = fetchBaseQuery({
  baseUrl: API_BASE,
  // Send the httpOnly refresh cookie on cross-origin (web -> api subdomain) requests.
  credentials: 'include',
  prepareHeaders: (headers) => {
    const token = localStorage.getItem('access_token')
    if (token) headers.set('authorization', `Bearer ${token}`)
    return headers
  },
})

// A single in-flight refresh shared by all callers, so a burst of 401s triggers
// exactly one /auth/refresh (and reuses the rotated token).
let refreshing: { promise: Promise<Outcome>; token: string | null } | null = null
let refreshController: AbortController | null = null

// Advances on every login / logout / session clear. A refresh or retry that
// started under an older generation belongs to the previous user and must not
// touch the current session.
let sessionGeneration = 0

/**
 * Start a new auth session: abort any in-flight refresh and detach it, so its
 * late result can neither store a token nor clear the session, and no new
 * request can join it.
 */
export function beginNewSession(): void {
  sessionGeneration++
  refreshController?.abort()
  refreshController = null
  refreshing = null
}

/** The current session generation, for callers that must ignore stale results. */
export function currentSessionGeneration(): number {
  return sessionGeneration
}

function forgetStoredSession() {
  localStorage.removeItem('access_token')
  // 'refresh_token' is a leftover key from the pre-cookie flow; remove it so no
  // stale token lingers in storage after upgrade. The live token is an httpOnly
  // cookie the server clears on logout / failed refresh.
  localStorage.removeItem('refresh_token')
  localStorage.removeItem('user')
}

function clearSession() {
  // A cleared session is a new (empty) one: late 401s from the old one must not
  // start another refresh and restore a token.
  beginNewSession()
  // A session another tab stored meanwhile is not this one to remove.
  if (!localStorage.getItem('access_token')) forgetStoredSession()
}

/** The name every tab of the site takes its turn by (STU-1037). */
const REFRESH_LOCK = 'tally-trace-refresh'
/** How long a tab waits for its turn before it goes on without it. */
const TURN_WAIT_MS = 10_000

/** The access token and the person stored as signed in, as a request was sent or a refresh started. */
interface Sent {
  token: string | null
  userId: number | undefined
}

/** How a refresh ended: use the stored token, sign out, or leave everything and return the 401 as it is. */
type Outcome = 'renewed' | 'refused' | 'changed'

function storedUserId(): number | undefined {
  try {
    return (JSON.parse(localStorage.getItem('user') ?? 'null') as { id?: number } | null)?.id
  } catch {
    return undefined
  }
}

const storedNow = (): Sent => ({ token: localStorage.getItem('access_token'), userId: storedUserId() })
/** Another session than `was`: for a known person only that person stored is the same one, and a sign-in that does not know its person yet is the same one only while its token is stored. */
const notTheSession = (was: Sent, now: Sent) => (was.userId === undefined ? now.token !== was.token : now.userId !== was.userId)

/** Asks the server for a new access token; the refresh token rides in the httpOnly cookie. Null when it gets none. */
async function requestToken(controller: AbortController): Promise<string | null> {
  try {
    // No body: the server rotates the cookie and sets a fresh one.
    const res = await fetch(`${API_BASE}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: '{}',
      signal: controller.signal,
    })
    return res.ok ? ((await res.json()).access_token as string) : null
  } catch {
    return null
  }
}

/** The answer comes: it stores or clears only what is still the session the refresh started with. */
function settle(started: Sent, fresh: string | null): Outcome {
  const now = storedNow()
  if (now.token === null) return 'refused'
  if (notTheSession(started, now)) return 'changed'
  // Another tab renewed it meanwhile: that one stands, whatever this answer is.
  if (now.token !== started.token) return 'renewed'
  if (fresh === null) {
    forgetStoredSession()
    return 'refused'
  }
  localStorage.setItem('access_token', fresh)
  return 'renewed'
}

/** Renews the access token. `judge` is for a tab that has its turn: it first looks at what other tabs left. */
async function renew(sent: Sent, controller: AbortController, judge: boolean): Promise<Outcome> {
  const started = storedNow()
  if (controller.signal.aborted) return 'changed'
  // Without turns (no locks in the browser) a gone token goes on to the refresh, as before.
  if (started.token === null) {
    if (judge) return 'refused'
  } else if (notTheSession(sent, started)) return 'changed'
  // Another tab has renewed it for the same person: use that.
  if (judge && started.token !== sent.token) return 'renewed'
  const fresh = await requestToken(controller)
  return controller.signal.aborted ? 'changed' : settle(started, fresh)
}

/**
 * Runs the renewal when it is this tab's turn among the tabs of the browser. A tab that waits 10 seconds goes on
 * without the turn. A session change ends the wait with nothing done, and so does a turn that comes late.
 */
async function inTurn(controller: AbortController, run: (judge: boolean) => Promise<Outcome>): Promise<Outcome> {
  const locks = (navigator as { locks?: LockManager }).locks
  if (!locks) return run(false)
  const wait = new AbortController()
  let granted = false
  const timer = setTimeout(() => wait.abort(), TURN_WAIT_MS)
  controller.signal.addEventListener('abort', () => wait.abort(), { once: true })
  try {
    return await locks.request(REFRESH_LOCK, { signal: wait.signal }, () => {
      clearTimeout(timer)
      granted = true
      return run(true)
    })
  } catch {
    if (controller.signal.aborted) return 'changed'
    // An error in a turn that was had must not lead to a second refresh.
    if (granted) return 'refused'
    // Not granted, and not for a session change: after ten seconds, or a lock that cannot be asked for.
    return run(true)
  } finally {
    clearTimeout(timer)
  }
}

async function refreshAccessToken(sent: Sent, generation: number): Promise<Outcome> {
  // Requests of this tab may have been sent with different tokens: one that was sent with another waits for the
  // refresh in flight, then judges for itself, if the session is still the one it was sent in.
  while (refreshing && refreshing.token !== sent.token && (navigator as { locks?: LockManager }).locks) {
    await refreshing.promise
    if (generation !== sessionGeneration) return 'changed'
  }
  if (generation !== sessionGeneration) return 'changed'
  if (!refreshing) {
    const controller = new AbortController()
    refreshController = controller
    const promise = inTurn(controller, (judge) => renew(sent, controller, judge))
      .catch((): Outcome => 'refused')
      .finally(() => {
        if (refreshController === controller) {
          refreshing = null
          refreshController = null
        }
      })
    refreshing = { promise, token: sent.token }
  }
  return refreshing.promise
}

/**
 * Base query with silent refresh: on a 401 it tries to rotate the refresh token
 * once and retries the original request; if that fails, it clears the session
 * and redirects to /login. If the session changes (logout / login) meanwhile,
 * the original 401 is returned untouched. A request sent with no access token
 * never starts a refresh: its 401 clears the session and redirects directly.
 */
export const baseQueryWithReauth: BaseQueryFn<
  string | FetchArgs,
  unknown,
  FetchBaseQueryError
> = async (args, api, extraOptions) => {
  const generation = sessionGeneration
  const sent = storedNow()
  const sentToken = Boolean(sent.token)
  let result = await rawBaseQuery(args, api, extraOptions)

  if (result.error && result.error.status === 401) {
    // The session changed while this request was in flight: its 401 belongs to
    // the previous user, so return it without refreshing, retrying or clearing.
    const step = stepAfter401({
      sentToken,
      startedGeneration: generation,
      currentGeneration: sessionGeneration,
    })
    if (step === 'ignore') return result
    const outcome: Outcome = step === 'refresh' ? await refreshAccessToken(sent, generation) : 'refused'
    if (generation !== sessionGeneration) return result
    if (outcome === 'changed') {
      // Somebody else is stored: this visit is over, as after a storage event, and its late answers are ignored.
      beginNewSession()
      return result
    }
    if (outcome === 'renewed') {
      result = await rawBaseQuery(args, api, extraOptions)
    } else {
      clearSession()
      // The public auth pages show their own 401 (a refused sign-up or verification link).
      if (!PUBLIC_AUTH_PATHS.includes(window.location.pathname)) {
        window.location.href = '/login'
      }
    }
  }

  return result
}
