// STU-973: a change of an existing transaction names the version (`updated_at`) of the copy it was made from. When the
// row has changed since, the server writes nothing and the app warns: Load the latest, or Save mine anyway (Delete
// anyway). Mark as not posted is sent straight from its dialog, so its warning shows there. The API is faked in the
// browser with the shared household fixture plus a small server that keeps each row's version, refuses a stale one with
// the API's 409, and answers a repeated keyed change with its stored outcome; there is no backend.
import { expect, test } from '@playwright/test'
import type { Locator, Page, Route } from '@playwright/test'
import type { Account, FullTransaction, LimitedTransaction, PaginatedResponse, RecordPermissions, Transaction } from '@tally-trace/shared'
import { chooseAccount } from './support/accountSelect'
import { addButton } from './support/add'
import { HOUSEHOLD_TODAY, household, mockHousehold, transactionsFor } from './support/fixtures/household'
import { addRoutes, apiRoute, queryRoute } from './support/mockApi'
import { shot } from './support/shot'
import { detailsWindow, expandDue, filterDue, pastDouble, pressAtOnce } from './support/transactions'
import { stopMovesNow } from './support/moves'
import { slowReplies } from './support/saves'
import { descriptionBox, moreOptions, openMore } from './support/entryForm'
import { discard } from './support/unsaved'

const PAYROLL = 11
const ID = 98973
const NAME = 'Weekly groceries'
const WARNING = 'This entry changed after you opened it.'
const UNAVAILABLE = 'This entry is no longer available.'
const NO_LONGER = 'You can no longer change this entry.'
const READ_FAILED = "Couldn't load the latest version: The server is busy"
const ALREADY_LINKED = 'This transaction already belongs to a recurring entry'

const EDITABLE: RecordPermissions = { can_edit: true, can_delete: true, can_post: true, can_revert: true, can_tag: true }
/** The account owner resolving someone else's record: may post, revert or delete it, not edit it. */
const RESOLVER: RecordPermissions = { can_edit: false, can_delete: true, can_post: true, can_revert: true, can_tag: false }

/** Versions as the API writes them, with microseconds and an offset, so one that is re-read as a time would differ. */
const version = (n: number): string => `2026-03-12T09:${String(n).padStart(2, '0')}:07.120450+08:00`

const row = (extra: Partial<FullTransaction> = {}): FullTransaction => ({
  view: 'full',
  id: ID,
  account_id: PAYROLL,
  amount: 845.5,
  transfer_fee: 0,
  currency: 'PHP',
  description: NAME,
  transaction_type: 'debit',
  transaction_date: `${HOUSEHOLD_TODAY}T00:00:00`,
  posting_date: `${HOUSEHOLD_TODAY}T00:00:00`,
  is_posted: true,
  is_reconciled: false,
  is_recurring: false,
  tags: [],
  created_at: `${HOUSEHOLD_TODAY}T08:00:00`,
  updated_at: version(0),
  permissions: EDITABLE,
  created_by: 'Mara S.',
  ...extra,
})
const pending = (extra: Partial<FullTransaction> = {}): FullTransaction => row({ is_posted: false, posting_date: undefined, ...extra })

const NO_RIGHTS: RecordPermissions = { can_edit: false, can_delete: false, can_post: false, can_revert: false, can_tag: false }
/** Someone else's transfer into the caller's account, from one the caller can't view. */
const limitedRow = (extra: Partial<LimitedTransaction> = {}): LimitedTransaction => ({
  view: 'limited', id: ID + 1, permissions: NO_RIGHTS, created_by: 'Jo T.', date: `${HOUSEHOLD_TODAY}T00:00:00`, display_description: 'Shared taxi',
  amount: 210, transfer_fee: null, currency: 'PHP', transaction_type: 'transfer', is_posted: false, category_name: null,
  account: null, counterpart: { id: PAYROLL, name: 'BPI Payroll' }, tags: [], ...extra,
})

/** A change the page sent, as it was sent. */
interface Sent {
  method: string
  /** The path and query, undecoded. */
  address: string
  body: string | null
  key: string | null
  status: number
}

interface Server {
  row: (id?: number) => Transaction | undefined
  /** Every PUT, DELETE and repeat of a transaction, in order. */
  sent: Sent[]
  /** How many of them were written. */
  writes: () => number
  /** Another device saves the row. */
  changeElsewhere: (patch?: Partial<FullTransaction>, id?: number) => void
  deleteElsewhere: () => void
  /** The next change is saved, and its reply never arrives. */
  loseNextReply: () => void
  /** The next change gets this answer, and nothing is written. */
  refuseNext: (status: number, detail: string) => void
  /** The stored keys expire. */
  forgetKeys: () => void
  /** The transaction list keeps answering with the rows as they are now. */
  freezeList: () => void
  /** Reads of one row get a 500 until set back. */
  failReads: (on: boolean) => void
  /** The next read of one row takes the row as it is now, and its answer waits for `release`. */
  holdNextRead: () => void
  /** The next change reaches the server only at `release`. */
  holdNextChange: () => void
  /** The next change is written, and its reply waits for `release`. */
  holdNextReply: () => void
  /** Lets the oldest request still held go on. */
  release: () => void
  /** The caller's access drops: the row comes back limited, with no right to change it and so no version. */
  limitAccess: () => void
  /** Runs after each read of one row, before anything else reaches the server. */
  afterRead: (run: (() => void) | null) => void
  /** Links the row to a recurring entry without a new version. */
  link: () => void
}

const json = (route: Route, status: number, body: unknown): Promise<void> =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

async function startServer(page: Page, rows: Transaction[], due: Transaction[] = []): Promise<Server> {
  const data = {
    ...household,
    transactions: rows,
    due: { ...household.due, unposted: { ...household.due.unposted, items: due, total: due.length } },
  }
  await mockHousehold(page, data)
  let stored = structuredClone(rows)
  let listed: Transaction[] | null = null
  let versions = 0
  let writes = 0
  let lose = false
  let refusal: { status: number; detail: string } | null = null
  let readsFail = false
  let onRead: (() => void) | null = null
  let holdRead = false
  let holdChange = false
  let holdReply = false
  const waiting: (() => void)[] = []
  const held = (): Promise<void> =>
    new Promise((resolve) => {
      waiting.push(resolve)
    })
  const linked = new Set<number>()
  const keys = new Map<string, { request: string; status: number; reply: unknown }>()
  const sent: Sent[] = []
  const save = (id: number, patch: object): Transaction => {
    versions += 1
    writes += 1
    stored = stored.map((t) => (t.id === id ? ({ ...t, ...patch, updated_at: version(versions) } as Transaction) : t))
    return stored.find((t) => t.id === id) as Transaction
  }
  await addRoutes(page, [
    queryRoute<PaginatedResponse<Transaction>>('GET', '/transactions/', (q) => transactionsFor({ ...data, transactions: listed ?? stored }, q)),
    ...household.accounts.map((a) => apiRoute<Account>('GET', `/accounts/${a.id}`, a)),
  ])
  await page.route(/\/api\/v1\/transactions\/\d+(\/repeat|\/upload-receipt)?(\?.*)?$/, async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const [, idText, action] = /\/transactions\/(\d+)(\/[a-z-]+)?$/.exec(url.pathname) ?? []
    const id = Number(idText)
    const method = request.method()
    if (method !== 'GET' && holdChange) {
      holdChange = false
      await held()
    }
    const current = stored.find((t) => t.id === id)
    if (method === 'GET') {
      if (holdRead) {
        holdRead = false
        const taken = structuredClone(current)
        await held()
        return json(route, 200, taken)
      }
      if (readsFail) return json(route, 500, { detail: 'The server is busy' })
      await (current ? json(route, 200, current) : json(route, 404, { detail: 'Transaction not found' }))
      onRead?.()
      return
    }
    if (action === '/upload-receipt') {
      // As the API: the row gets a new version, which the reply does not name.
      save(id, { receipt_url: `/api/v1/transactions/${id}/receipt` })
      return json(route, 200, { message: 'Receipt uploaded successfully', file_url: `/api/v1/transactions/${id}/receipt` })
    }
    const key = request.headers()['idempotency-key'] ?? null
    const entry: Sent = { method, address: `${url.pathname.replace('/api/v1', '')}${url.search}`, body: request.postData(), key, status: 0 }
    sent.push(entry)
    const answer = (status: number, body: unknown): Promise<void> => {
      entry.status = status
      return json(route, status, body)
    }
    // The key first, as the API's dependency: a repeat gets its stored answer, anything else under the key is a 422.
    const asSent = `${method} ${entry.address} ${entry.body ?? ''}`
    const kept = key === null ? undefined : keys.get(key)
    if (kept) return kept.request === asSent ? answer(kept.status, kept.reply) : answer(422, { detail: 'This Idempotency-Key was already used for a different request' })
    const body = JSON.parse(entry.body ?? '{}') as Record<string, unknown>
    const edits = action === '/repeat' ? (body.transaction as Record<string, unknown>) : body
    const inAddress = url.searchParams.get('expected_updated_at')
    const expected = method === 'DELETE' ? (inAddress === 'null' ? null : inAddress ?? undefined) : (edits.expected_updated_at as string | null | undefined)
    if (key !== null && expected === undefined && action !== '/repeat') {
      return answer(422, { detail: 'An Idempotency-Key on an edit or delete needs expected_updated_at' })
    }
    if (refusal) {
      const { status, detail } = refusal
      refusal = null
      return answer(status, { detail })
    }
    if (!current || (method === 'DELETE' && !current.permissions.can_delete)) return answer(404, { detail: 'Transaction not found' })
    if (expected !== undefined && expected !== (current.updated_at ?? null)) {
      return answer(409, { detail: { code: 'stale_copy', message: 'This transaction changed since you opened it; reload it and try again' } })
    }
    if (action === '/repeat' && linked.has(id)) return answer(409, { detail: ALREADY_LINKED })
    let status = 200
    let reply: unknown
    let outcome: unknown
    if (method === 'DELETE') {
      writes += 1
      stored = stored.filter((t) => t.id !== id)
      reply = { message: 'Transaction deleted successfully' }
      outcome = { outcome: 'deleted', id, updated_at: current.updated_at ?? null }
    } else {
      const patch = { ...edits }
      delete patch.expected_updated_at
      const saved = save(id, action === '/repeat' ? { ...patch, budget_entry_id: 7001 } : patch)
      if (action === '/repeat') {
        status = 201
        reply = { transaction: saved, entry: { ...household.entries[0], id: 7001 } }
        outcome = reply
      } else {
        reply = saved
        outcome = { outcome: 'saved', id, updated_at: saved.updated_at }
      }
    }
    if (key !== null) keys.set(key, { request: asSent, status, reply: outcome })
    if (lose) {
      lose = false
      return route.abort('connectionreset')
    }
    if (holdReply) {
      holdReply = false
      await held()
    }
    return answer(status, reply)
  })
  return {
    row: (id = ID) => stored.find((t) => t.id === id),
    sent,
    writes: () => writes,
    changeElsewhere: (patch = { amount: 700 }, id = ID) => {
      save(id, patch)
      writes -= 1
    },
    deleteElsewhere: () => {
      stored = stored.filter((t) => t.id !== ID)
    },
    loseNextReply: () => {
      lose = true
    },
    refuseNext: (status, detail) => {
      refusal = { status, detail }
    },
    forgetKeys: () => keys.clear(),
    freezeList: () => {
      listed = structuredClone(stored)
    },
    failReads: (on) => {
      readsFail = on
    },
    holdNextRead: () => {
      holdRead = true
    },
    holdNextChange: () => {
      holdChange = true
    },
    holdNextReply: () => {
      holdReply = true
    },
    release: () => waiting.shift()?.(),
    limitAccess: () => {
      stored = stored.map((t) => (t.id === ID ? limitedRow({ id: ID, display_description: NAME }) : t))
    },
    afterRead: (run) => {
      onRead = run
    },
    link: () => {
      linked.add(ID)
    },
  }
}

