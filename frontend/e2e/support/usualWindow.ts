// The "Usual spending" window (STU-992): made-up figures for it, and a server that keeps the choices made in it. The
// shapes are those of backend/app/schemas/forecast.py and estimate_settings.py.
import type { Locator, Page, Route } from '@playwright/test'
import type { CurrencyEstimateFigures, EstimateChoice, EstimateSettings } from '@tally-trace/shared'
import { spends } from './forecast'
import { labelOf } from './switch'

export const SETTINGS = '/forecast/estimate-settings'

type Category = CurrencyEstimateFigures['categories'][number]
const own = (category_id: number, name: string, everyday: number, one_offs = 0): Category => ({ kind: 'category', category_id, name, everyday, one_offs })
const other = (kind: Category['kind'], name: string, everyday: number, one_offs = 0): Category => ({ kind, category_id: null, name, everyday, one_offs })
/** The largest first. They add up to ₱11,200 every day and ₱900 of one-offs. */
export const CATEGORIES: Category[] = [
  own(101, 'Groceries', 4_200.4),
  own(102, 'Transportation', 2_100.2, 300),
  own(103, 'Dining out', 1_900.3),
  // A category somebody shared: it isn't the person's own, so it has no id.
  other('category', 'Household supplies', 800.1, 200),
  other('other_shared', 'Other shared spending', 1_000),
  own(104, 'Travel', 200, 400),
  other('no_category', 'No category', 500),
  other('wallets', 'Money to wallets', 450),
  other('fees', 'Transfer fees', 49),
]

type Past = CurrencyEstimateFigures['one_offs'][number]
const past = (transaction_id: number, date: string, amount: number, category: string, account_id: number | null = 11): Past => ({ transaction_id, date, amount, account_id, category_id: null, category })
/** Oldest first, as the server sends them. */
export const ONE_OFFS: Past[] = [
  past(501, '2025-07-02', 2_450, 'Travel'),
  past(502, '2025-09-14', 3_899.5, 'Household supplies', 15),
  // An account the person isn't shown, and one that isn't among the active ones.
  past(503, '2025-10-03', 1_750, 'Transportation', null),
  past(504, '2025-11-21', 5_200, 'Dining out', 999),
  past(505, '2025-12-19', 4_100, 'Travel', 15),
  past(506, '2026-01-08', 6_300, 'Transportation'),
  past(507, '2026-02-16', 2_999, 'Household supplies'),
]
export const REPEATS: Past[] = ['2025-09-05', '2025-10-05', '2025-11-05', '2025-12-05', '2026-01-05', '2026-02-05'].map((date, i) => past(601 + i, date, 549, 'Streaming', 15))

type Entry = EstimateSettings['entries'][number]
const chosen = (transaction_id: number, choice: EstimateChoice, date: string, more: Partial<Entry> = {}): Entry => ({ transaction_id, choice, date, amount: 8_500, currency: 'PHP', description: 'New phone', account_id: 11, account_name: 'BPI Payroll', category_id: null, category: 'Shopping', ...more })
export const CHOSEN: Entry[] = [
  chosen(701, 'leave_out', '2025-08-30'),
  // Neither a name nor an account that is known.
  chosen(702, 'keep', '2025-11-11', { amount: 320.25, description: null, account_id: null, account_name: null, category: 'Gym' }),
]

export const settingsWith = (more: Partial<EstimateSettings> = {}): EstimateSettings => ({ mode: 'default', adjust: 0, categories_left_out: [], entries: [], ...more })
/** What is usually spent, with a line of every kind. */
export const FULL = (more: Partial<CurrencyEstimateFigures> = {}): CurrencyEstimateFigures =>
  spends('PHP', {
    categories: CATEGORIES,
    one_offs: ONE_OFFS,
    monthly_repeats: REPEATS,
    left_out: [
      { reason: 'not_spending', entries: 42, amount: 310_000 },
      { reason: 'linked', entries: 18, amount: 92_000 },
      { reason: 'scheduled', entries: 7, amount: 21_000 },
      { reason: 'repeated', entries: 6, amount: 3_294 },
      { reason: 'own_move', entries: 11, amount: 40_500 },
      { reason: 'left_out', entries: 1, amount: 8_500 },
    ],
    ...more,
  })

