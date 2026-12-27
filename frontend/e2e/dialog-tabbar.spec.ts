// STU-635 in the Playwright suite: at phone width the bottom tab bar never covers an open dialog's fields or
// action buttons. The API is faked in the browser; there is no backend. The original proof is dialog-tabbar.cjs.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type {
  Account,
  Allocation,
  FullBudgetEntry,
  Category,
  CardCredit,
  DescriptionSuggestion,
  DashboardDue,
  FullTransaction,
  HouseholdShares,
  HouseholdView,
  InstallmentPlans,
  BudgetEntry,
  PaginatedResponse,
  ReceivedHouseholdShare,
  ReceivedShare,
  Tag,
  Transaction,
  UpcomingOccurrences,
  User,
} from '@tally-trace/shared'
import { chooseAccount } from './support/accountSelect'
import { addButton, endMoves } from './support/add'
import { DIALOGS, openCase } from './support/dialogs'
import { LONG_LIVED_TAG_FIELDS } from './support/fixtures/household'
import { landingStubs } from './support/landing'
import { apiRoute, mockApi } from './support/mockApi'
import type { ApiMock, ApiRoute } from './support/mockApi'
import { endDoublePress } from './support/press'
import { shot } from './support/shot'
import { expectFullPageCall, expectViewportShot, spyScreenshots } from './support/shotCheck'
import type { ScreenshotCall } from './support/shotCheck'
import { signedIn } from './support/signedIn'
import { descriptionBox, openMore } from './support/entryForm'
import { FIELD, chooseIn, fieldsIn } from './support/select'
import { pressAtOnce } from './support/transactions'

const user: User = {
  id: 1,
  email: 'ada@example.com',
  first_name: 'Ada',
  last_name: 'Tester',
  default_currency: 'PHP',
  is_active: true,
  is_verified: true,
  onboarding_completed: true,
  created_at: '2026-01-01T00:00:00',
}

const checking: Account = {
  id: 11,
  name: 'DT Checking',
  account_type: 'checking',
  balance: 50000,
  currency: 'PHP',
  is_active: true,
  tags: [],
  my_role: 'owner',
  is_shared: false,
  owner_id: 1,
  owner_name: 'Ada T.',
  permissions: {
    can_edit_settings: true,
    can_manage_shares: true,
    can_add_transactions: true,
    can_delete: true,
    can_view_details: true,
  },
  created_at: '2026-01-01T00:00:00',
}

const created: FullTransaction = {
  view: 'full',
  id: 501,
  account_id: checking.id,
  amount: 120,
  currency: 'PHP',
  description: 'Tab bar probe',
  transaction_type: 'debit',
  transaction_date: '2026-01-15T00:00:00',
  is_posted: true,
  is_reconciled: false,
  is_recurring: false,
  transfer_fee: 0,
  tags: [],
  created_at: '2026-01-15T00:00:00',
  permissions: { can_edit: true, can_delete: true, can_post: true, can_revert: true, can_tag: true },
  created_by: 'Ada T.',
}

const createdEntry: FullBudgetEntry = {
  view: 'full',
  id: 601,
  entry_type: 'expense',
  name: 'Rent',
  amount: 100,
  currency: 'PHP',
  cadence: 'monthly',
  next_occurrence: '2026-02-01',
  lead_time_days: 0,
  end_mode: 'indefinite',
  account_id: checking.id,
  is_active: true,
  tags: [],
  created_at: '2026-01-15T00:00:00',
  permissions: { can_edit: true, can_delete: true, can_post: true, can_revert: true, can_tag: true },
  created_by: 'Ada T.',
}

const createdCategory: Category = {
  id: 701,
  name: 'Groceries',
  is_expense: true,
  kind: 'expense',
  is_active: true,
  created_at: '2026-01-15T00:00:00',
}

const createdTag: Tag = { id: 801, name: 'Trip', color: '#2563eb', is_system: false, ...LONG_LIVED_TAG_FIELDS, created_at: '2026-01-15T00:00:00' }

