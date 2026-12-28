// A reply that comes while a form is open and a key was just pressed in it (STU-1028): the forms that show something
// else then, with the reply held until a test lets it go, and the page's frames, which can be held too.
import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Account, User } from '@tally-trace/shared'
import { accountTrigger } from './accountSelect'
import { mockEveryPage } from './everyPage'
import { household } from './fixtures/household'
import { entryOf, payServer } from './payments'
import type { PayServer } from './payments'
import { valueOf } from './select'
import { chooseFromRow, DUE_URL, entryRow, expandDue, filterDue, pressRowAction } from './transactions'

/** Holds the answers to the reads that `matches` names. */
interface Gate {
  /** Holds them from now on. What it returns lets them go, with `body` in place of what they said. */
  hold: () => (body?: unknown) => void
  /** Waits until one is held. */
  asked: () => Promise<void>
}
async function gate(page: Page, matches: RegExp): Promise<Gate> {
  let held: Promise<unknown> | null = null
  let count = 0
  await page.route(matches, async (route) => {
    if (held === null || route.request().method() !== 'GET') return route.fallback()
    count += 1
    const json = await held
    return json === undefined ? route.fallback() : route.fulfill({ json })
  })
  return {
    hold: () => {
      let open: (body: unknown) => void = () => undefined
      held = new Promise((resolve) => (open = resolve))
      count = 0
      return (body) => open(body)
    },
    asked: () => expect.poll(() => count, 'the reply is held').toBeGreaterThan(0),
  }
}

/** A form that is open, and the reply that changes what it holds. */
export interface Late {
  panel: Locator
  /** Lets the reply go. */
  letGo: () => void
  /** What it answers. */
  reply: RegExp
  /** What the reply changes in what the form holds, and it is there. */
  shows: () => Promise<void>
  /** The same where the person has changed that very value, if it shows elsewhere. */
  showsBeside?: () => Promise<void>
}
export interface LateCase {
  name: string
  open: (page: Page) => Promise<Late>
  /** Presses a key that changes something else in it, holds it down, and sees that drawn. */
  change: (page: Page, panel: Locator) => Promise<void>
  /** Sees that it is still there. */
  changed: (panel: Locator) => Promise<void>
}

/** A field that a key is typed in, over what it has. */
const types = (field: (panel: Locator) => Locator, key: string): Pick<LateCase, 'change' | 'changed'> => ({
  change: async (page, panel) => {
    await field(panel).focus()
    await field(panel).evaluate((el: HTMLInputElement) => el.select())
    await page.keyboard.down(key)
    await expect(field(panel)).toHaveValue(key)
  },
  changed: (panel) => expect(field(panel)).toHaveValue(key),
})

const ACCOUNTS = /\/api\/v1\/accounts\/\?.*is_active=true.*limit=1000/
const OCCURRENCES = /\/api\/v1\/budget-entries\/\d+\/occurrences/
const ME = /\/api\/v1\/auth\/me$/

const CARD = household.accounts.find((a) => a.name === 'HSBC Red Mastercard')!
const [PAYROLL, GCASH] = ['BPI Payroll', 'GCash'].map((name) => household.accounts.find((a) => a.name === name)!)
const INTERNET = 'Fibre internet'
const GYM = 'Gym'

/** Plans, with a card and a bill to pay, and another bill whose payment is under way: once that is saved, all is read again. */
async function duringSave(page: Page): Promise<{ server: PayServer; saved: () => Promise<void> }> {
  const server = await payServer(page, {
    held: [],
    debts: [{ accountId: CARD.id, name: CARD.name, source: 'statement', marker: 'one', items: [{ due_date: '2026-03-13', amount: 8500 }] }],
    entries: [
      { entry: entryOf(INTERNET, 1899, '2026-03-10'), days: [{ day: '2026-03-10' }] },
      { entry: entryOf(GYM, 780, '2026-03-11', { billing_kind: 'bill' }), days: [{ day: '2026-03-11' }] },
    ],
  })
  await page.goto(DUE_URL)
  await expandDue(page)
  await filterDue(page, 'due')
  await page.waitForLoadState('networkidle')
  const saved = server.hold()
  await pressRowAction(dueRow(page, INTERNET), 'due-mark-paid')
  await expect.poll(() => server.tries.length).toBe(1)
  return { server, saved }
}
const dueRow = (page: Page, name: string): Locator => page.getByTestId('due-panel-due').getByTestId('due-row').filter({ hasText: name })