// ─── The page ───────────────────────────────────────────────────────────────

async function openTransactions(page: Page): Promise<void> {
  await page.goto('/transactions')
  await expect(page.locator(`[data-transaction-id="${ID}"]`)).toBeVisible({ timeout: 15_000 })
}

const listRow = (page: Page): Locator => page.locator(`[data-transaction-id="${ID}"]`)
const editForm = (page: Page): Locator =>
  page.locator('.modal-backdrop').filter({ has: page.getByRole('heading', { level: 2, name: 'Edit entry' }) })
const actionModal = (page: Page): Locator => detailsWindow(page)
const toast = (page: Page): Locator => page.getByTestId('save-toast')
const failedToast = (page: Page): Locator => page.locator('[data-testid="save-toast"][data-state="failed"]')
const savedToast = (page: Page): Locator => page.locator('[data-testid="save-toast"][data-state="saved"]')
const toastButtons = (page: Page): Locator => failedToast(page).getByRole('button')
const press = (page: Page, name: string): Promise<void> => failedToast(page).getByRole('button', { name, exact: true }).click()
const amountOf = (t: Transaction | undefined): number | undefined => t?.amount

async function openActions(page: Page): Promise<void> {
  await listRow(page).getByRole('button', { name: NAME, exact: true }).click()
  await expect(actionModal(page)).toHaveCount(1)
}

async function openForm(page: Page): Promise<void> {
  await openActions(page)
  await actionModal(page).getByRole('button', { name: 'Edit transaction' }).click()
  await expect(editForm(page)).toHaveCount(1)
}

async function saveForm(page: Page): Promise<void> {
  await editForm(page).getByRole('button', { name: 'Save', exact: true }).click()
  await expect(editForm(page)).toHaveCount(0)
}

async function edit(page: Page, amount = '1000'): Promise<void> {
  await openForm(page)
  await editForm(page).locator('#transaction-amount').fill(amount)
  await saveForm(page)
}

async function post(page: Page): Promise<void> {
  await actionModal(page).getByRole('button', { name: 'Mark as posted' }).click()
  await actionModal(page).locator('input[placeholder="0.00"]').first().fill('1000')
  await actionModal(page).getByRole('button', { name: 'Save posted amount' }).click()
  await expect(actionModal(page)).toHaveCount(0)
}