const emptyPage = <T>(): PaginatedResponse<T> => ({ items: [], total: 0, has_more: false })
const noOccurrences: UpcomingOccurrences = { items: [], total: 0, auto_post_scheduled: true }

const due: DashboardDue = {
  today: '2026-01-15',
  payables: [],
  upcoming_this_month: [],
  card_charges: [],
  missed: [],
  card_statements_due: [],
  installment_review: [],
  installment_auto_post: [],
  autopay_due: [],
  auto_post_scheduled: true,
  linked_pending: [],
  upcoming_occurrences: noOccurrences,
  subscription_occurrences: noOccurrences,
  unposted: { items: [], total: 0, page: 1, page_size: 50, has_more: false },
}

/** Every call the five pages make, answered with typed data. One writable account, nothing else. */
const pageStubs = (): ApiRoute[] => [
  ...landingStubs().filter((r) => r.path !== '/accounts/'),
  apiRoute<PaginatedResponse<Account>>('GET', '/accounts/', { items: [checking], total: 1, has_more: false }),
  apiRoute<Category[]>('GET', '/categories/', []),
  apiRoute<PaginatedResponse<BudgetEntry>>('GET', '/budget-entries/', emptyPage<BudgetEntry>()),
  apiRoute<InstallmentPlans>('GET', '/budget-entries/installment-plans', {
    items: [],
    auto_post_scheduled: true,
    today: '2026-01-15',
  }),
  apiRoute<PaginatedResponse<Transaction>>('GET', '/transactions/', emptyPage<Transaction>()),
  apiRoute<DashboardDue>('GET', '/dashboard/due', due),
  apiRoute<{ items: CardCredit[] }>('GET', '/cards/credit', { items: [] }),
  apiRoute<HouseholdView[]>('GET', '/household/', []),
  apiRoute<ReceivedShare[]>('GET', '/shares/received', []),
  apiRoute<ReceivedHouseholdShare[]>('GET', '/shares/received/household', []),
  apiRoute<HouseholdShares>('GET', '/tags/household/shares', { tag_id: 1, shares: [] }),
  apiRoute<PaginatedResponse<Allocation>>('GET', '/allocations/', emptyPage<Allocation>()),
  apiRoute<Tag[]>('GET', '/tags/', []),
  apiRoute<{ items: DescriptionSuggestion[] }>('GET', '/transactions/description-suggestions', { items: [] }),
  apiRoute<FullTransaction>('POST', '/transactions/', created, 201),
  apiRoute<Account>('POST', '/accounts/', { ...checking, id: 12, name: 'New account' }, 201),
  apiRoute<FullBudgetEntry>('POST', '/budget-entries/', createdEntry, 201),
  apiRoute<Category>('POST', '/categories/', createdCategory, 201),
  apiRoute<Tag>('POST', '/tags/', createdTag, 201),
]

interface DialogCase {
  name: string
  route: string
  trigger: (page: Page) => Locator
  /** Controls that must be in the field probe, by label (aria-label, text, name or placeholder), so an omission cannot pass. */
  controls: string[]
  /** The fewest fields (inputs, selects, textareas and the buttons that act as fields) the probe must see. */
  minFields: number
  /** Fills the minimum valid values, then returns the primary action button. */
  fill: (overlay: Locator) => Promise<Locator>
  /** The create request the primary action sends. */
  request: { method: 'POST'; path: string }
}

const swatches = [
  'Colour #2563eb',
  'Colour #7c3aed',
  'Colour #16a34a',
  'Colour #f97316',
  'Colour #db2777',
  'Colour #0891b2',
  'Colour #ca8a04',
  'Colour #dc2626',
]