/** The forms whose held values a reply can change. */
export const LATE: readonly LateCase[] = [
  {
    name: 'card payment',
    open: async (page) => {
      const { saved } = await duringSave(page)
      const accounts = await gate(page, ACCOUNTS)
      const pays = (id: number): { items: Account[]; total: number } => ({ items: household.accounts.map((a) => (a.id === CARD.id ? { ...a, payment_account_id: id } : a)), total: household.accounts.length })
      accounts.hold()(pays(PAYROLL.id))
      await dueRow(page, CARD.name).getByTestId('due-pay').click()
      const panel = page.getByTestId('card-pay-dialog')
      const payer = accountTrigger(panel, 'card-pay-from')
      await expect(payer).toContainText(PAYROLL.name)
      const letGo = accounts.hold()
      await saved()
      await accounts.asked()
      return { panel, letGo: () => letGo(pays(GCASH.id)), reply: ACCOUNTS, shows: () => expect(payer).toContainText(GCASH.name) }
    },
    ...types((panel) => panel.getByTestId('card-pay-amount'), '5'),
  },
  {
    name: 'mark paid',
    open: async (page) => {
      const { server, saved } = await duringSave(page)
      const days = await gate(page, OCCURRENCES)
      await pressRowAction(dueRow(page, GYM), 'due-mark-paid')
      const panel = page.getByTestId('mark-paid-dialog')
      const day = panel.getByTestId('mark-paid-date')
      await expect(day).toHaveValue('2026-03-11')
      const letGo = days.hold()
      server.books.entries.find((e) => e.entry.name === GYM)!.days[0].due = '2026-03-09'
      await saved()
      await days.asked()
      return { panel, letGo: () => letGo(), reply: OCCURRENCES, shows: () => expect(day).toHaveValue('2026-03-09') }
    },
    ...types((panel) => panel.getByTestId('mark-paid-amount'), '5'),
  },
  {
    // Plans' own list doesn't say to which day a date was moved, so the form reads it.
    name: 'change date',
    open: async (page) => {
      await payServer(page, { held: [], debts: [], entries: [{ entry: entryOf(GYM, 780, '2026-03-15'), days: [{ day: '2026-03-15', due: '2026-03-18' }] }] })
      const days = await gate(page, OCCURRENCES)
      const letGo = days.hold()
      await page.goto(DUE_URL)
      await chooseFromRow(entryRow(page, GYM), 'Change date')
      const panel = page.getByTestId('force-date-dialog')
      await expect(panel.getByTestId('force-date-input')).toHaveValue('2026-03-15')
      await days.asked()
      return {
        panel,
        letGo: () => letGo(),
        reply: OCCURRENCES,
        shows: () => expect(panel.getByTestId('force-date-input')).toHaveValue('2026-03-18'),
        showsBeside: () => expect(panel.getByTestId('force-date-scheduled')).toContainText('now Mar 18th, 2026'),
      }
    },
    // It holds the one value, so what is changed is that. The reply then shows in the line above it.
    change: async (page, panel) => {
      await panel.getByTestId('force-date-input').focus()
      await page.keyboard.down('ArrowUp')
      await expect(panel.getByTestId('force-date-input')).toHaveValue(/^2026-04-/)
    },
    changed: (panel) => expect(panel.getByTestId('force-date-input')).toHaveValue(/^2026-04-/),
  },
  {
    // The main currency, read again after Forecast was refused the main account. The form can be opened before it comes.
    name: 'account form',
    open: async (page) => {
      const user: User = { ...household.user, main_account_id: 9999 }
      await mockEveryPage(page, { ...household, user })
      await page.route(/\/api\/v1\/forecast\/timeline\?.*account_id=9999/, (route) => route.fulfill({ status: 404, json: { detail: 'Account not found' } }))
      const me = await gate(page, ME)
      await page.goto('/accounts')
      await expect(page.locator('h1').filter({ visible: true })).toHaveText('Accounts')
      await page.waitForLoadState('networkidle')
      const letGo = me.hold()
      await page.locator('nav').getByRole('link', { name: 'Forecast', exact: true }).filter({ visible: true }).first().click()
      await me.asked()
      await page.locator('nav').getByRole('link', { name: 'Accounts', exact: true }).filter({ visible: true }).first().click()
      await page.getByRole('button', { name: 'Add account', exact: true }).click()
      const panel = page.getByRole('dialog', { name: 'Create account' })
      const currency = panel.locator('#account-form-currency')
      await expect.poll(() => valueOf(currency)).toBe('PHP')
      return { panel, letGo: () => letGo({ ...user, main_account_id: null, default_currency: 'USD' }), reply: ME, shows: () => expect(currency).toHaveAttribute('data-value', 'USD') }
    },
    ...types((panel) => panel.getByPlaceholder('Enter account name'), 'P'),
  },
]

interface OwnFrames {
  held: boolean
  waiting: FrameRequestCallback[]
  next: (one: FrameRequestCallback) => number
  /** The replies that the page is reading, and those it has taken in since the frames are held. */
  reading: string[]
  taken: string[]
}
type Framed = Window & { __frames: OwnFrames }

/**
 * Lets the page's frames come though its clock is stopped, unless they are held. Before the page loads and before its
 * clock is set, which would have them wait for it.
 */
export async function ownFrames(page: Page): Promise<{ hold: () => Promise<void>; go: () => Promise<void>; takenIn: (reply: RegExp) => Promise<void> }> {
  await page.addInitScript(() => {
    const frames: OwnFrames = { held: false, waiting: [], next: window.requestAnimationFrame.bind(window), reading: [], taken: [] }
    ;(window as unknown as Framed).__frames = frames
    // One asked for before they are held is held too, if it hasn't come yet.
    const ask = (one: FrameRequestCallback): number => frames.next((time) => (frames.held ? frames.waiting.push(one) : one(time)))
    Object.defineProperty(window, 'requestAnimationFrame', { get: () => ask, set: () => undefined })
    const read = Response.prototype.text
    Response.prototype.text = async function (this: Response) {
      frames.reading.push(this.url)
      const text = await read.call(this)
      // A task later, when the store has it. The page reads a reply and a copy of it, so the last one counts.
      const { port1, port2 } = new MessageChannel()
      port1.onmessage = () => {
        frames.reading.splice(frames.reading.indexOf(this.url), 1)
        if (!frames.reading.includes(this.url)) frames.taken.push(this.url)
      }
      port2.postMessage(null)
      return text
    }
  })
  return {
    hold: () =>
      page.evaluate(() => {
        const { __frames: frames } = window as unknown as Framed
        frames.held = true
        frames.taken = []
      }),
    go: () =>
      page.evaluate(() => {
        const { __frames: frames } = window as unknown as Framed
        frames.held = false
        frames.waiting.splice(0).forEach((one) => frames.next(one))
      }),
    takenIn: (reply) => expect.poll(async () => (await page.evaluate(() => (window as unknown as Framed).__frames.taken)).some((url) => reply.test(url)), 'the page has the reply').toBe(true),
  }
}
