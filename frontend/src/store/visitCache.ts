// What each page last showed, kept in memory for the current signed-in visit (STU-970). RTK Query drops an entry a
// minute after its page closes, and at once when a save invalidates it, so a return reads from here while the request
// for fresh figures is out. Nothing is stored in the browser: a reload starts empty.
import { currentSessionGeneration } from './baseQuery'

const shown = new Map<string, unknown>()
/** Views the server refused (missing, or no access): nothing shows for them until a read succeeds again. */
const refused = new Set<string>()
let visit = currentSessionGeneration()

function clear() {
  shown.clear()
  refused.clear()
}

/** Every read and write goes through here, so a login, logout or ended session starts the next visit empty. */
function startVisitIfChanged() {
  const current = currentSessionGeneration()
  if (current !== visit) {
    visit = current
    clear()
  }
}

// A sign-out in another tab ends this tab's visit too: the next sign-in there may be someone else's.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === null || (event.key === 'access_token' && event.newValue === null)) clear()
  })
}

/** One view's key: the request and every argument that selects what it shows. */
export const viewKey = (name: string, args?: unknown): string => `${name}:${JSON.stringify(args ?? null)}`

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

/** Drops for good the refused view `key` and every view under `prefix` (the same item's other sections). */
export function refuse(key: string, prefix?: string): void {
  startVisitIfChanged()
  refused.add(key)
  shown.delete(key)
  if (prefix === undefined) return
  for (const other of [...shown.keys()]) if (other.startsWith(prefix)) shown.delete(other)
}

export function isRefused(key: string): boolean {
  startVisitIfChanged()
  return refused.has(key)
}

export function allow(key: string): void {
  refused.delete(key)
}