const transaction: DialogCase = {
  name: 'transaction',
  route: '/transactions',
  trigger: (p) => addButton(p),
  // Its Close is read with the actions.
  controls: [
    'More options',
    'Lunch, groceries, fare',
    // The account dropdown's trigger (STU-818), shown with no account chosen yet.
    'Choose an account',
    'Change',
    'Income',
    'Expense',
    'Transfer',
    '0.00',
  ],
  minFields: 12,
  fill: async (overlay) => {
    await overlay.locator('#transaction-description').fill('Tab bar probe')
    await chooseAccount(overlay, 'account_id', 'DT Checking')
    await overlay.locator('input[type="number"][placeholder="0.00"]').first().fill('120')
    return overlay.getByRole('button', { name: /^Save$/ })
  },
  request: { method: 'POST', path: '/transactions/' },
}

const otherDialogs: DialogCase[] = [
  {
    name: 'account',
    route: '/accounts',
    trigger: (p) => p.getByRole('button', { name: 'Add account', exact: true }),
    controls: ['Enter account name', 'Add a description for this account'],
    minFields: 8,
    fill: async (overlay) => {
      await overlay.getByPlaceholder('Enter account name').fill('New account')
      return overlay.getByRole('button', { name: 'Create account', exact: true })
    },
    request: { method: 'POST', path: '/accounts/' },
  },
  {
    name: 'recurring',
    route: '/allocations',
    trigger: (p) => p.getByRole('button', { name: 'Add recurring entry' }),
    controls: ['Close allocation modal', 'Expense', 'Income', 'Keep running', 'On date', 'After runs', 'Active'],
    minFields: 18,
    fill: async (overlay) => {
      await overlay.locator('input[type="text"]').first().fill('Rent')
      await chooseAccount(overlay, 'account_id', 'DT Checking')
      await overlay.locator('input[type="number"]').first().fill('100')
      return overlay.getByRole('button', { name: 'Save recurring entry', exact: true })
    },
    request: { method: 'POST', path: '/budget-entries/' },
  },
  {
    name: 'category',
    route: '/settings',
    trigger: (p) => p.getByRole('button', { name: 'Add category', exact: true }),
    controls: swatches,
    minFields: 12,
    fill: async (overlay) => {
      await overlay.locator('input[type="text"]').first().fill('Groceries')
      return overlay.getByRole('button', { name: 'Create', exact: true })
    },
    request: { method: 'POST', path: '/categories/' },
  },
  {
    name: 'tag',
    route: '/settings',
    trigger: (p) => p.getByRole('button', { name: 'Add tag', exact: true }),
    controls: [...swatches, 'Custom colour'],
    minFields: 10,
    fill: async (overlay) => {
      await overlay.locator('input[type="text"]').first().fill('Trip')
      return overlay.getByRole('button', { name: 'Create', exact: true })
    },
    request: { method: 'POST', path: '/tags/' },
  },
]

const OVERLAY = '.fixed.inset-0.overflow-y-auto.bg-scrim\\/60'

async function start(page: Page): Promise<ApiMock> {
  await signedIn(page, user)
  return mockApi(page, pageStubs())
}

async function openDialog(page: Page, dialog: DialogCase): Promise<Locator> {
  await page.goto(dialog.route)
  const trigger = dialog.trigger(page)
  await expect(trigger).toBeVisible()
  await trigger.click()
  const overlay = page.locator(OVERLAY).last()
  await expect(overlay).toBeVisible()
  await expect(overlay.locator(`input, ${FIELD}, textarea`).first()).toBeVisible()
  // A sheet is still on its way up.
  await endMoves(page)
  return overlay
}

interface Probe {
  fieldCount: number
  actionCount: number
  /** A field whose centre, once scrolled into view, is under something other than the field. */
  coveredFields: string[]
  /** The label of every field the probe scrolled to. */
  fieldLabels: string[]
  /** An action button, at the end of the scroll, whose centre or inset corner hits something else. */
  coveredActions: string[]
}

