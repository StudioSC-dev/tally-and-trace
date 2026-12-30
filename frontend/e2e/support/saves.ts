// A save from the press to the reply (STU-1004): a stopped clock, a server whose reply the test gives, and a list of
// what the buttons and the toasts said meanwhile, so that no test passes or fails by how fast the machine is.
import { expect } from '@playwright/test'
import type { Locator, Page, Route } from '@playwright/test'

/** The Add or Edit form, whoever opened it. */
export const entryForm = (page: Page): Locator => page.locator('.entry-overlay')
export const saveToast = (page: Page): Locator => page.getByTestId('save-toast')

/** Stops the page's clock, which `page.clock.runFor` then moves. The page goes on by itself but for its timers. */
export async function stopClock(page: Page): Promise<void> {
  // Ahead of the page by more than this takes to arrive.
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 30_000)
}

// ─── The server ─────────────────────────────────────────────────────────────────────────────────

/** One try that reached the server. */
export interface Try {
  method: string
  path: string
  key: string | undefined
  body: unknown
}

/**
 * How a try ends. `lost`: it was saved and the reply was dropped. `dropped`: it never arrived. `offline`: the browser
 * could not send it. `error`: a 500. `changed`: someone else changed the row. `signed out`: the session is over.
 */
export type Reply = 'saved' | 'refused' | 'lost' | 'dropped' | 'offline' | 'error' | 'changed' | 'signed out'

export const REFUSED = 'Made-up refusal'

export interface SaveServer {
  /** How the tries from now on end. */
  reply: Reply
  tries: Try[]
  /** What was made or changed: a key counts once, however often it came. */
  made: Try[]
  /** Holds the replies to the tries from now on. What it returns lets those go, and notes `reply` among the words. */
  hold: () => () => Promise<void>
}

/** What the server answers. A status of 400 or more is its own refusal: nothing is made and the key is given back. */
export interface Answer {
  status: number
  json: unknown
  headers?: Record<string, string>
}

const STALE = { code: 'stale_copy', message: 'This entry was changed since you opened it.' }

/**
 * Answers the writes of a transaction, a recurring entry or a card payment. Keys are kept as `backend/app/core/idempotency.py` does: a key it has answered gets
 * that answer again and makes nothing, with another body it is refused, and a try that failed gives its key back.
 */
export async function saveServer(page: Page, saved: (sent: Try) => Answer, refusal: unknown = REFUSED): Promise<SaveServer> {
  const answers = new Map<string, { body: string; reply: Answer }>()
  let gate: Promise<void> | null = null
  const server: SaveServer = {
    reply: 'saved',
    tries: [],
    made: [],
    hold: () => {
      let open: () => void = () => undefined
      const own = new Promise<void>((resolve) => (open = resolve))
      gate = own
      return async () => {
        if (gate === own) gate = null
        await page.evaluate(() => (window as unknown as { __said?: string[] }).__said?.push('reply'))
        open()
      }
    },
  }
  await page.route(
    (url) => /^\/api\/v1\/(transactions|budget-entries|cards)\//.test(url.pathname),
    async (route) => {
      const request = route.request()
      if (!['POST', 'PUT', 'DELETE'].includes(request.method())) return route.fallback()
      const sent: Try = { method: request.method(), path: new URL(request.url()).pathname.replace('/api/v1', ''), key: request.headers()['idempotency-key'], body: request.postDataJSON() as unknown }
      server.tries.push(sent)
      const reply = server.reply
      if (gate !== null) await gate
      if (reply === 'offline') return route.abort('internetdisconnected')
      if (reply === 'dropped') return route.abort('connectionreset')
      if (reply === 'error') return route.fulfill({ status: 500, json: { detail: 'Internal Server Error' } })
      if (reply === 'signed out') return route.fulfill({ status: 401, json: { detail: 'Could not validate credentials' } })
      const body = JSON.stringify(sent.body)
      const known = sent.key === undefined ? undefined : answers.get(sent.key)
      if (known !== undefined && known.body !== body) return route.fulfill({ status: 422, json: { detail: 'Key used for another request' } })
      if (known !== undefined) return route.fulfill(known.reply)
      if (reply === 'refused') return route.fulfill({ status: 422, json: { detail: refusal } })
      if (reply === 'changed') return route.fulfill({ status: 409, json: { detail: STALE } })
      const answer = saved(sent)
      if (answer.status >= 400) return route.fulfill(answer).catch(() => undefined)
      server.made.push(sent)
      // A repeated change is told only that it was made. A delete's version is the one it was sent with.
      const deleted = sent.method === 'DELETE'
      const version = deleted ? new URL(request.url()).searchParams.get('expected_updated_at') : null
      const again: Answer = sent.method === 'POST' ? answer : { status: 200, json: { outcome: deleted ? 'deleted' : 'saved', id: Number(sent.path.split('/').at(-1)), updated_at: version } }
      if (sent.key !== undefined) answers.set(sent.key, { body, reply: again })
      // The page may have gone meanwhile.
      return reply === 'lost' ? route.abort('connectionreset') : route.fulfill(answer).catch(() => undefined)
    },
  )
  return server
}

// ─── What was said ──────────────────────────────────────────────────────────────────────────────

/** Notes every word the two save buttons and the toasts show, as they change. Before the page loads. */
export async function recordWords(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const said: string[] = []
    ;(window as unknown as { __said: string[] }).__said = said
    const last = new WeakMap<Element, string>()
    const note = (who: string, element: HTMLElement): void => {
      const words = element.innerText.trim()
      const before = last.get(element)
      last.set(element, words)
      // A button's own words count once it goes back to them.
      if (words !== before && (who === 'toast' || before !== undefined)) said.push(`${who}: ${words}`)
    }
    new MutationObserver(() => {
      for (const button of document.querySelectorAll<HTMLElement>('.entry-overlay [data-entry-buttons] button')) note(button.dataset.testid === 'save-and-add-another' ? 'another' : 'save', button)
      for (const toast of document.querySelectorAll<HTMLElement>('[data-testid="save-toast-state"]')) note('toast', toast)
    }).observe(document, { childList: true, subtree: true, characterData: true, attributes: true })
  })
}

/** What was said since the last call, in order, with `reply` where the test let one go. */
export const words = (page: Page): Promise<string[]> => page.evaluate(() => (window as unknown as { __said: string[] }).__said.splice(0))

/** The unsent entries this device keeps, for the reader signed in as user 1. */
export const stored = (page: Page): Promise<number> =>
  page.evaluate(() => (JSON.parse(window.localStorage.getItem('tt.outbox.v1.1') ?? '{"entries":[]}') as { entries: unknown[] }).entries.length)

// ─── For tests that are about the toast ─────────────────────────────────────────────────────────

/**
 * Keeps every reply to a write until the entry form has closed, so a refusal is the toast's to tell. After the routes.
 * What it returns stops that, for a test that then leaves a form open.
 */
export async function slowReplies(page: Page): Promise<() => Promise<void>> {
  const wait = async (route: Route): Promise<void> => {
    if (route.request().method() !== 'GET') await expect(entryForm(page)).toHaveCount(0)
    return route.fallback()
  }
  await page.route('**/api/v1/**', wait)
  return () => page.unroute('**/api/v1/**', wait)
}
