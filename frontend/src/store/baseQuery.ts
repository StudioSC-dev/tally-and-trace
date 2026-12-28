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
let refreshing: { promise: Promise<boolean>; token: string | null } | null = null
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
  forgetStoredSession()
}

/** The name every tab of the site takes its turn by (STU-1037). */
const REFRESH_LOCK = 'tally-trace-refresh'
/** How long a tab waits for its turn before it goes on without it. */
const TURN_WAIT_MS = 10_000

/** What a request was sent with: the access token, and who was stored as signed in. */
interface Sent {
  token: string | null
  userId: number | undefined
}

function storedUserId(): number | undefined {
  try {
    return (JSON.parse(localStorage.getItem('user') ?? 'null') as { id?: number } | null)?.id
  } catch {
    return undefined
  }
}

/** Asks the server for a new access token; the refresh token rides in the httpOnly cookie. */
async function sendRefresh(controller: AbortController, generation: number): Promise<boolean> {
  // No body: the server rotates the cookie and sets a fresh one.
  const res = await fetch(`${API_BASE}/auth/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: '{}',
    signal: controller.signal,
  })
  if (!res.ok) return false
  const data = await res.json()
  if (generation !== sessionGeneration) return false
  localStorage.setItem('access_token', data.access_token)
  return true
}

/**
 * Runs `refresh` when it is this tab's turn among the tabs of the browser. A tab that waits 10 seconds goes on without
 * the turn. A session change ends the wait with nothing done, and so does a turn that comes late.
 */
async function inTurn(controller: AbortController, sent: Sent, refresh: () => Promise<boolean>): Promise<boolean> {
  const locks = (navigator as { locks?: LockManager }).locks
  if (!locks) return refresh()
  const wait = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    wait.abort()
  }, TURN_WAIT_MS)
  const endWait = () => wait.abort()
  controller.signal.addEventListener('abort', endWait, { once: true })
  try {
    return await locks.request(REFRESH_LOCK, { signal: wait.signal }, async () => {
      clearTimeout(timer)
      if (controller.signal.aborted) return false
      const token = localStorage.getItem('access_token')
      if (token === null) return false
      // Another tab has renewed it for the same person: use that.
      if (token !== sent.token && sent.userId !== undefined && storedUserId() === sent.userId) return true
      const refreshed = await refresh().catch(() => false)
      // A refused refresh ends the session before the turn goes on, so the next tab finds it gone.
      if (!refreshed && !controller.signal.aborted) forgetStoredSession()
      return refreshed
    })
  } catch {
    // Not granted: the session changed (nothing to do), or ten seconds passed (refresh as without turns).
    return timedOut ? refresh() : false
  } finally {
    clearTimeout(timer)
  }
}

async function refreshAccessToken(sent: Sent): Promise<boolean> {
  // Requests of this tab may have been sent with different tokens: one that was sent with another waits for the
  // refresh in flight, then judges for itself.
  while (refreshing && refreshing.token !== sent.token && (navigator as { locks?: LockManager }).locks) await refreshing.promise
  if (!refreshing) {
    const generation = sessionGeneration
    const controller = new AbortController()
    refreshController = controller
    const promise = (async () => {
      try {
        return await inTurn(controller, sent, () => sendRefresh(controller, generation))
      } catch {
        return false
      } finally {
        if (refreshController === controller) {
          refreshing = null
          refreshController = null
        }
      }
    })()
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
  const sent: Sent = { token: localStorage.getItem('access_token'), userId: storedUserId() }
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
    const refreshed = step === 'refresh' ? await refreshAccessToken(sent) : false
    if (generation !== sessionGeneration) return result
    if (refreshed) {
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