/** Runs in the page. Scrolls every field into view, then the overlay to its end, and samples with elementFromPoint. */
function probeOverlay(overlayEl: Element, field: string): Promise<Probe> {
  const frames = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
  const label = (el: Element): string =>
    (el.getAttribute('aria-label') || el.textContent || el.getAttribute('name') || el.getAttribute('placeholder') || el.tagName)
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 60)
  const visible = (el: Element): boolean => {
    const r = el.getBoundingClientRect()
    return r.width >= 8 && r.height >= 8 && getComputedStyle(el).visibility !== 'hidden'
  }
  const isAction = (el: Element): boolean =>
    el.tagName === 'BUTTON' && (el.getAttribute('type') === 'submit' || /^(cancel|close)$/i.test(label(el)))
  // Inputs, selects and textareas, and the buttons the app uses as fields (pickers, type controls, toggles, swatches).
  const fieldsOf = (): Element[] =>
    [...overlayEl.querySelectorAll(`input:not([type="hidden"]), ${field}, textarea, button`)].filter(
      (el) => visible(el) && !isAction(el),
    )
  const actionsOf = (): HTMLButtonElement[] =>
    [...overlayEl.querySelectorAll<HTMLButtonElement>('button')].filter((el) => visible(el) && isAction(el))
  const hit = (el: Element, x: number, y: number): boolean => {
    const top = document.elementFromPoint(x, y)
    return top !== null && el.contains(top)
  }
  return (async () => {
    const coveredFields: string[] = []
    const fields = fieldsOf()
    for (const el of fields) {
      el.scrollIntoView({ block: 'center', behavior: 'instant' })
      await frames()
      // A switch's checkbox is out of sight: its label is what is pressed.
      const target = el.closest('.switch') ?? el
      const r = target.getBoundingClientRect()
      if (!hit(target, r.left + r.width / 2, r.top + r.height / 2)) coveredFields.push(label(el))
    }
    overlayEl.scrollTo({ top: overlayEl.scrollHeight, behavior: 'instant' })
    await frames()
    const coveredActions: string[] = []
    const actions = actionsOf()
    for (const el of actions) {
      const r = el.getBoundingClientRect()
      const inset = 4
      const samples: Array<[string, number, number]> = [
        ['centre', r.left + r.width / 2, r.top + r.height / 2],
        ['top-left', r.left + inset, r.top + inset],
        ['top-right', r.right - inset, r.top + inset],
        ['bottom-left', r.left + inset, r.bottom - inset],
        ['bottom-right', r.right - inset, r.bottom - inset],
      ]
      for (const [where, x, y] of samples) if (!hit(el, x, y)) coveredActions.push(`${label(el)} ${where}`)
    }
    return { fieldCount: fields.length, actionCount: actions.length, coveredFields, fieldLabels: fields.map(label), coveredActions }
  })()
}

/**
 * Whether the dialog is drawn over the bar. The page behind an open dialog is `inert`, which a hit test looks straight
 * through, so the probe above can't see a bar drawn on top: this asks with `inert` off for a moment.
 */
const drawnOverBar = (overlay: Locator): Promise<boolean> =>
  overlay.evaluate((el) => {
    const bar = document.querySelector('nav.safe-area-bottom')?.getBoundingClientRect()
    if (!bar || bar.height === 0) return false
    const inert = [...document.querySelectorAll('[inert]')]
    inert.forEach((node) => node.removeAttribute('inert'))
    const top = document.elementFromPoint(bar.left + bar.width / 2, bar.top + bar.height / 2)
    inert.forEach((node) => node.setAttribute('inert', ''))
    return top !== null && el.contains(top)
  })

/** Controls the dialog must have that the probe did not see. */
const missingControls = (probe: Probe, dialog: DialogCase): string[] =>
  dialog.controls.filter((name) => !probe.fieldLabels.includes(name))

