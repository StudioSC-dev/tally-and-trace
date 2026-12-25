// What each page last showed, kept in memory for the current signed-in visit (STU-970). RTK Query drops an entry a
// minute after its page closes, and at once when a save invalidates it, so a return reads from here while the request
// for fresh figures is out. Nothing is stored in the browser: a reload starts empty.
import { isAction } from '@reduxjs/toolkit'
import type { Middleware } from '@reduxjs/toolkit'
import { currentSessionGeneration } from './baseQuery'

const shown = new Map<string, unknown>()
/** Views the server refused (missing, or no access): nothing shows for them until a read succeeds again. */
const refused = new Set<string>()
// Requests and refusals are put in order by one count, not by the clock: two can share a millisecond.
let order = 0
const sentAt = new Map<string, number>()
/** When each resource (one view, or every view of one item) was last refused, in that order. */
const blocked = new Map<string, number>()
/** The refusal each view has read past, with a request sent after it. */
const cleared = new Map<string, number>()
/** Errors already counted: a failed read keeps its error object across renders and returns. */
let counted = new WeakSet<object>()
let visit = currentSessionGeneration()

function clear() {
  shown.clear()
  refused.clear()
  sentAt.clear()
  blocked.clear()
  cleared.clear()
  counted = new WeakSet()
}

/** Every read and write goes through here, so a login, logout or ended session starts the next visit empty. */
function startVisitIfChanged() {
  const current = currentSessionGeneration()
  if (current !== visit) {
    visit = current
    clear()
  }
}

/** Which request each answer came with. Kept by the answer itself, which a page may still show long after. */
const answeredBy = new WeakMap<object, number>()

type QueryAction = { type: string; meta: { requestId: string; arg: { queryCacheKey: string } } }
type QueryStates = Record<string, { queries?: Record<string, { data?: unknown } | undefined> } | undefined>

/** Notes the order each query request is sent in, and which of them each answer in the store came with. */
export const noteRequestOrder: Middleware = (store) => (next) => (action) => {
  if (isAction(action) && action.type.endsWith('/executeQuery/pending')) {
    startVisitIfChanged()
    sentAt.set((action as unknown as QueryAction).meta.requestId, ++order)
  }
  const result = next(action)
  if (isAction(action) && action.type.endsWith('/executeQuery/fulfilled')) {
    const { type, meta } = action as unknown as QueryAction
    // Read back from the store: an answer equal to the one before it keeps that one's object.
    const data = (store.getState() as QueryStates)[type.split('/')[0]]?.queries?.[meta.arg.queryCacheKey]?.data
    if (typeof data === 'object' && data !== null) answeredBy.set(data, sentOrder(meta.requestId))
  }
  return result
}

/** Where the request that brought `answer` stands among all those sent this visit; 0 for one that isn't known. */
export const answerOrder = (answer: object): number => answeredBy.get(answer) ?? 0

/** Now, in the same order: after every request sent so far, and before the next. */
export const orderNow = (): number => ++order

/** One view's key: the request and every argument that selects what it shows. */
export const viewKey = (name: string, args?: unknown): string => `${name}:${JSON.stringify(args ?? null)}`

/** Where a query request stands among all those sent this visit; 0 for one that isn't known. */
export function sentOrder(requestId: string | undefined): number {
  startVisitIfChanged()
  return sentAt.get(requestId ?? '') ?? 0
}

/** Every view of one account starts with this. */
export const accountViews = (id: number | null): string => `account:${id}:`
/** The account itself, as its page keeps it. */
export const accountRecord = (id: number | null): string => `${accountViews(id)}record`

export function recall<T>(key: string): T | undefined {
  startVisitIfChanged()
  return shown.get(key) as T | undefined
}

/** Keeps a view's figures. `startedIn` is the session the figures were asked for in: a late reply is dropped. */
export function remember<T>(key: string, value: T, startedIn: number = currentSessionGeneration()): void {
  startVisitIfChanged()
  if (startedIn !== visit) return
  shown.set(key, value)
}

interface Refusal {
  /** Every view of the same item starts with this: the refusal covers them all. */
  prefix?: string
  /** The failed read's error, so that one failure counts once. */
  error?: unknown
  /** `false`: this view being refused again, with no success in between, does not block the item's other views anew. */
  repeats?: boolean
}

/** Drops for good the refused view `key` and every view under `prefix`, and blocks what was read for them until now. */
export function refuse(key: string, { prefix, error, repeats = true }: Refusal = {}): void {
  startVisitIfChanged()
  const again = refused.has(key)
  refused.add(key)
  if (typeof error === 'object' && error !== null) {
    if (counted.has(error)) return
    counted.add(error)
  }
  shown.delete(key)
  if (prefix !== undefined) for (const other of [...shown.keys()]) if (other.startsWith(prefix)) shown.delete(other)
  if (repeats || !again) blocked.set(prefix ?? key, ++order)
}

export function isRefused(key: string): boolean {
  startVisitIfChanged()
  return refused.has(key)
}

/**
 * Whether what is cached for view `key` may still be from before its resource was refused. It stays so until a request
 * sent after the refusal succeeds: `freshFrom` is the successful request on screen.
 */
export function isBlocked(key: string, resource: string, freshFrom: string | undefined): boolean {
  startVisitIfChanged()
  const since = blocked.get(resource)
  if (since === undefined || cleared.get(key) === since) return false
  if (freshFrom === undefined || (sentAt.get(freshFrom) ?? 0) < since) return true
  cleared.set(key, since)
  return false
}

export function allow(key: string): void {
  refused.delete(key)
}