async function remove(page: Page): Promise<void> {
  await openActions(page)
  await actionModal(page).getByRole('button', { name: 'Delete transaction' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete transaction' }).click()
  await expect(actionModal(page)).toHaveCount(0)
}

async function makeRepeat(page: Page): Promise<void> {
  await openForm(page)
  await editForm(page).locator('#transaction-amount').fill('1000')
  // On a phone it is where Edit was.
  await pastDouble(moreOptions(editForm(page)))
  await openMore(editForm(page))
  await editForm(page).getByTestId('repeat-toggle').check()
  await saveForm(page)
}

const revert = (page: Page): Promise<void> => pressAtOnce(actionModal(page).getByRole('button', { name: 'Mark as not posted' }))

/** The version a sent change names, from the bytes that were sent. */
function versionSent(sent: Sent): unknown {
  if (sent.method === 'DELETE') {
    const text = /\?expected_updated_at=([^&]*)$/.exec(sent.address)?.[1]
    return text === undefined ? undefined : decodeURIComponent(text)
  }
  const body = JSON.parse(sent.body ?? '{}') as { expected_updated_at?: unknown; transaction?: { expected_updated_at?: unknown } }
  return sent.address.endsWith('/repeat') ? body.transaction?.expected_updated_at : body.expected_updated_at
}

/** A sent change's body without its version: what the user asked for. */
function valuesSent(sent: Sent): unknown {
  const body = JSON.parse(sent.body ?? 'null') as Record<string, unknown> | null
  if (body === null) return null
  const strip = (value: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(Object.entries(value).filter(([field]) => field !== 'expected_updated_at'))
  return body.transaction ? { ...body, transaction: strip(body.transaction as Record<string, unknown>) } : strip(body)
}

interface Kind {
  start: () => FullTransaction
  act: (page: Page) => Promise<void>
  anyway: string
}
const KINDS: Record<'edit' | 'post' | 'delete' | 'make-repeating', Kind> = {
  edit: { start: () => row(), act: (page) => edit(page), anyway: 'Save mine anyway' },
  post: {
    start: () => pending(),
    act: async (page) => {
      await openActions(page)
      await post(page)
    },
    anyway: 'Save mine anyway',
  },
  delete: { start: () => row(), act: remove, anyway: 'Delete anyway' },
  'make-repeating': { start: () => row(), act: makeRepeat, anyway: 'Save mine anyway' },
}
type KindName = keyof typeof KINDS

/** Opens Transactions, and makes the change after another device saved the row: the warning shows. */
async function makeStale(page: Page, kind: KindName, patch: Partial<FullTransaction> = { amount: 700 }): Promise<Server> {
  const { start, act } = KINDS[kind]
  const server = await startServer(page, [start()])
  await openTransactions(page)
  server.changeElsewhere(patch)
  await act(page)
  await expect(failedToast(page)).toContainText(WARNING)
  expect(server.sent).toHaveLength(1)
  expect(versionSent(server.sent[0])).toBe(version(0))
  return server
}

// ─── AC1 ────────────────────────────────────────────────────────────────────

test('each change sends the version it opened', async ({ page }) => {
  for (const opened of [version(0), null]) {
    for (const kind of Object.keys(KINDS) as KindName[]) {
      const server = await startServer(page, [{ ...KINDS[kind].start(), updated_at: opened }])
      await openTransactions(page)
      await KINDS[kind].act(page)
      await expect(savedToast(page)).toBeVisible()
      expect(server.sent, kind).toHaveLength(1)
      expect(versionSent(server.sent[0]), kind).toBe(opened === null && kind === 'delete' ? 'null' : opened)
      expect(server.sent[0].key, kind).toMatch(/^[0-9a-f-]{36}$/)
      expect(server.writes(), kind).toBe(1)
    }
    // Mark as not posted goes straight from the dialog, with no key.
    const server = await startServer(page, [row({ updated_at: opened })])
    await openTransactions(page)
    await openActions(page)
    await revert(page)
    await expect(actionModal(page).getByRole('button', { name: 'Mark as posted' })).toBeVisible()
    expect(server.sent).toHaveLength(1)
    expect(versionSent(server.sent[0])).toBe(opened)
    expect(server.sent[0].key).toBeNull()
  }
  // The "+" of the offset is encoded: unencoded, the server would read a space.
  const server = await startServer(page, [row()])
  await openTransactions(page)
  await remove(page)
  await expect(savedToast(page)).toBeVisible()
  expect(server.sent[0].address).toBe(`/transactions/${ID}?expected_updated_at=2026-03-12T09%3A00%3A07.120450%2B08%3A00`)
})

test('a due post and a limited delete send the version they opened', async ({ page }) => {
  // Not posted, so the owner of an account it touches may delete it, and do nothing else.
  const limited = limitedRow({ permissions: { ...NO_RIGHTS, can_delete: true }, updated_at: version(0) })
  const server = await startServer(page, [pending(), limited], [pending()])
  await openTransactions(page)
  await expandDue(page)
  await filterDue(page, 'not-posted')
  await page.getByTestId('due-panel-not-posted').getByTestId('due-row').filter({ hasText: NAME }).getByTestId('due-mark-posted').click()
  await expect(actionModal(page)).toHaveCount(1)
  await actionModal(page).getByRole('button', { name: 'Save posted amount' }).click()
  await expect(savedToast(page)).toBeVisible()
  expect(versionSent(server.sent[0])).toBe(version(0))
  expect(server.sent[0].key).not.toBeNull()

  await openTransactions(page)
  await page.locator(`[data-transaction-id="${limited.id}"]`).getByRole('button', { name: 'Shared taxi', exact: true }).click()
  await actionModal(page).getByRole('button', { name: 'Delete transaction' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete transaction' }).click()
  await expect.poll(() => server.sent.length).toBe(2)
  expect(server.sent[1].method).toBe('DELETE')
  expect(server.sent[1].address.startsWith(`/transactions/${limited.id}?`)).toBe(true)
  expect(versionSent(server.sent[1])).toBe(version(0))
  expect(server.sent[1].key).toMatch(/^[0-9a-f-]{36}$/)
  await expect.poll(() => server.row(limited.id)).toBeUndefined()
})

test('retry repeats the same request', async ({ page }) => {
  for (const kind of Object.keys(KINDS) as KindName[]) {
    const server = await startServer(page, [KINDS[kind].start()])
    await slowReplies(page)
    await openTransactions(page)
    server.refuseNext(503, 'The server is busy')
    await KINDS[kind].act(page)
    await press(page, 'Retry')
    await expect(savedToast(page)).toBeVisible()
    expect(server.sent, kind).toHaveLength(2)
    const [first, second] = server.sent
    expect(second, kind).toEqual({ ...first, status: second.status })
    expect(first.key, kind).not.toBeNull()
    expect(server.writes(), kind).toBe(1)
  }
})

// ─── AC2 ────────────────────────────────────────────────────────────────────

for (const kind of Object.keys(KINDS) as KindName[]) {
  test(`outdated save warns: ${kind}`, async ({ page }) => {
    const server = await makeStale(page, kind)
    await expect(failedToast(page).getByTestId('save-toast-message')).toHaveText(`"${NAME}": ${WARNING}`)
    await expect(toastButtons(page)).toHaveText(['Load the latest', KINDS[kind].anyway, 'Discard'])
    expect(server.writes()).toBe(0)
    expect(amountOf(server.row())).toBe(700)
    await shot(page, `outdated-${kind}`, { fullPage: false })
  })
}

/** Moves in-app to Accounts and back, so Transactions reads its list again. */
async function comeBack(page: Page): Promise<void> {
  const link = (name: string): Locator => page.getByRole('link', { name, exact: true }).filter({ visible: true }).first()
  await link('Accounts').click()
  await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible()
  await link('Activity').click()
  await expect(listRow(page)).toBeVisible()
}

test('superseded stale edit keeps its actions', async ({ page }) => {
  const server = await makeStale(page, 'edit')
  await comeBack(page)
  await expect(listRow(page)).toContainText('700.00')
  await edit(page, '1200')
  await expect.poll(() => amountOf(server.row())).toBe(1200)
  await expect(failedToast(page)).toHaveCount(1)
  await expect(failedToast(page)).toContainText('A newer change to it was made since. Edit to apply these values again, or Discard.')
  await expect(toastButtons(page)).toHaveText(['Edit', 'Discard'])
  await press(page, 'Edit')
  await expect(editForm(page).locator('#transaction-amount')).toHaveValue('1000')
  await expect(editForm(page)).toContainText('This transaction was changed again after this edit.')
})

test('warning survives a reload', async ({ page }) => {
  const server = await makeStale(page, 'edit')
  await page.reload()
  await expect(failedToast(page)).toContainText(WARNING, { timeout: 15_000 })
  await expect(toastButtons(page)).toHaveText(['Load the latest', 'Save mine anyway', 'Discard'])
  expect(server.sent).toHaveLength(1)
  await press(page, 'Save mine anyway')
  await expect(savedToast(page)).toBeVisible()
  expect(server.sent).toHaveLength(2)
  expect(valuesSent(server.sent[1])).toEqual(valuesSent(server.sent[0]))
  expect(amountOf(server.row())).toBe(1000)
})

test('discard clears the change', async ({ page }) => {
  const server = await makeStale(page, 'edit')
  await press(page, 'Discard')
  await expect(toast(page)).toHaveCount(0)
  await page.reload()
  await expect(listRow(page)).toContainText('700.00', { timeout: 15_000 })
  await expect(toast(page)).toHaveCount(0)
  expect(server.sent).toHaveLength(1)
})

// ─── AC3 ────────────────────────────────────────────────────────────────────

test('load the latest', async ({ page }) => {
  for (const kind of Object.keys(KINDS) as KindName[]) {
    const server = await makeStale(page, kind, { amount: 700, projected_amount: 700, description: 'Groceries and rice' })
    await press(page, 'Load the latest')
    await expect(editForm(page), kind).toHaveCount(1)
    await expect(editForm(page).locator('input[value="Groceries and rice"]')).toHaveCount(1)
    await expect(editForm(page).locator('#transaction-amount')).toHaveValue('700')
    await expect(toast(page), 'the change is dropped').toHaveCount(0)
    expect(server.sent, kind).toHaveLength(1)
    // The list behind it was outdated too.
    await expect(listRow(page)).toContainText('Groceries and rice')
    // Saved from here, the change is made from the latest.
    await editForm(page).getByRole('button', { name: 'Save', exact: true }).click()
    await expect(savedToast(page)).toBeVisible()
    expect(versionSent(server.sent[1]), kind).toBe(version(1))
  }
})

const addForm = (page: Page): Locator =>
  page.locator('.modal-backdrop').filter({ has: page.getByRole('heading', { level: 2, name: 'Add entry' }) })

test('load the latest does not wait for a form that is fading away', async ({ page }) => {
  await makeStale(page, 'edit')
  const picture = page.locator('[data-form-picture]')
  await expect(picture, 'the saved form has faded').toHaveCount(0)
  // Every scripted move stays at its first frame, so the picture a closed form leaves stays too.
  await page.evaluate(() => {
    const animate = Element.prototype.animate
    Element.prototype.animate = function (...args) {
      const animation = animate.apply(this, args)
      animation.pause()
      animation.currentTime = 0
      return animation
    }
  })
  await addButton(page).click()
  await expect(addForm(page)).toHaveCount(1)
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(addForm(page)).toHaveCount(0)
  await expect(picture.locator('input').first(), 'its fields are still in the picture').toBeAttached()
  await press(page, 'Load the latest')
  await expect(editForm(page)).toHaveCount(1)
  await expect(editForm(page).locator('#transaction-amount')).toHaveValue('700')
})

test('never blocks: load the latest that waited for a form opens before its picture has gone', async ({ page }) => {
  await makeStale(page, 'edit')
  const pictures = page.locator('[data-form-picture]')
  await expect(pictures, 'the saved form has faded').toHaveCount(0)
  await addButton(page).click()
  await expect(addForm(page)).toHaveCount(1)
  await press(page, 'Load the latest')
  await expect(failedToast(page).getByRole('button', { name: 'Load the latest', exact: true })).toBeEnabled()
  await page.waitForLoadState('networkidle')
  await expect(editForm(page), 'it waits').toHaveCount(0)
  // The picture goes only once another window opens.
  await stopMovesNow(page)
  await page.evaluate(() => {
    const seen = { over: 0 }
    Object.assign(window, { __seen: seen })
    new MutationObserver((changes) => {
      for (const { addedNodes } of changes) for (const node of addedNodes) if (node instanceof Element && node.matches('[data-form-picture]')) seen.over += 1
    }).observe(document.body, { childList: true, subtree: true })
  })
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(editForm(page)).toHaveCount(1)
  await expect(editForm(page).locator('#transaction-amount')).toHaveValue('700')
  expect(await page.evaluate(() => (window as unknown as { __seen: { over: number } }).__seen.over), 'the form had left one').toBe(1)
})

test('load the latest waits for an open form', async ({ page }) => {
  const server = await makeStale(page, 'edit')
  server.holdNextRead()
  const answered = page.waitForResponse((r) => r.request().method() === 'GET' && r.url().endsWith(`/transactions/${ID}`))
  await press(page, 'Load the latest')
  await addButton(page).click()
  const notes = descriptionBox(addForm(page))
  await notes.fill('Typed while reading')
  server.release()
  await answered
  await page.waitForTimeout(500)
  await expect(notes).toHaveValue('Typed while reading')
  await expect(editForm(page)).toHaveCount(0)
  await expect(failedToast(page)).toContainText(WARNING)

  // Changed once more before the form is closed: what opens is the entry as it is then.
  server.changeElsewhere({ amount: 650 })
  await addForm(page).getByRole('button', { name: 'Close', exact: true }).click()
  await discard(page)
  await expect(editForm(page).locator('#transaction-amount')).toHaveValue('650')
  await expect(failedToast(page)).toHaveCount(0)
  expect(server.sent).toHaveLength(1)
})

test('load the latest waits for the save of the open form', async ({ page }) => {
  const server = await makeStale(page, 'delete')
  await comeBack(page)
  await openForm(page)
  await editForm(page).locator('#transaction-amount').fill('1200')
  const answered = page.waitForResponse((r) => r.request().method() === 'GET' && r.url().endsWith(`/transactions/${ID}`))
  await press(page, 'Load the latest')
  await answered
  await page.waitForTimeout(500)
  await expect(editForm(page).locator('#transaction-amount')).toHaveValue('1200')
  server.holdNextChange()
  await editForm(page).getByRole('button', { name: 'Save', exact: true }).click()
  await expect(editForm(page)).toHaveCount(0)
  await page.waitForTimeout(500)
  await expect(editForm(page)).toHaveCount(0)
  server.release()
  await expect(editForm(page).locator('#transaction-amount')).toHaveValue('1200')
  await expect(failedToast(page)).toHaveCount(0)
  expect(amountOf(server.row())).toBe(1200)
})

test('load the latest reads again after an own save meanwhile', async ({ page }) => {
  const server = await makeStale(page, 'delete')
  await comeBack(page)
  await openForm(page)
  await editForm(page).locator('#transaction-amount').fill('1200')
  server.holdNextRead()
  const asked = page.waitForRequest((r) => r.method() === 'GET' && r.url().endsWith(`/transactions/${ID}`))
  await press(page, 'Load the latest')
  await asked
  await saveForm(page)
  await expect(savedToast(page)).toBeVisible()
  expect(amountOf(server.row())).toBe(1200)
  server.release()
  await expect(editForm(page).locator('#transaction-amount')).toHaveValue('1200')
  await expect(failedToast(page)).toHaveCount(0)
})

test('load the latest waits for a revert on its way', async ({ page }) => {
  const server = await makeStale(page, 'delete')
  await comeBack(page)
  server.holdNextRead()
  const asked = page.waitForRequest((r) => r.method() === 'GET' && r.url().endsWith(`/transactions/${ID}`))
  await press(page, 'Load the latest')
  await asked
  await openActions(page)
  server.holdNextReply()
  await revert(page)
  await expect.poll(() => server.row()?.is_posted).toBe(false)
  await page.getByRole('button', { name: 'Close actions modal' }).click()
  await page.getByRole('link', { name: 'Accounts', exact: true }).filter({ visible: true }).first().click()
  await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible()
  // The read, from before the revert, answers first.
  server.release()
  await page.waitForTimeout(500)
  server.release()
  await expect(editForm(page).or(actionModal(page))).toBeVisible()
  if (await actionModal(page).isVisible()) await actionModal(page).getByRole('button', { name: 'Edit transaction' }).click()
  await editForm(page).locator('[data-field="description"]').fill('Groceries and rice')
  await saveForm(page)
  await expect.poll(() => (server.row() as FullTransaction).description).toBe('Groceries and rice')
  expect(server.row()?.is_posted).toBe(false)
})

for (const when of ['finished', 'still on its way'] as const) {
  test(`load the latest with an own delete ${when}`, async ({ page }) => {
    const server = await makeStale(page, 'delete')
    await comeBack(page)
    server.holdNextRead()
    const asked = page.waitForRequest((r) => r.method() === 'GET' && r.url().endsWith(`/transactions/${ID}`))
    await press(page, 'Load the latest')
    await asked
    if (when === 'still on its way') server.holdNextReply()
    await remove(page)
    await expect.poll(() => server.row()).toBeUndefined()
    if (when === 'finished') await expect(savedToast(page)).toBeVisible()
    server.release()
    await page.waitForTimeout(500)
    server.release()
    await expect(failedToast(page)).toContainText(UNAVAILABLE)
    await expect(editForm(page)).toHaveCount(0)
  })
}

for (const kind of ['edit', 'delete'] as const) {
  const { anyway } = KINDS[kind]
  test(`${anyway.toLowerCase()} cancels a load the latest that waits`, async ({ page }) => {
    const server = await makeStale(page, kind)
    await addButton(page).click()
    const answered = page.waitForResponse((r) => r.request().method() === 'GET' && r.url().endsWith(`/transactions/${ID}`))
    await press(page, 'Load the latest')
    await answered
    await expect(failedToast(page).getByRole('button', { name: anyway, exact: true })).toBeEnabled()
    server.holdNextRead()
    const asked = page.waitForRequest((r) => r.method() === 'GET' && r.url().endsWith(`/transactions/${ID}`))
    await press(page, anyway)
    await asked
    await addForm(page).getByRole('button', { name: 'Close', exact: true }).click()
    await page.waitForTimeout(500)
    await expect(editForm(page)).toHaveCount(0)
    server.release()
    await expect(savedToast(page)).toBeVisible()
    await expect(editForm(page)).toHaveCount(0)
    expect(server.sent).toHaveLength(2)
  })
}

for (const kind of ['edit', 'delete'] as const) {
  const { anyway } = KINDS[kind]
  test(`${anyway.toLowerCase()} cancels a load the latest that waits for its page`, async ({ page }) => {
    const server = await startServer(page, [row(kind === 'delete' ? { permissions: RESOLVER } : {})])
    await page.goto(`/accounts/${PAYROLL}`)
    await page.getByTestId('account-transactions').getByRole('button', { name: NAME, exact: true }).click()
    server.changeElsewhere()
    if (kind === 'edit') {
      await editForm(page).locator('#transaction-amount').fill('1000')
      await saveForm(page)
    } else {
      await actionModal(page).getByRole('button', { name: 'Delete transaction' }).click()
      await page.getByRole('alertdialog').getByRole('button', { name: 'Delete transaction' }).click()
    }
    await expect(failedToast(page)).toContainText(WARNING)

    // Opened again, the page is still loading when the row has been read.
    let loadPage: () => void = () => undefined
    const pageHeld = new Promise<void>((resolve) => {
      loadPage = resolve
    })
    await page.route(/\/api\/v1\/categories/, async (route) => {
      await pageHeld
      await route.fallback()
    })
    await page.reload()
    const answered = page.waitForResponse((r) => r.request().method() === 'GET' && r.url().endsWith(`/transactions/${ID}`))
    await press(page, 'Load the latest')
    await answered
    await expect(failedToast(page).getByRole('button', { name: anyway, exact: true })).toBeEnabled()
    server.holdNextRead()
    const asked = page.waitForRequest((r) => r.method() === 'GET' && r.url().endsWith(`/transactions/${ID}`))
    await press(page, anyway)
    await asked
    const loaded = page.waitForResponse((r) => r.url().includes('/api/v1/categories'))
    loadPage()
    await loaded
    await page.waitForTimeout(500)
    await expect(page.locator('.modal-backdrop')).toHaveCount(0)
    await expect(failedToast(page)).toContainText(WARNING)
    server.release()
    await expect(savedToast(page)).toBeVisible()
    expect(server.sent).toHaveLength(2)
  })
}

test('discard while load the latest reads stays on the page', async ({ page }) => {
  const server = await makeStale(page, 'edit')
  await page.getByRole('link', { name: 'Accounts', exact: true }).filter({ visible: true }).first().click()
  await expect(page.getByRole('heading', { level: 1, name: 'Accounts' })).toBeVisible()
  server.holdNextRead()
  const answered = page.waitForResponse((r) => r.request().method() === 'GET' && r.url().endsWith(`/transactions/${ID}`))
  await press(page, 'Load the latest')
  await press(page, 'Discard')
  await expect(toast(page)).toHaveCount(0)
  server.release()
  await answered
  await page.waitForTimeout(500)
  expect(new URL(page.url()).pathname).toBe('/accounts')
})

test('load the latest stays on the account page', async ({ page }) => {
  const server = await startServer(page, [row({ permissions: RESOLVER })])
  await page.goto(`/accounts/${PAYROLL}`)
  await page.getByTestId('account-transactions').getByRole('button', { name: NAME, exact: true }).click()
  server.changeElsewhere({ description: 'Groceries and rice' })
  await actionModal(page).getByRole('button', { name: 'Delete transaction' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete transaction' }).click()
  await expect(failedToast(page)).toContainText(WARNING)
  await press(page, 'Load the latest')
  await expect(actionModal(page)).toContainText('Groceries and rice')
  await expect(toast(page)).toHaveCount(0)
  expect(new URL(page.url()).pathname).toBe(`/accounts/${PAYROLL}`)
  await expect(page.getByTestId('account-transactions')).toContainText('Groceries and rice')
})

test('load the latest gives way to a new entry reopened since', async ({ page }) => {
  await makeStale(page, 'edit')
  await page.route('**/api/v1/transactions/', (route) =>
    route.request().method() === 'POST' ? json(route, 422, { detail: 'Made-up refusal' }) : route.fallback(),
  )
  await slowReplies(page)
  await addButton(page).click()
  const form = page.locator('.modal-backdrop form')
  const text = descriptionBox(form)
  await text.fill('Lunch')
  await chooseAccount(form, 'account_id', 'BPI Payroll')
  await form.getByPlaceholder('0.00').first().fill('250')
  await form.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(failedToast(page)).toHaveCount(2)
  // From Home, with Activity's code still to come.
  let release = (): void => undefined
  const held = new Promise<void>((resolve) => (release = resolve))
  const code = /\/assets\/Transactions-[^/]+\.js$/
  await page.route(code, async (route) => {
    await held
    await route.fallback()
  })
  await page.goto('/')
  const latest = failedToast(page).getByRole('button', { name: 'Load the latest', exact: true })
  await latest.click({ timeout: 15_000 })
  await expect(page).toHaveURL(/\/transactions$/)
  await failedToast(page).getByTestId('save-toast-edit').click()
  await text.fill('Lunch with Lia')
  release()
  await expect(page.getByRole('heading', { level: 1, name: 'Activity' })).toBeVisible({ timeout: 15_000 })
  await page.waitForLoadState('networkidle')
  await expect(page.locator('.modal-backdrop')).toHaveCount(1)
  await expect(text).toHaveValue('Lunch with Lia')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await discard(page)
  await expect(page.locator('.modal-backdrop')).toHaveCount(0)
  await latest.click()
  await expect(editForm(page)).toHaveCount(1)
})

// ─── AC4 ────────────────────────────────────────────────────────────────────

/** The resend: the first attempt's values against the version read, under a new key, and nothing left behind. */
async function expectResent(page: Page, server: Server): Promise<void> {
  await expect(savedToast(page)).toBeVisible()
  await expect(failedToast(page)).toHaveCount(0)
  expect(server.sent).toHaveLength(2)
  const [first, second] = server.sent
  expect(versionSent(second)).toBe(version(1))
  expect(valuesSent(second)).toEqual(valuesSent(first))
  expect(second.key).toMatch(/^[0-9a-f-]{36}$/)
  expect(second.key).not.toBe(first.key)
  expect(server.writes()).toBe(1)
  await page.reload()
  await expect(page.getByRole('heading', { level: 1, name: 'Activity' })).toBeVisible({ timeout: 15_000 })
  await expect(toast(page)).toHaveCount(0)
}

for (const kind of ['edit', 'post', 'make-repeating'] as const) {
  test(`save mine anyway: ${kind}`, async ({ page }) => {
    const server = await makeStale(page, kind)
    await press(page, 'Save mine anyway')
    await expectResent(page, server)
    expect(amountOf(server.row())).toBe(1000)
    if (kind === 'post') expect(server.row()?.is_posted).toBe(true)
    if (kind === 'make-repeating') expect((server.row() as FullTransaction).budget_entry_id).toBe(7001)
  })
}

test('delete anyway', async ({ page }) => {
  const server = await makeStale(page, 'delete')
  await press(page, 'Delete anyway')
  await expectResent(page, server)
  expect(server.row()).toBeUndefined()
})

test('changed again', async ({ page }) => {
  const server = await makeStale(page, 'edit')
  server.afterRead(() => server.changeElsewhere({ amount: 650 }))
  await press(page, 'Save mine anyway')
  await expect.poll(() => server.sent.length).toBe(2)
  await expect(failedToast(page)).toHaveCount(1)
  await expect(toast(page)).toHaveCount(1)
  await expect(failedToast(page)).toContainText(WARNING)
  await expect(toastButtons(page)).toHaveText(['Load the latest', 'Save mine anyway', 'Discard'])
  expect(server.writes()).toBe(0)
  server.afterRead(null)
  await press(page, 'Save mine anyway')
  await expect(savedToast(page)).toBeVisible()
  expect(server.sent.map(versionSent)).toEqual([version(0), version(1), version(2)])
  expect(valuesSent(server.sent[2])).toEqual(valuesSent(server.sent[0]))
  expect(new Set(server.sent.map((s) => s.key)).size).toBe(3)
  expect(amountOf(server.row())).toBe(1000)
})

test('an own edit between the read and the resend still warns', async ({ page }) => {
  const server = await makeStale(page, 'delete')
  await comeBack(page)
  // The edit is on its way when Delete anyway reads the row, and lands before the delete goes out.
  server.holdNextChange()
  await edit(page, '1200')
  const read = page.waitForResponse((r) => r.request().method() === 'GET' && r.url().endsWith(`/transactions/${ID}`))
  await press(page, 'Delete anyway')
  await read
  await expect(failedToast(page)).toHaveCount(0)
  server.release()
  await expect(failedToast(page)).toContainText(WARNING)
  await expect(toastButtons(page)).toHaveText(['Load the latest', 'Delete anyway', 'Discard'])
  expect(server.sent.map((s) => [s.method, versionSent(s), s.status])).toEqual([
    ['DELETE', version(0), 409],
    ['PUT', version(1), 200],
    ['DELETE', version(1), 409],
  ])
  expect(amountOf(server.row())).toBe(1200)

  // The next one fails on the way: Retry sends the same request again.
  server.refuseNext(503, 'The server is busy')
  await press(page, 'Delete anyway')
  await press(page, 'Retry')
  await expect.poll(() => server.row()).toBeUndefined()
  const [failed, retried] = server.sent.slice(3)
  expect(versionSent(failed)).toBe(version(2))
  expect({ ...retried, status: failed.status }).toEqual(failed)
})

// ─── AC5 ────────────────────────────────────────────────────────────────────

/** Opens the dialog, and reverts after another device saved the row: the warning shows in it. */
async function makeStaleRevert(page: Page): Promise<Server> {
  const server = await startServer(page, [row()])
  await openTransactions(page)
  await openActions(page)
  server.changeElsewhere()
  await revert(page)
  await expect(actionModal(page).getByTestId('transaction-action-error')).toHaveText(WARNING)
  return server
}
const loadInDialog = (page: Page): Locator => actionModal(page).getByRole('button', { name: 'Load the latest', exact: true })

test('outdated revert', async ({ page }) => {
  const server = await makeStaleRevert(page)
  await expect(loadInDialog(page)).toBeVisible()
  await expect(page.getByRole('button', { name: /anyway/ })).toHaveCount(0)
  await expect(toast(page)).toHaveCount(0)
  expect(server.writes()).toBe(0)
  await shot(page, 'outdated-revert', { fullPage: false })
  await loadInDialog(page).click()
  await expect(actionModal(page)).toContainText('₱700.00')
  await expect(actionModal(page).getByTestId('transaction-action-error')).toHaveCount(0)
  await expect(loadInDialog(page)).toHaveCount(0)
  await expect(listRow(page)).toContainText('700.00')
  await revert(page)
  await expect(actionModal(page).getByRole('button', { name: 'Mark as posted' })).toBeVisible()
  expect(server.sent.map(versionSent)).toEqual([version(0), version(1)])
  expect(server.row()?.is_posted).toBe(false)
})

for (const when of ['finished', 'still on its way'] as const) {
  test(`load the latest in the dialog with an own save ${when}`, async ({ page }) => {
    const server = await makeStale(page, 'edit')
    await comeBack(page)
    await openActions(page)
    server.changeElsewhere({ amount: 650 })
    await revert(page)
    await expect(loadInDialog(page)).toBeVisible()
    server.holdNextRead()
    const answered = page.waitForResponse((r) => r.request().method() === 'GET' && r.url().endsWith(`/transactions/${ID}`))
    const asked = page.waitForRequest((r) => r.method() === 'GET' && r.url().endsWith(`/transactions/${ID}`))
    await loadInDialog(page).click()
    await asked
    if (when === 'still on its way') server.holdNextReply()
    await press(page, 'Save mine anyway')
    await expect.poll(() => amountOf(server.row())).toBe(1000)
    if (when === 'finished') await expect(savedToast(page)).toBeVisible()
    server.release()
    if (when === 'still on its way') {
      await page.waitForTimeout(500)
      server.release()
    }
    await answered
    await expect(loadInDialog(page)).toHaveCount(0)
    await expect(actionModal(page)).toContainText('₱1,000.00')
  })
}

// ─── AC6 ────────────────────────────────────────────────────────────────────

test('two edits in a row', async ({ page }) => {
  const server = await startServer(page, [row({ updated_at: null })])
  await openTransactions(page)
  await edit(page, '1000')
  await expect(listRow(page)).toContainText('1,000.00')
  await edit(page, '1100')
  await expect(listRow(page)).toContainText('1,100.00')
  // Mark as not posted, outside the queue: its dialog goes on from the row it returned.
  await openActions(page)
  await revert(page)
  await expect(actionModal(page).getByRole('button', { name: 'Mark as posted' })).toBeVisible()
  await actionModal(page).getByRole('button', { name: 'Delete transaction' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete transaction' }).click()
  await expect.poll(() => server.writes()).toBe(4)
  expect(server.sent.map(versionSent)).toEqual([null, version(1), version(2), version(3)])
  expect(server.sent.map((s) => s.status)).toEqual([200, 200, 200, 200])
  await expect(failedToast(page)).toHaveCount(0)
})

/** Changes only the description in the open form, which is outdated: it warns, and the amount saved before it stays. */
async function expectDescriptionWarns(page: Page, server: Server): Promise<void> {
  const before = server.sent.length
  await editForm(page).locator('[data-field="description"]').fill('Only the description')
  await saveForm(page)
  await expect.poll(() => server.sent[before]?.status).toBe(409)
  await expect(failedToast(page)).toContainText(WARNING)
  expect(amountOf(server.row())).toBe(1000)
}

test('a second edit from a copy opened before the first save finished warns', async ({ page }) => {
  const server = await startServer(page, [row()])
  const quick = await slowReplies(page)
  await openTransactions(page)
  server.refuseNext(503, 'The server is busy')
  await edit(page, '1000')
  await expect(failedToast(page)).toBeVisible()
  await quick()
  await openForm(page)
  await press(page, 'Retry')
  await expect(savedToast(page)).toBeVisible()
  await expectDescriptionWarns(page, server)
})

test('a second edit from a list not refreshed yet warns', async ({ page }) => {
  const server = await startServer(page, [row()])
  await openTransactions(page)
  server.freezeList()
  await edit(page, '1000')
  await expect(savedToast(page)).toBeVisible()
  await openForm(page)
  await expectDescriptionWarns(page, server)
})

test('a form open during save mine anyway warns', async ({ page }) => {
  const server = await makeStale(page, 'edit')
  await comeBack(page)
  await openForm(page)
  await press(page, 'Save mine anyway')
  await expect(savedToast(page)).toBeVisible()
  await expectDescriptionWarns(page, server)
})

for (const action of ['revert', 'post'] as const) {
  test(`a dialog open during save mine anyway warns: ${action}`, async ({ page }) => {
    const server = await makeStale(page, action === 'revert' ? 'edit' : 'post')
    await comeBack(page)
    await openActions(page)
    await press(page, 'Save mine anyway')
    await expect(savedToast(page)).toBeVisible()
    expect(amountOf(server.row())).toBe(1000)
    if (action === 'revert') {
      await revert(page)
      await expect(actionModal(page).getByTestId('transaction-action-error')).toHaveText(WARNING)
    } else {
      await actionModal(page).getByRole('button', { name: 'Mark as posted' }).click()
      await postedAmount(page).fill('700')
      await actionModal(page).getByRole('button', { name: 'Save posted amount' }).click()
      await expect(failedToast(page)).toContainText(WARNING)
    }
    expect(server.sent.map((s) => s.status)).toEqual([409, 200, 409])
    expect(server.row()?.is_posted).toBe(true)
    expect(amountOf(server.row())).toBe(1000)
  })
}

test('a change in between still warns', async ({ page }) => {
  const server = await startServer(page, [row()])
  await openTransactions(page)
  await edit(page, '1000')
  await expect(listRow(page)).toContainText('1,000.00')
  server.changeElsewhere({ amount: 700 })
  await edit(page, '1100')
  await expect(failedToast(page)).toContainText(WARNING)
  expect(versionSent(server.sent[1])).toBe(version(1))
  expect(amountOf(server.row())).toBe(700)

  // Saved anyway from the other device's version: once the list has it, the next edit is made from it.
  await press(page, 'Save mine anyway')
  await expect(listRow(page)).toContainText('1,100.00')
  await edit(page, '1200')
  await expect.poll(() => amountOf(server.row())).toBe(1200)
  expect(versionSent(server.sent[3])).toBe(version(3))
  await expect(failedToast(page)).toHaveCount(0)
})

async function chooseReceipt(page: Page): Promise<void> {
  await actionModal(page).getByTestId('receipt-file').evaluate((input: HTMLInputElement) => {
    const files = new DataTransfer()
    files.items.add(new File(['png'], 'slip.png', { type: 'image/png' }))
    input.files = files.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}
async function uploadReceipt(page: Page): Promise<void> {
  await chooseReceipt(page)
  await actionModal(page).getByTestId('upload-receipt').click()
}

test('a receipt upload does not outdate its dialog', async ({ page }) => {
  const server = await startServer(page, [row()])
  await openTransactions(page)
  await openActions(page)
  await uploadReceipt(page)
  await expect(actionModal(page).getByTestId('receipt-upload-done')).toBeVisible()
  await revert(page)
  await expect(actionModal(page).getByRole('button', { name: 'Mark as posted' })).toBeVisible()
  expect(server.sent.map(versionSent)).toEqual([version(1)])
})

/** Opens the posting form on the pending row, with the amount it was opened with. */
async function openPosting(page: Page): Promise<void> {
  await openActions(page)
  await actionModal(page).getByRole('button', { name: 'Mark as posted' }).click()
  await expect(postedAmount(page)).toHaveValue('845.5')
}
const postedAmount = (page: Page): Locator => actionModal(page).locator('input[placeholder="0.00"]').first()

test('a receipt upload then post does not warn', async ({ page }) => {
  const server = await startServer(page, [pending({ projected_amount: 845.5 })])
  await openTransactions(page)
  await openPosting(page)
  await uploadReceipt(page)
  await expect(actionModal(page).getByTestId('receipt-upload-done')).toBeVisible()
  await expect(postedAmount(page)).toHaveValue('845.5')
  await actionModal(page).getByRole('button', { name: 'Save posted amount' }).click()
  await expect(savedToast(page)).toBeVisible()
  expect(server.sent.map(versionSent)).toEqual([version(1)])
  expect(server.row()?.is_posted).toBe(true)
})

test('a receipt upload does not hide a change from elsewhere', async ({ page }) => {
  // The posting form was filled from the copy opened first.
  let server = await startServer(page, [pending({ projected_amount: 845.5 })])
  await openTransactions(page)
  await openPosting(page)
  server.changeElsewhere({ amount: 700, projected_amount: 700 })
  await uploadReceipt(page)
  await expect(actionModal(page).getByTestId('receipt-upload-done')).toBeVisible()
  await expect(actionModal(page).getByTestId('view-receipt')).toBeVisible()
  await actionModal(page).getByRole('button', { name: 'Save posted amount' }).click()
  await expect(failedToast(page)).toContainText(WARNING)
  expect(server.sent.map(versionSent)).toEqual([version(0)])
  expect(server.row()?.is_posted).toBe(false)
  expect(amountOf(server.row())).toBe(700)

  // Mark as not posted from a dialog that still shows the old amount.
  server = await startServer(page, [row()])
  await openTransactions(page)
  await press(page, 'Discard')
  await openActions(page)
  server.changeElsewhere()
  await uploadReceipt(page)
  await expect(actionModal(page).getByTestId('receipt-upload-done')).toBeVisible()
  await revert(page)
  await expect(actionModal(page).getByTestId('transaction-action-error')).toHaveText(WARNING)
  expect(server.sent.map(versionSent)).toEqual([version(0)])
  expect(server.row()?.is_posted).toBe(true)
})

/** Every action the open dialog offers on its row is off, or on. */
async function expectActions(page: Page, names: string[], state: 'on' | 'off'): Promise<void> {
  for (const name of names) {
    const button = actionModal(page).getByRole('button', { name, exact: true })
    if (state === 'off') await expect(button).toBeDisabled()
    else await expect(button).toBeEnabled()
  }
}
const closeActions = (page: Page): Promise<void> => page.getByRole('button', { name: 'Close actions modal' }).click()

test('a revert being saved locks the dialog', async ({ page }) => {
  const server = await startServer(page, [row()])
  await openTransactions(page)
  await openActions(page)
  await chooseReceipt(page)
  const actions = ['Mark as not posted', 'Edit transaction', 'Delete transaction', 'Upload receipt']
  // The button that saves says so.
  const saving = ['Saving…', ...actions.slice(1)]
  await expectActions(page, actions, 'on')
  server.holdNextReply()
  await revert(page)
  await expect.poll(() => server.writes()).toBe(1)
  await expectActions(page, saving, 'off')

  // Closed and opened again meanwhile, it is still locked. The receipt that was chosen is not on its way.
  await closeActions(page)
  await discard(page)
  await openActions(page)
  await chooseReceipt(page)
  await expectActions(page, saving, 'off')
  server.release()
  await expectActions(page, ['Mark as posted', 'Edit transaction', 'Delete transaction', 'Upload receipt'], 'on')
  await actionModal(page).getByRole('button', { name: 'Edit transaction' }).click()
  await discard(page)
  await editForm(page).getByRole('button', { name: 'Save', exact: true }).click()
  await expect(savedToast(page)).toBeVisible()
  expect(server.sent.map(versionSent)).toEqual([version(0), version(1)])
})

test('a refused revert unlocks the dialog', async ({ page }) => {
  const server = await startServer(page, [row()])
  await openTransactions(page)
  await openActions(page)
  server.refuseNext(503, 'The server is busy')
  await revert(page)
  await expect(actionModal(page).getByTestId('transaction-action-error')).toHaveText('The server is busy')
  await expectActions(page, ['Mark as not posted', 'Edit transaction', 'Delete transaction'], 'on')
})

test('a revert being saved locks the row on its account page', async ({ page }) => {
  const server = await startServer(page, [row()])
  await openTransactions(page)
  await openActions(page)
  server.holdNextReply()
  await revert(page)
  await expect.poll(() => server.writes()).toBe(1)
  await closeActions(page)
  await page.getByRole('link', { name: 'Accounts', exact: true }).filter({ visible: true }).first().click()
  await page.locator(`[data-testid="account-card"][data-account-id="${PAYROLL}"]`).getByRole('link').first().click()
  await page.getByTestId('account-transactions').getByRole('button', { name: NAME, exact: true }).click()
  await expectActions(page, ['Edit transaction', 'Delete transaction'], 'off')
  server.release()
  await expectActions(page, ['Edit transaction', 'Delete transaction'], 'on')
})

test('a copy opened before a revert finished warns instead of posting again', async ({ page }) => {
  const server = await startServer(page, [row()])
  await openTransactions(page)
  await openActions(page)
  server.holdNextChange()
  await revert(page)
  await closeActions(page)
  await page.getByRole('link', { name: 'Accounts', exact: true }).filter({ visible: true }).first().click()
  await page.locator(`[data-testid="account-card"][data-account-id="${PAYROLL}"]`).getByRole('link').first().click()
  await page.getByTestId('account-transactions').getByRole('button', { name: NAME, exact: true }).click()
  await expect(actionModal(page).getByRole('button', { name: 'Mark as not posted' })).toBeDisabled()
  server.release()
  await actionModal(page).getByRole('button', { name: 'Edit transaction' }).click()
  await editForm(page).locator('[data-field="description"]').fill('Groceries and rice')
  await saveForm(page)
  await expect.poll(() => server.sent.map((s) => s.status)).toHaveLength(2)
  await expect(toast(page).first()).not.toHaveAttribute('data-state', 'pending')
  expect(server.row()?.is_posted).toBe(false)
  await expect(failedToast(page)).toContainText(WARNING)
  expect(server.sent.map(versionSent)).toEqual([version(0), version(0)])
})

test('an edit after a revert does not warn', async ({ page }) => {
  for (const from of ['the same dialog', 'the refreshed list']) {
    const server = await startServer(page, [row({ projected_amount: 900 })])
    await openTransactions(page)
    await openActions(page)
    await revert(page)
    await expect(actionModal(page).getByRole('button', { name: 'Mark as posted' })).toBeVisible()
    if (from === 'the refreshed list') {
      await closeActions(page)
      await expect(listRow(page)).toContainText('900.00')
      await openActions(page)
    }
    await actionModal(page).getByRole('button', { name: 'Edit transaction' }).click()
    await editForm(page).locator('[data-field="description"]').fill('Groceries and rice')
    await saveForm(page)
    await expect(savedToast(page)).toBeVisible()
    await expect(failedToast(page)).toHaveCount(0)
    expect(server.sent.map(versionSent), from).toEqual([version(0), version(1)])
    expect(server.row()?.is_posted, from).toBe(false)
  }
})

test('a late revert reply leaves another dialog alone', async ({ page }) => {
  const other = pending({ id: ID + 2, description: 'Electric bill', amount: 2310, projected_amount: 2310 })
  const server = await startServer(page, [row(), other])
  await openTransactions(page)
  await openActions(page)
  server.holdNextReply()
  await revert(page)
  await expect.poll(() => server.writes()).toBe(1)
  await closeActions(page)
  await page.locator(`[data-transaction-id="${other.id}"]`).getByRole('button', { name: 'Electric bill', exact: true }).click()
  await actionModal(page).getByRole('button', { name: 'Mark as posted' }).click()
  await postedAmount(page).fill('2400')
  const replied = page.waitForResponse((r) => r.request().method() === 'PUT')
  server.release()
  await replied
  await page.waitForTimeout(500)
  await expect(actionModal(page)).toContainText('Electric bill')
  await expect(postedAmount(page)).toHaveValue('2400')
})

test('a receipt upload locks the dialog until the row is read again', async ({ page }) => {
  const server = await startServer(page, [pending({ projected_amount: 845.5 })])
  await openTransactions(page)
  await openPosting(page)
  server.holdNextRead()
  const asked = page.waitForRequest((r) => r.method() === 'GET' && r.url().endsWith(`/transactions/${ID}`))
  await uploadReceipt(page)
  await asked
  const actions = ['Mark as posted', 'Save posted amount', 'Edit transaction', 'Delete transaction']
  await expectActions(page, [...actions, 'Upload receipt'], 'off')
  server.release()
  await expect(actionModal(page).getByTestId('receipt-upload-done')).toBeVisible()
  await expectActions(page, actions, 'on')

  // A failed read unlocks it too.
  server.failReads(true)
  await uploadReceipt(page)
  await expect(actionModal(page).getByTestId('receipt-upload-done')).toBeVisible()
  await expectActions(page, actions, 'on')
  server.failReads(false)
  await uploadReceipt(page)
  await expect(actionModal(page).getByTestId('receipt-upload-done')).toBeVisible()
  await expectActions(page, actions, 'on')
  await actionModal(page).getByRole('button', { name: 'Save posted amount' }).click()
  await expect(savedToast(page)).toBeVisible()
  expect(server.sent.map(versionSent)).toEqual([version(3)])
})

test('a double press of revert sends it once', async ({ page }) => {
  const server = await startServer(page, [row()])
  await openTransactions(page)
  await openActions(page)
  await actionModal(page).getByRole('button', { name: 'Mark as not posted' }).evaluate((button: HTMLElement) => {
    button.click()
    button.click()
  })
  await expect(actionModal(page).getByRole('button', { name: 'Mark as posted' })).toBeVisible()
  await expect(actionModal(page).getByTestId('transaction-action-error')).toHaveCount(0)
  expect(server.sent).toHaveLength(1)
})

// ─── AC7 ────────────────────────────────────────────────────────────────────

for (const kind of ['edit', 'delete'] as const) {
  test(`lost reply then retry: ${kind}`, async ({ page }) => {
    const server = await startServer(page, [KINDS[kind].start()])
    await slowReplies(page)
    await openTransactions(page)
    server.loseNextReply()
    await KINDS[kind].act(page)
    await expect(failedToast(page)).toBeVisible()
    expect(server.writes()).toBe(1)
    await press(page, 'Retry')
    await expect(savedToast(page)).toBeVisible()
    await expect(failedToast(page)).toHaveCount(0)
    expect(server.sent).toHaveLength(2)
    expect(server.sent[1].status).toBe(200)
    expect({ ...server.sent[1], status: 0 }).toEqual(server.sent[0])
    expect(server.writes()).toBe(1)
    if (kind === 'edit') {
      // The outcome names the version saved, so the next change starts from it.
      await expect(listRow(page)).toContainText('1,000.00')
      await edit(page, '1100')
      await expect.poll(() => server.writes()).toBe(2)
      expect(versionSent(server.sent[2])).toBe(version(1))
    } else {
      await expect(listRow(page)).toHaveCount(0)
    }
  })

  test(`retry without a stored outcome: ${kind}`, async ({ page }) => {
    const server = await startServer(page, [KINDS[kind].start()])
    await slowReplies(page)
    await openTransactions(page)
    server.loseNextReply()
    await KINDS[kind].act(page)
    await expect(failedToast(page)).toBeVisible()
    server.forgetKeys()
    await press(page, 'Retry')
    await expect.poll(() => server.sent[1]?.status).toBe(kind === 'edit' ? 409 : 404)
    if (kind === 'edit') {
      await expect(failedToast(page)).toContainText(WARNING)
      await expect(toastButtons(page)).toHaveText(['Load the latest', 'Save mine anyway', 'Discard'])
    } else {
      await expect(savedToast(page).getByTestId('save-toast-state')).toHaveText('Deleted')
      await expect(savedToast(page).getByTestId('save-toast-message')).toContainText(NAME)
      await expect(failedToast(page)).toHaveCount(0)
    }
    expect(server.writes()).toBe(1)
  })
}

// ─── AC8 ────────────────────────────────────────────────────────────────────

/** Each action that reads the row first, and how trying again ends. */
const READS: { name: string; stale: KindName; action: string; done: (page: Page, server: Server) => Promise<void> }[] = [
  {
    name: 'Load the latest',
    stale: 'edit',
    action: 'Load the latest',
    done: async (page) => {
      await expect(editForm(page).locator('#transaction-amount')).toHaveValue('700')
      await expect(toast(page)).toHaveCount(0)
    },
  },
  {
    name: 'Save mine anyway',
    stale: 'edit',
    action: 'Save mine anyway',
    done: async (_page, server) => expect.poll(() => amountOf(server.row())).toBe(1000),
  },
  { name: 'Delete anyway', stale: 'delete', action: 'Delete anyway', done: async (_page, server) => expect.poll(() => server.row()).toBeUndefined() },
]

for (const { name, stale, action, done } of READS) {
  test(`entry gone: ${name}`, async ({ page }) => {
    const server = await makeStale(page, stale)
    server.deleteElsewhere()
    await press(page, action)
    await expect(failedToast(page).getByTestId('save-toast-note')).toHaveText(UNAVAILABLE)
    await expect(toastButtons(page)).toHaveText(['Load the latest', KINDS[stale].anyway, 'Discard'])
    await expect(page.locator('.modal-backdrop')).toHaveCount(0)
    expect(server.sent).toHaveLength(1)
  })

  test(`latest read fails: ${name}`, async ({ page }) => {
    const server = await makeStale(page, stale)
    server.failReads(true)
    await press(page, action)
    await expect(failedToast(page).getByTestId('save-toast-note')).toHaveText(READ_FAILED)
    await expect(failedToast(page)).toContainText(WARNING)
    await expect(toastButtons(page)).toHaveText(['Load the latest', KINDS[stale].anyway, 'Discard'])
    expect(server.sent).toHaveLength(1)
    server.failReads(false)
    await press(page, action)
    await done(page, server)
    await expect(failedToast(page)).toHaveCount(0)
  })
}

test('entry gone: Load the latest in the Revert dialog', async ({ page }) => {
  const server = await makeStaleRevert(page)
  server.deleteElsewhere()
  await loadInDialog(page).click()
  await expect(actionModal(page).getByTestId('transaction-action-error')).toHaveText(UNAVAILABLE)
  await expect(loadInDialog(page)).toBeEnabled()
  expect(server.sent).toHaveLength(1)
})

test('latest read fails: Load the latest in the Revert dialog', async ({ page }) => {
  const server = await makeStaleRevert(page)
  server.failReads(true)
  await loadInDialog(page).click()
  await expect(actionModal(page).getByTestId('transaction-action-error')).toHaveText(READ_FAILED)
  expect(server.sent).toHaveLength(1)
  server.failReads(false)
  await loadInDialog(page).click()
  await expect(actionModal(page)).toContainText('₱700.00')
  await expect(actionModal(page).getByTestId('transaction-action-error')).toHaveCount(0)
})

/** A read of the row from before another device's change, still on its way: a closed dialog's Load the latest. */
async function holdOlderRead(page: Page): Promise<Server> {
  const server = await makeStaleRevert(page)
  server.holdNextRead()
  const asked = page.waitForRequest((r) => r.method() === 'GET' && r.url().endsWith(`/transactions/${ID}`))
  await loadInDialog(page).click()
  await asked
  await closeActions(page)
  await expect(actionModal(page)).toHaveCount(0)
  server.changeElsewhere({ amount: 650 })
  return server
}

for (const action of ['Load the latest', 'Save mine anyway'] as const) {
  test(`an older read on its way is not used: ${action}`, async ({ page }) => {
    const server = await holdOlderRead(page)
    await edit(page)
    await expect(failedToast(page)).toContainText(WARNING)
    await press(page, action)
    server.release()
    if (action === 'Load the latest') {
      await expect(editForm(page).locator('#transaction-amount')).toHaveValue('650')
    } else {
      await expect(savedToast(page)).toBeVisible()
      expect(server.sent.map(versionSent)).toEqual([version(0), version(0), version(2)])
    }
    await expect(failedToast(page)).toHaveCount(0)
  })
}

test('an older read on its way is not used: Load the latest in the Revert dialog', async ({ page }) => {
  const server = await holdOlderRead(page)
  await openActions(page)
  await revert(page)
  await expect(actionModal(page).getByTestId('transaction-action-error')).toHaveText(WARNING)
  await loadInDialog(page).click()
  server.release()
  await expect(loadInDialog(page)).toHaveCount(0)
  await expect(actionModal(page)).toContainText('₱650.00')
})

test('delete anyway without the right to delete', async ({ page }) => {
  const server = await makeStale(page, 'delete')
  // Still readable in full, with its version.
  server.changeElsewhere({ permissions: NO_RIGHTS })
  await press(page, 'Delete anyway')
  await expect(failedToast(page).getByTestId('save-toast-note')).toHaveText(NO_LONGER)
  await expect(toastButtons(page)).toHaveText(['Load the latest', 'Delete anyway', 'Discard'])
  await expect(savedToast(page)).toHaveCount(0)
  expect(server.sent).toHaveLength(1)
  expect(server.row()).toBeDefined()
})

test('save mine anyway without the right to change', async ({ page }) => {
  const server = await makeStale(page, 'edit')
  server.limitAccess()
  await press(page, 'Save mine anyway')
  await expect(failedToast(page).getByTestId('save-toast-note')).toHaveText(NO_LONGER)
  await expect(toastButtons(page)).toHaveText(['Load the latest', 'Save mine anyway', 'Discard'])
  expect(server.sent).toHaveLength(1)
})

// ─── AC9 ────────────────────────────────────────────────────────────────────

test('already linked shows the refusal', async ({ page }) => {
  const server = await startServer(page, [row()])
  await slowReplies(page)
  await openTransactions(page)
  server.link()
  await makeRepeat(page)
  await expect(failedToast(page).getByTestId('save-toast-message')).toHaveText(`Couldn't save "${NAME}": ${ALREADY_LINKED}`)
  await expect(toastButtons(page)).toHaveText(['Edit', 'Discard'])
  await press(page, 'Edit')
  await expect(editForm(page)).toContainText(ALREADY_LINKED)
  expect(server.sent).toHaveLength(1)
})

test('a row without a version sends as today', async ({ page }) => {
  const plain = row()
  delete plain.updated_at
  const server = await startServer(page, [plain])
  await openTransactions(page)
  server.freezeList()
  await edit(page)
  await expect.poll(() => server.writes()).toBe(1)
  await remove(page)
  await expect.poll(() => server.writes()).toBe(2)
  expect(server.sent.map(versionSent)).toEqual([undefined, undefined])
  expect(server.sent.map((s) => s.key)).toEqual([null, null])
  expect(server.sent[1].address).toBe(`/transactions/${ID}`)
})