/** Captures the viewport only, for evidence about a fixed layer, and checks the PNG and the screenshot call. */
async function savedViewport(page: Page, calls: ScreenshotCall[], name: string): Promise<void> {
  const file = await shot(page, name, { fullPage: false })
  expect(fs.existsSync(file)).toBe(true)
  await expectViewportShot(page, calls, file)
}

test.describe('dialogs and the phone tab bar', () => {
  test('phone dialog actions are clear of the tab bar', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'phone', 'AC1 is asserted at the 390px phone project')
    const calls = spyScreenshots(page)
    const api = await start(page)
    const overlay = await openDialog(page, transaction)

    await openMore(overlay)
    const probe = await overlay.evaluate(probeOverlay, FIELD)
    expect.soft(probe.fieldCount, 'fields found').toBeGreaterThanOrEqual(transaction.minFields)
    expect.soft(probe.actionCount, 'action buttons found').toBeGreaterThanOrEqual(3)
    expect.soft(missingControls(probe, transaction), 'controls the probe did not scroll to').toEqual([])
    expect(probe.coveredFields, 'fields under something else once scrolled into view').toEqual([])
    expect(probe.coveredActions, 'action button points that miss the button').toEqual([])
    await savedViewport(page, calls, 'transaction-end-of-scroll')

    await (await transaction.fill(overlay)).click()
    await expect.poll(() => api.count('POST', '/transactions/')).toBe(1)
    // Post-submit evidence stays a full-page capture.
    const savedFile = await shot(page, 'transaction-saved')
    expect(fs.existsSync(savedFile)).toBe(true)
    expectFullPageCall(calls, savedFile)
  })

  test('phone all dialogs are clear of the tab bar', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'phone', 'AC2 is asserted at the 390px phone project')
    const calls = spyScreenshots(page)
    const api = await start(page)
    const covered: Record<string, string[]> = {}
    const missing: Record<string, string[]> = {}
    const short: Record<string, number> = {}
    const posts: Record<string, number> = {}
    for (const dialog of otherDialogs) {
      const overlay = await openDialog(page, dialog)
      expect(await drawnOverBar(overlay), `${dialog.name} is drawn over the bar`).toBe(true)
      const probe = await overlay.evaluate(probeOverlay, FIELD)
      covered[dialog.name] = [...probe.coveredFields, ...probe.coveredActions]
      missing[dialog.name] = missingControls(probe, dialog)
      short[dialog.name] = probe.fieldCount >= dialog.minFields && probe.actionCount >= 2 ? 0 : probe.fieldCount
      await savedViewport(page, calls, `${dialog.name}-end-of-scroll`)
      await (await dialog.fill(overlay)).click()
      await expect.poll(() => api.count(dialog.request.method, dialog.request.path)).toBe(1)
      posts[dialog.name] = api.count(dialog.request.method, dialog.request.path)
    }
    const names = otherDialogs.map((d) => d.name)
    const none = Object.fromEntries(names.map((n) => [n, [] as string[]]))
    expect(covered, 'fields and action points covered, by dialog').toEqual(none)
    expect(missing, 'controls the probe did not scroll to, by dialog').toEqual(none)
    expect(short, 'dialogs with fewer fields or actions than expected').toEqual(Object.fromEntries(names.map((n) => [n, 0])))
    expect(posts, 'create requests sent by the primary action, by dialog').toEqual(Object.fromEntries(names.map((n) => [n, 1])))
  })

  test('tab bar shows with no dialog open', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'phone', 'AC3 is asserted at the 390px phone project')
    const calls = spyScreenshots(page)
    await start(page)
    await page.goto('/transactions')
    const bar = page.locator('nav.fixed.bottom-0')
    await expect(bar).toBeVisible()
    await expect(page.locator(OVERLAY)).toHaveCount(0)

    const geometry = await bar.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return { bottom: r.bottom, viewport: window.innerHeight, centreInBar: top !== null && el.contains(top) }
    })
    expect(geometry.viewport).toBe(844)
    // The safe-area inset is 0 in Chromium, so the bar's bottom edge is the viewport's.
    expect(Math.abs(geometry.bottom - geometry.viewport)).toBeLessThanOrEqual(1)
    expect(geometry.centreInBar, 'the element at the tab bar centre is inside the tab bar').toBe(true)
    await savedViewport(page, calls, 'tab-bar')
  })

  test('desktop has no tab bar over dialogs', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'AC4 is asserted at the 1440px desktop project')
    const calls = spyScreenshots(page)
    await start(page)
    const overlay = await openDialog(page, transaction)
    await expect(page.locator('nav.fixed.bottom-0')).toBeHidden()

    const buttons = overlay.locator('button[type="submit"], button[aria-label="Close"]')
    const count = await buttons.count()
    expect(count).toBeGreaterThanOrEqual(3)
    expect(page.viewportSize()).toEqual({ width: 1440, height: 900 })
    for (let i = 0; i < count; i++) {
      const button = buttons.nth(i)
      await button.scrollIntoViewIfNeeded()
      await expect(button).toBeVisible()
      const box = await button.boundingBox()
      expect(box).not.toBeNull()
      const { x, y, width, height } = box ?? { x: -1, y: -1, width: 0, height: 0 }
      expect(x, 'left edge inside the viewport').toBeGreaterThanOrEqual(0)
      expect(y, 'top edge inside the viewport').toBeGreaterThanOrEqual(0)
      expect(x + width, 'right edge inside the viewport').toBeLessThanOrEqual(1440)
      expect(y + height, 'bottom edge inside the viewport').toBeLessThanOrEqual(900)
      // Centre and the four corners, inset 4px (inside the 12px curve), must hit the button or something inside it.
      const misses = await button.evaluate((el) => {
        const r = el.getBoundingClientRect()
        const inset = 4
        const samples: Array<[string, number, number]> = [
          ['centre', r.left + r.width / 2, r.top + r.height / 2],
          ['top-left', r.left + inset, r.top + inset],
          ['top-right', r.right - inset, r.top + inset],
          ['bottom-left', r.left + inset, r.bottom - inset],
          ['bottom-right', r.right - inset, r.bottom - inset],
        ]
        return samples.filter(([, px, py]) => !el.contains(document.elementFromPoint(px, py))).map(([where]) => where)
      })
      expect(misses, `points of button ${i} that miss it`).toEqual([])
      await button.click({ trial: true })
    }
    await savedViewport(page, calls, 'transaction')
  })
})