const ACCOUNTS: Partial<Record<number, string>> = { 11: 'BPI Payroll', 15: 'HSBC Red Mastercard' }

type Answer = number | null | 'lost'

export interface UsualServer {
  /** What was asked of it, as `PUT entries/501 {"choice":"leave_out"}`. */
  sent: () => string[]
  settings: () => EstimateSettings
  /** The next changes are answered so, in order: a status, null for a proper answer, or `lost` for one that is saved with its answer lost. */
  answerWith: (...answers: Answer[]) => void
  /** Holds each answer to a change by itself. What it returns lets the first one held go. */
  hold: () => () => void
}

/** Keeps the choices sent to it, and answers with all of them, as the server does. */
export async function usualServer(page: Page, start: EstimateSettings = settingsWith()): Promise<UsualServer> {
  let kept = structuredClone(start)
  let next: Answer[] = []
  let held: (() => void)[] | null = null
  const sent: string[] = []
  await page.route((url) => url.pathname.startsWith(`/api/v1${SETTINGS}`), async (route: Route) => {
    const request = route.request()
    const method = request.method()
    const path = new URL(request.url()).pathname.replace(`/api/v1${SETTINGS}`, '').slice(1)
    const body = request.postDataJSON() as Partial<EstimateSettings> & { choice?: EstimateChoice } | null
    sent.push([method, path, body && JSON.stringify(body)].filter(Boolean).join(' '))
    const status = method === 'GET' ? null : next.shift() ?? null
    if (method !== 'GET' && held) await new Promise<void>((release) => held!.push(release))
    if (typeof status === 'number') return route.fulfill({ status, json: { detail: 'made up' } })
    const [what, text] = path.split('/')
    const id = Number(text)
    if (what === 'categories') kept = { ...kept, categories_left_out: [...kept.categories_left_out.filter((c) => c.category_id !== id), ...(method === 'PUT' ? [{ category_id: id, name: CATEGORIES.find((c) => c.category_id === id)?.name ?? `Category ${id}` }] : [])] }
    else if (what === 'entries') {
      const found = [...ONE_OFFS, ...REPEATS].find((e) => e.transaction_id === id)
      const entry = kept.entries.find((e) => e.transaction_id === id) ?? chosen(id, 'keep', found?.date ?? '2026-01-01', { ...(found && { amount: found.amount, category: found.category, account_id: found.account_id, account_name: ACCOUNTS[found.account_id ?? 0] ?? null }), description: null })
      kept = { ...kept, entries: [...kept.entries.filter((e) => e.transaction_id !== id), ...(method === 'PUT' ? [{ ...entry, choice: body!.choice! }] : [])] }
    } else if (method === 'PATCH') kept = { ...kept, ...body }
    return status === 'lost' ? route.abort('connectionreset') : route.fulfill({ json: kept })
  })
  return {
    sent: () => sent,
    settings: () => kept,
    answerWith: (...answers) => {
      next = answers
    },
    hold: () => {
      const waiting: (() => void)[] = (held = [])
      return () => {
        const first = waiting.shift()
        if (!first) throw new Error('no answer is held')
        first()
      }
    },
  }
}

export const adjustButton = (page: Page): Locator => page.getByRole('button', { name: 'Adjust', exact: true })
export const usualWindow = (page: Page): Locator => page.getByRole('dialog', { name: 'Usual spending' })
export const saveButton = (page: Page): Locator => page.getByTestId('usual-window-foot').locator('[data-variant="primary"]')
export const slider = (page: Page): Locator => page.getByRole('slider', { name: 'Compared with usual' })
export const total = (page: Page): Locator => page.getByTestId('usual-total')
/** The switch of a category, and what is pressed of it. */
export const categorySwitch = (page: Page, name: string): Locator => page.getByRole('switch', { name: `Count ${name}`, exact: true })
export const pressCategory = (page: Page, name: string): Promise<void> => labelOf(categorySwitch(page, name)).click()

/** Opens it and waits for its choices. */
export async function openUsualWindow(page: Page): Promise<void> {
  await adjustButton(page).click()
  await total(page).waitFor()
}
