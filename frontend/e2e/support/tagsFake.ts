// A stateful stand-in for the tags endpoints (STU-903), for the specs that archive tags in the browser. The routes run
// in the test process, so the fake works out `archived` and `archived_on` from `now`, a test-owned instant, never the
// host clock: the day changes only when a test moves `now`. It follows the server's rules (a kept tag, a hand archive,
// the day after `ends_on`) so the UI is only ever shown what the real API would send.
import type { Page, Route } from '@playwright/test'
import type { Tag, TagCreate, TagUpdate } from '@tally-trace/shared'
import { LONG_LIVED_TAG_FIELDS } from './fixtures/household'

export interface TagFailure {
  status: number
  detail: string
}

export interface TagsFake {
  tags: Tag[]
  /** The test-owned instant the fake reads as now. Move it to change the Manila day. */
  now: Date
  /** Every request the fake answered, as `METHOD /tags/...`. */
  requests: string[]
  /** Fails the next calls of that action with this reply until cleared. */
  fail: { archive?: TagFailure; unarchive?: TagFailure }
  /** While set, `GET /tags/` answers with the list as it is when asked, but only once this settles. */
  hold?: Promise<void>
  /** The tag as the API would send it right now. */
  view: (tag: Tag) => Tag
  /** Replaces a tag, in the list order. */
  set: (id: number, over: Partial<Tag>) => void
}

const json = (body: unknown, status = 200): { status: number; contentType: string; body: string } => ({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
})

/** `YYYY-MM-DD` of an instant in Manila (UTC+8, no daylight saving). */
export const manilaDay = (at: Date): string => new Date(at.getTime() + 8 * 3_600_000).toISOString().slice(0, 10)
const dayAfter = (day: string): string => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)

/** A temporary tag with no dates and no archive state. */
export function temporaryTag(id: number, name: string, over: Partial<Tag> = {}): Tag {
  return { id, name, color: '#a35f2a', is_system: false, ...LONG_LIVED_TAG_FIELDS, created_at: '2026-01-01T00:00:00', kind: 'temporary', ...over }
}

/** The tag as the server shows it: `archived` and `archived_on` follow `archive_state`, `ends_on` and the Manila day. */
function shown(tag: Tag, handArchivedAt: string | undefined, now: Date): Tag {
  const today = manilaDay(now)
  const auto = tag.archive_state === null && tag.ends_on !== null && today > tag.ends_on
  const archived = tag.archive_state === 'archived' || auto
  const archivedOn = !archived ? null : auto ? dayAfter(tag.ends_on ?? today) : manilaDay(new Date(handArchivedAt ?? now.toISOString()))
  return { ...tag, archived, archived_on: archivedOn }
}

/** Installs the tags routes on a page. Call after `mockHousehold`, so these answer before its catch-all. */
/** `archivedAt` gives the instant a hand-archived tag in the seed was archived, by tag id. */
export async function fakeTags(page: Page, tags: Tag[], now: Date, archivedAt: Record<number, string> = {}): Promise<TagsFake> {
  const stored = new Map<number, string>(Object.entries(archivedAt).map(([id, at]) => [Number(id), at]))
  const fake: TagsFake = {
    tags: [...tags],
    now,
    requests: [],
    fail: {},
    view: (tag) => shown(tag, stored.get(tag.id), fake.now),
    set: (id, over) => {
      fake.tags = fake.tags.map((t) => (t.id === id ? { ...t, ...over } : t))
    },
  }
  let nextId = 700
  const read = (tag: Tag): Tag => shown(tag, stored.get(tag.id), fake.now)

  const handle = async (route: Route): Promise<void> => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace('/api/v1', '')
    const method = request.method()
    const match = /^\/tags\/(\d+)\/?(archive|unarchive)?$/.exec(path)
    if (path !== '/tags/' && !match) return route.fallback()
    fake.requests.push(`${method} ${path}`)
    if (path === '/tags/' && method === 'GET') {
      const body = fake.tags.map(read)
      if (fake.hold) await fake.hold
      return route.fulfill(json(body))
    }
    if (path === '/tags/' && method === 'POST') {
      const body = request.postDataJSON() as TagCreate
      const tag: Tag = {
        id: nextId++,
        name: body.name,
        color: body.color ?? null,
        is_system: false,
        created_at: fake.now.toISOString(),
        kind: body.kind ?? 'long_lived',
        starts_on: body.starts_on ?? null,
        ends_on: body.ends_on ?? null,
        archive_state: null,
        archived: false,
        archived_on: null,
      }
      fake.tags = [...fake.tags, tag]
      return route.fulfill(json(read(tag), 201))
    }
    if (!match) return route.fulfill(json({ detail: 'Not found' }, 404))
    const id = Number(match[1])
    const found = fake.tags.find((t) => t.id === id)
    if (!found) return route.fulfill(json({ detail: 'Tag not found' }, 404))
    const action = match[2]
    if (action) {
      const failure = fake.fail[action as 'archive' | 'unarchive']
      if (failure) return route.fulfill(json({ detail: failure.detail }, failure.status))
      const now = read(found)
      if (action === 'archive') {
        if (found.kind !== 'temporary') return route.fulfill(json({ detail: 'Only a temporary tag can be archived' }, 409))
        if (now.archived) return route.fulfill(json({ detail: 'Tag is already archived' }, 409))
        stored.set(id, fake.now.toISOString())
        fake.set(id, { archive_state: 'archived' })
      } else {
        if (!now.archived) return route.fulfill(json({ detail: 'Tag is not archived' }, 409))
        stored.delete(id)
        fake.set(id, { archive_state: 'kept' })
      }
      const after = fake.tags.find((t) => t.id === id)
      return route.fulfill(json(after ? read(after) : null))
    }
    if (method === 'PUT') {
      const body = request.postDataJSON() as TagUpdate
      const kind = body.kind ?? found.kind
      const next: Tag = { ...found, name: body.name ?? found.name, color: body.color ?? found.color, kind }
      if (kind === 'long_lived') {
        Object.assign(next, { starts_on: null, ends_on: null, archive_state: null })
        stored.delete(id)
      } else {
        next.starts_on = 'starts_on' in body ? (body.starts_on ?? null) : found.starts_on
        next.ends_on = 'ends_on' in body ? (body.ends_on ?? null) : found.ends_on
        if (next.ends_on !== found.ends_on && found.archive_state === 'kept') next.archive_state = null
      }
      fake.tags = fake.tags.map((t) => (t.id === id ? next : t))
      return route.fulfill(json(read(next)))
    }
    return route.fulfill(json({ detail: 'Method not allowed' }, 405))
  }
  await page.route((url) => url.pathname.startsWith('/api/v1/tags/') || url.pathname === '/api/v1/tags', handle)
  return fake
}