// STU-989 AC11: a pop-up moved to the shared dialog keeps where its controls are and what it sends. Both were recorded
// at 2ade730c, before any had moved: `DIALOG_RECORD=1`, one worker, with this file and its support files copied there.
// STU-1003 re-recorded the phone entries whose controls it makes 44px on a touch screen; no recorded request changed.
// STU-990 did so for the transaction form on a phone, whose Mark as posted is 44px tall too.
// STU-996 did so for the whole of that form, which has a new order in a panel at the edge. It sends what it sent.
// And for "transaction actions", the details of an entry, whose buttons have a fixed place under its pairs.
// The due list's details and a wishlist item's view were recorded as STU-993 made them, and so was an allocation's,
// which is only a savings goal's now. STU-992 added its window, and STU-1019 the one with the tag filter.
// STU-1020 did so for "mark paid", which has a field for the amount of a fixed bill now. It sends what it sent.
// STU-998 re-recorded every phone entry but the question's: a window is at the bottom there, and each has its button to
// close at the top. No recorded request changed.
const MOVED = fileURLToPath(new URL('./dialog-moved.baseline.json', import.meta.url))
const RECORD = process.env.DIALOG_RECORD === '1'
/** How far a control may be from where it was, in px. The envelope history gains the 1px border every other pop-up has. */
const movedTolerance = (name: string): number => (name === 'envelope history' ? 2 : 1)

/** What each pop-up is asked to do, for the ones that send something. */
const ACTIONS: Record<string, (panel: Locator) => Promise<void>> = {
  question: (panel) => panel.getByTestId('confirm-dialog-confirm').click(),
  'quick balances': (panel) => panel.getByTestId('quick-balances-save').click(),
  'closing day': (panel) => panel.getByTestId('close-day-confirm').click(),
  'statement dates': async (panel) => {
    await panel.getByTestId('statement-dates-close').fill('2026-02-21')
    await panel.getByTestId('statement-dates-confirm').click()
  },
  'card payment': async (panel) => {
    await panel.getByTestId('card-pay-amount').fill('750')
    await panel.getByTestId('card-pay-submit').click()
  },
  'mark paid': async (panel) => {
    await endDoublePress(panel.page())
    await panel.locator('[data-testid="mark-paid-submit"]').click()
  },
  'change date': async (panel) => {
    await panel.getByTestId('force-date-input').fill('2026-03-18')
    await panel.getByTestId('force-date-save').click()
  },
  'installment review': (panel) => panel.getByTestId('installment-review-submit').click(),
  'share account': async (panel) => {
    await panel.getByTestId('share-email').fill('lia@example.com')
    // Pressed from script: at the recorded version the account's actions covered this pop-up.
    await panel.getByTestId('share-lookup').dispatchEvent('click')
    await panel.getByTestId('share-submit').dispatchEvent('click')
  },
  'transaction form': async (panel) => {
    await descriptionBox(panel).fill('Pet food')
    await chooseAccount(panel, 'account_id', 'BPI Payroll')
    await panel.getByPlaceholder('0.00').first().fill('120')
    await panel.getByRole('button', { name: 'Save', exact: true }).click()
  },
  'recurring entry form': async (panel) => {
    await panel.locator('input[type="text"]').first().fill('Water delivery')
    await chooseAccount(panel, 'account_id', 'BPI Payroll')
    await panel.locator('input[type="number"]').first().fill('350')
    await panel.getByRole('button', { name: 'Save recurring entry', exact: true }).click()
  },
  'account form': async (panel) => {
    await panel.getByPlaceholder('Enter account name').fill('Maya savings')
    await chooseIn(panel.locator('#account-form-type'), 'savings')
    await panel.getByRole('button', { name: 'Create account', exact: true }).click()
  },
  'allocation form': async (panel) => {
    await panel.locator('input[type="text"]').first().fill('Pet care')
    await panel.getByRole('button', { name: 'Dining out', exact: true }).click()
    await panel.locator('[data-field="target_amount"]').fill('3000')
    await panel.getByRole('button', { name: 'Create budget envelope', exact: true }).click()
  },
  'tag form': async (panel) => {
    await panel.locator('input[type="text"]').first().fill('Pet care')
    await panel.getByRole('button', { name: 'Create', exact: true }).click()
  },
  'category form': async (panel) => {
    await panel.locator('input[type="text"]').first().fill('Pet care')
    await chooseIn(fieldsIn(panel), 'income')
    await panel.getByRole('button', { name: 'Create', exact: true }).click()
  },
  'wishlist item form': async (panel) => {
    await panel.getByPlaceholder('What are you saving for?').fill('Standing desk')
    await panel.locator('input[type="number"]').first().fill('12000')
    await panel.getByRole('button', { name: 'Add', exact: true }).click()
  },
  'wishlist item': (panel) => panel.getByTestId('wishlist-details-actions').getByRole('button', { name: 'Mark purchased', exact: true }).click(),
  'transaction actions': (panel) => pressAtOnce(panel.getByRole('button', { name: 'Mark as not posted', exact: true })),
  'statement minimum': async (panel) => {
    await panel.getByTestId('card-minimum-input').fill('500')
    await panel.getByTestId('card-minimum-save').click()
  },
  'loan payment': async (panel) => {
    await chooseAccount(panel, 'from_account_id', 'BPI Payroll')
    await panel.getByTestId('loan-payment-save').click()
  },
  'allocation actions': (panel) => panel.getByRole('button', { name: 'Pause allocation', exact: true }).click(),
  'usual spending': async (panel) => {
    await panel.getByRole('button', { name: /^Leave out Dining out/ }).click()
    await panel.getByRole('button', { name: 'Use this', exact: true }).click()
  },
}

/** A control: its name, then its left, top, width and height on the screen. */
type Box = [name: string, left: number, top: number, width: number, height: number]
interface Moved {
  boxes: Box[]
  sent: string[]
}

const boxesOf = (panel: Locator): Promise<Box[]> =>
  panel.evaluate((root, field) =>
    [root, ...root.querySelectorAll(`h2, button, a, input, ${field}, textarea`)]
      .filter((el) => (el as HTMLElement).offsetParent !== null)
      .map((el): Box => {
        // A switch is seen and pressed as the track around its checkbox.
        const box = (el.matches('input[role="switch"]') ? el.closest('label') ?? el : el).getBoundingClientRect()
        // The name that only a screen reader has: a list's is in a label of its own.
        const labelId = el.getAttribute('aria-labelledby')?.split(' ')[0]
        const unseen = root.querySelector(`[data-select-label="unseen"][for="${el.id}"], [data-select-label="unseen"][id="${labelId}"]`)?.textContent
        const name = el === root ? 'the pop-up' : el.getAttribute('aria-label') ?? unseen ?? (el.matches(field) ? 'SELECT' : el.matches('input, textarea') ? el.tagName : (el.textContent ?? '').trim())
        return [name, Math.round(box.left), Math.round(box.top), Math.round(box.width), Math.round(box.height)]
      }),
    FIELD,
  )

test.describe('migrated dialogs keep their requests and layout', () => {
  test.use({ locale: 'en-US', timezoneId: 'Asia/Manila' })
  for (const d of DIALOGS) {
    test(`migrated dialogs keep their requests and layout: ${d.name}`, async ({ page }, info) => {
      await d.ready(page)
      const panel = await openCase(page, d)
      await page.mouse.move(0, 0)
      // Read once it has stopped changing: what it reads may still be on its way.
      let boxes = await boxesOf(panel)
      await expect
        .poll(async () => {
          const before = JSON.stringify(boxes)
          await page.waitForTimeout(400)
          boxes = await boxesOf(panel)
          return JSON.stringify(boxes) === before
        })
        .toBe(true)
      const sent: string[] = []
      page.on('request', (request) => {
        const { pathname, search } = new URL(request.url())
        if (pathname.startsWith('/api/v1/') && request.method() !== 'GET') sent.push(`${request.method()} ${pathname}${search} ${request.postData() ?? ''}`)
      })
      const act = ACTIONS[d.name]
      if (act) {
        await act(panel)
        await expect.poll(() => sent.length, 'it sends something').toBeGreaterThan(0)
        await page.waitForTimeout(500)
        await page.waitForLoadState('networkidle')
      }
      const all = fs.existsSync(MOVED) ? (JSON.parse(fs.readFileSync(MOVED, 'utf8')) as Record<string, Moved>) : {}
      const key = `${info.project.name} | ${d.name}`
      if (RECORD) {
        all[key] = { boxes, sent }
        fs.writeFileSync(MOVED, `${JSON.stringify(all, null, 1)}\n`)
        return
      }
      const was = all[key]
      expect(sent, 'the same requests, in the same order').toEqual(was.sent)
      expect(boxes.map(([name]) => name), 'the same controls').toEqual(was.boxes.map(([name]) => name))
      const moved = boxes.filter((box, i) => was.boxes[i].some((value, j) => typeof value === 'number' && Math.abs(value - Number(box[j])) > movedTolerance(d.name)))
      expect(moved, 'controls that moved or changed size').toEqual([])
    })
  }
})
