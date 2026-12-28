// STU-678: one Button component. Every action is a `Button` (or a link styled with `buttonClass`) in one of four
// variants from docs/design-system.md: primary (the spine fill), secondary (a line-strong outline), quiet (text only)
// and danger (the red-pencil outline). Row actions are secondary or quiet, no hand-rolled fill remains, and the
// migration keeps every control's label, icons, height and behaviour. The API is faked in the browser with the shared
// household fixture; there is no backend.
//
// The layout and behaviour baseline (`button.baseline.json`) is recorded once, on the PR base, before the buttons
// change: `BUTTON_RECORD=1 pnpm exec playwright test button -g "preserves surrounding" --workers=1`. A recording run
// only writes the baseline; it asserts nothing about the buttons.
//
// `button-boxes.baseline.json` holds where every control on those surfaces sat, and how wide it was, at 2ade730c. It is
// recorded with this spec on that commit (Settings again for STU-1032, whose rows changed): `BUTTON_RECORD_BOXES=1 pnpm exec playwright test button -g "positions and
// widths" --workers=1`.
//
// STU-687 reorders the Transactions page (a collapsed Due banner, one filter toolbar), so the entries for the surfaces
// on /transactions were re-recorded at that change: only the page's visible button list and text moved; every
// recorded request, dialog and row effect stayed the same.
//
// STU-1003 re-recorded only the boxes it moves on purpose: the close buttons and colour swatches at 44px on a touch screen,
// the controls those push along, and Transactions' controls below its "Updating..." line, which moved to the card's top.
// STU-990 did so for the entry form on a phone, where Mark as posted is 44px tall: what is below it moves by 24px.
//
// STU-995 gives an account's page its actions, so the panel over the Accounts list has no entries any more. What it moves
// was re-recorded: a card on that list is one link and has no "Transactions" of its own, sharing and a loan's payment open
// over the account's page, and on a phone the account form's Spending wallet line is 44px tall. Its list then became rows in
// groups with the Mine and Household switch, so Accounts and a Household were re-recorded once more.
//
// STU-993 moved the due list to Plans, so the entries for both pages and for the dialogs the list opens were recorded
// again: the list's controls went from one page to the other as they were, a line that says so took their place, and
// Mark paid shows and sends the date and amount it confirms. Budgets and Savings were recorded again too: a budget's card
// opens in place, so the actions dialog here is a goal's, over the numbered list.
//
// STU-997 puts Due next on Home in place of its payables, under the lead: Home, what sits below its rows, and the details
// a row opens ('due-details', once 'payable-detail') were recorded again. So was the recurring entry form on a phone, whose
// pickers became 44px tall.
// Next 60 days then took the place of the cash-flow timeline, with a link to Forecast for its Details, so Home was recorded
// once more. Last came its other parts: Quick balances is edited in a window of its own, whose two surfaces were recorded again
// for it, Budgets has a link to them all, and the parts stand two by two on a wide screen.
//
// STU-996 rebuilt Activity's page, so its own entries were recorded again: the page, and the Spending breakdown window. The
// dialogs that open over the page kept theirs. What their buttons do was recorded again only for the page behind them: its
// buttons, its rows and its days, and the read of the bills after a save. What they send stayed the same.
// Its entry form then got a new order, a panel at the edge and two buttons that stay in view, so the two entries for the form
// and the press that opens it for a change were recorded again. Its saves send what they sent.
// The details of an entry ('transaction-actions') are named after it and have their buttons in a place of their own under the
// pairs, so they were recorded again with what a press leaves open. What each button sends is as it was.
//
// STU-998 gives every window on a phone a button to close at its top, so there the tag's and the category's forms, and what
// opens those, a loan's payment and Filters, were recorded again: each has one "Close" more, and nothing else is different.
// Where the controls of every window on a phone stand was recorded again too: they are at the bottom of the screen there.
//
// STU-1020 pays a fixed bill in one press, so what Mark paid does on Home, Plans and in the details was recorded again: where
// everything is certain it reads the bill and sends what the form sent. The form has a field for the amount now, so its
// entries were too.
//
// STU-1019 puts a Filters button in place of the tag dropdown on Home, Accounts, Forecast and Plans' Recurring tab, so the
// entries for those pages, and for what their buttons open over them, were recorded again. What each button sends is as it was.
// On a phone that window has a "Close" too (STU-998), so what the button opens there was recorded with it.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import type { Locator, Page, Request } from '@playwright/test'
import type { Account, Category, EntryOccurrences, QuickBalances, Tag, WishlistItem } from '@tally-trace/shared'
import { goalRow } from './support/budgets'
import { chooseAction, openFromList } from './support/accountPage'
import { accountTrigger, chooseAccount } from './support/accountSelect'
import { addButton, endMoves } from './support/add'
import { addRoutes, apiRoute, mockApi } from './support/mockApi'
import type { ApiMock, ApiRoute } from './support/mockApi'
import { shot } from './support/shot'
import { endDoublePress } from './support/press'
import { chooseFromRow, entryRow, expandDue, filterDue, onPhone, openDetails } from './support/transactions'
import { openWish, purchase, wishRows } from './support/wishlist'
import {
  accountSharesRoute,
  createAccountRoute,
  createdAccount,
  household,
  householdCreateRoutes,
  REVIEW_PLAN_ID,
  householdDialogRoutes,
  householdRoutes,
  householdSaveRoutes,
  householdViewRoutes,
  householdWishlist,
  householdWishlistRoutes,
  housingLoan,
  loanScheduleRoute,
  WISHLIST_PAY_FROM_OPTIONS,
  installmentReviewRoutes,
  mockHousehold,
  newAccountInput,
  savedAllocation,
  savedEntry,
  savedTransaction,
  sharedWithMatch,
  withInstallmentReview,
  withLoan,
  LONG_LIVED_TAG_FIELDS,
} from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { WISHLIST_WORDING } from './support/fixtures/wishlistPlan'
import { withoutAnimationsCard } from './support/animationsSetting'
import { avatarButton } from './support/avatarMenu'
import { descriptionBox, openMore } from './support/entryForm'
import { FIELD, NEW_WORDS, leadRowFirst } from './support/select'
import { discard } from './support/unsaved'
import { menuChoice, moreButton } from './support/settingsMenus'

// This spec lives in <repo>/frontend/e2e.
const FRONTEND = fileURLToPath(new URL('..', import.meta.url))
const SRC = path.join(FRONTEND, 'src')
const BASELINE = fileURLToPath(new URL('./button.baseline.json', import.meta.url))
const RECORD = process.env.BUTTON_RECORD === '1'
/** Where each control sat and how wide it was at 2ade730c, before the shared parts came from the library (STU-989). */
const BOXES = fileURLToPath(new URL('./button-boxes.baseline.json', import.meta.url))
const RECORD_BOXES = process.env.BUTTON_RECORD_BOXES === '1'

// The baseline holds clock-derived values, such as a new recurring entry's default start (a `datetime-local` field),
// so every page runs in the time zone the baseline was recorded in, whatever the host's own zone is.
test.use({ timezoneId: 'Asia/Manila' })

/** docs/design-system.md, light: spine `accent` #22483A, `on-accent` #F2F5F0, `line-strong` #748870, `ink` #16241C, red pencil `danger` #AE2A20. */
const ACCENT = 'rgb(34, 72, 58)'
const ON_ACCENT = 'rgb(242, 245, 240)'
const LINE_STRONG = 'rgb(116, 136, 112)'
const INK = 'rgb(22, 36, 28)'
const DANGER = 'rgb(174, 42, 32)'
/** The old green action fill (`ok`, #2A6440) that AC2 bans on actions. */
const OLD_GREEN = 'rgb(42, 100, 64)'
const TRANSPARENT = 'rgba(0, 0, 0, 0)'
/** The page-header primary's desktop limit (AC6): at most 260px wide. */
const HEADER_MAX_PX = 260
/**
 * The Allocations tab bar's helper line, which STU-686 removed (its AC6). The baseline was recorded before that and
 * still holds it, so the layout check drops it from the base text; everything else must match as recorded.
 */
const REMOVED_ALLOCATIONS_HELP = 'Switch tabs to view recurring subscriptions, monthly budgets, savings envelopes, or your wishlist.'

/**
 * What STU-780 added to the wishlist, which the baseline (recorded before it) lacks. A wishlist surface is compared with
 * the baseline minus exactly these, each matched whole:
 * - each item's budget badge text;
 * - the add dialog's new text, as `textOf` joins it (no separators): "Pay from", "No account", every account option,
 *   "Payment", "Full" and "Installments";
 * - the dialog's two segment buttons and its `select-one:0` field (Add wishlist item and Edit only);
 * - the reads that follow a click: each item's `GET /wishlist/<id>/outlook`, and after marking an item purchased
 *   (which invalidates the account, recurring-entry and card-credit tags) the accounts list, recurring-entry list and
 *   card-credit reads the Allocations page makes, spelled out below;
 * - the three payment fields every save now sends.
 */
const WISHLIST_BADGE = 'Fits your monthly budget'
const WISHLIST_PAYMENT_TEXT = ['Pay from', 'No account', ...WISHLIST_PAY_FROM_OPTIONS, 'Payment', 'Full', 'Installments'].join('')
const WISHLIST_SEGMENTS = new Set(['Full', 'Installments', ...WISHLIST_WORDING.levelButtons])
const WISHLIST_NEW_READS = new Set(['GET /accounts/?is_active=true&limit=100', 'GET /budget-entries/?entry_type=expense&limit=100', 'GET /cards/credit'])
const WISHLIST_OUTLOOK_READ = /^GET \/wishlist\/\d+\/outlook$/
const WISHLIST_PAYMENT_FIELDS = ',"account_id":null,"payment_plan":"full","installment_months":null'
/**
 * STU-791's wording on a wishlist surface, put back to the recorded text (`textOf` joins elements with no separator, so
 * the sentences keep their own spaces): the new header line and priority choice become the old ones, and the note goes.
 */
const PRIORITY_NOW = ['Priority', 'Critical', 'An urgent need. It comes before your savings.', 'A want', 'Saved for after your savings, in this order.', 'High', 'Medium', 'Low'].join('')
const PRIORITY_OLD = 'Prioritycriticalhighmediumlow'
const wishlistBaselineText = (text: string): string =>
  text
    .replaceAll(WISHLIST_BADGE, '')
    .replace(WISHLIST_PAYMENT_TEXT, '')
    .replace(WISHLIST_WORDING.header.now, WISHLIST_WORDING.header.old)
    .replace(WISHLIST_WORDING.purchaseNote, '')
    .replace(PRIORITY_NOW, PRIORITY_OLD)
/** The form's priority was a select (`select-one:<level>`) and is now two radios; the recorded field is dropped, and the radios are. */
const PRIORITY_SELECT = /^select-one:(critical|high|medium|low)$/
const isWishlist = (key: string): boolean => key.includes('wishlist')
/** `opensForm`: the click opened the wishlist form (Add wishlist item, Edit), whose fields gain "Pay from"; other dialogs keep theirs. */
const withoutWishlistAdditions = (effect: Effect, opensForm: boolean): Effect => ({
  ...effect,
  requests: effect.requests.filter((r) => !WISHLIST_NEW_READS.has(r) && !WISHLIST_OUTLOOK_READ.test(r)).map((r) => r.replace(WISHLIST_PAYMENT_FIELDS, '')),
  buttons: opensForm ? effect.buttons.filter((b) => !WISHLIST_SEGMENTS.has(b)) : effect.buttons,
  fields: opensForm ? effect.fields.filter((f) => f !== 'select-one:0' && !f.startsWith('radio:')) : effect.fields,
  rows: effect.rows.map((r) => r.replace(WISHLIST_BADGE, '')),
})

/**
 * What STU-903 added to Settings' tags, which the baseline (recorded before it) lacks. A settings surface is compared
 * with the baseline minus exactly these, each matched whole:
 * - each row's kind badge: "Long-lived · system" stands where Household's "System" was, and "Long-lived" is new on a
 *   long-lived tag (the badge text `textOf` joins with no separators);
 * - the tag form's Kind group (its label and its "Long-lived" and "Temporary" segment buttons). Household's form has
 *   no Kind control, and the Archive group appears only for a temporary tag, so nothing else changes.
 * A long-lived row gains no control, and the request bodies stay as recorded.
 */
const TAG_KIND_GROUP_TEXT = 'KindLong-livedTemporary'
const TAG_KIND_BUTTONS = new Set(['Long-lived', 'Temporary'])
const isSettings = (key: string): boolean => key.startsWith('settings')
/**
 * STU-1032: a Settings row's buttons moved into its "More" menu. The recording's Edit and Delete of each row are left out,
 * and so is each row's "More", so everything else on the surface is still compared. temporary-tags-settings, words and
 * the dialog specs cover what the rows' choices do.
 */
const ROW_ACTION = /^(Edit|Delete|(Edit|Recolour|Delete) tag .+|More for .+)$/
const rowTextless = (text: string): string => text.replaceAll('RecolourDelete', '').replaceAll('EditDelete', '')
/**
 * STU-904: each Settings tag row gains a Summary link (a link styled as a quiet button), absent from the baseline. It is
 * left out of the controls and the text, and nothing else on the surface changes.
 */
const TAG_SUMMARY_LINK = /^Summary( for tag .+)?$/
const tagBaselineText = (text: string): string =>
  text.replace(TAG_KIND_GROUP_TEXT, '').replaceAll('Long-lived \u00B7 system', 'System').replaceAll('Long-lived', '').replaceAll('Summary', '')
/** The Kind segment buttons are gone from a settings surface's controls, so its accessible names match the recorded ones. */
const withoutTagKindButtons = (names: string[]): string[] => names.filter((n) => !TAG_KIND_BUTTONS.has(n) && !TAG_SUMMARY_LINK.test(n) && !ROW_ACTION.test(n))
const withoutTagKindAdditions = (effect: Effect): Effect => ({
  ...effect,
  buttons: withoutTagKindButtons(effect.buttons),
  rows: effect.rows.map((row) => rowTextless(tagBaselineText(row))),
})

/** Selection controls, owned by STU-679: AC2 skips them and AC6 checks they are untouched. */
const SELECTION = '[role="tab"], [aria-pressed], [aria-current], [role="switch"]'
/**
 * Every open dialog: the page modals (the shared `fixed inset-0 overflow-y-auto` overlay) and the component dialogs'
 * panels inside theirs. The last one in the document is on top.
 */
const DIALOG = '.fixed.inset-0.overflow-y-auto, [role="dialog"], [role="alertdialog"]'

/** A viewport screenshot (a full-page one draws a fixed layer at the scroll offset), saved like `shot()`. */
async function viewportShot(page: Page, name: string): Promise<string> {
  const info = test.info()
  const spec = path.basename(info.file).replace(/\.spec\.ts$/, '')
  const file = path.join(info.project.outputDir, 'screens', `${spec}-${name}-${info.project.name}.png`)
  await page.screenshot({ path: file, animations: 'disabled' })
  return file
}

/** Waits for transitions to finish, so a colour is read at rest rather than mid-change. */
const transitionsDone = (page: Page): Promise<unknown> =>
  page.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished)))

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle')
  // A pointer left on a control would show its hover colour; park it in the corner.
  await page.mouse.move(0, 0)
  await transitionsDone(page)
  // A sheet or the entry form on its way in.
  await endMoves(page)
}

const style = (el: Locator, prop: string): Promise<string> => el.evaluate((e, p) => getComputedStyle(e).getPropertyValue(p), prop)

/** The one transaction the action dialog tests open: a posted GCash ride. */
const ROW_TRANSACTION = 'Grab to Makati'
const rowTransactionId = (): number => {
  const t = household.transactions.find((x) => x.view !== 'limited' && x.description === ROW_TRANSACTION)
  if (!t) throw new Error(`no "${ROW_TRANSACTION}" in the fixture`)
  return t.id
}

/** Extra routes the dialogs' lookups and saves need, answered with typed fixture data. */
const extraRoutes = (data: HouseholdData): ApiRoute[] => [
  ...householdCreateRoutes(data),
  ...householdDialogRoutes(data),
  ...householdSaveRoutes(data),
  ...householdWishlistRoutes(),
  ...installmentReviewRoutes(),
  // The in-app Confirm's Delete sends the delete.
  apiRoute<Record<string, never>>('DELETE', `/transactions/${rowTransactionId()}`, {}),
]

async function openPage(page: Page, route: string, heading: string, extra: ApiRoute[] = [], data: HouseholdData = household): Promise<ApiMock> {
  const api = await mockHousehold(page, data)
  await mockApi(page, [...extraRoutes(data), ...extra])
  await page.goto(route)
  // The dev server compiles a route's chunk on its first visit; under a full parallel run that can pass 5s.
  await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible({ timeout: 15_000 })
  if (route === '/settings') await withoutAnimationsCard(page)
  await settle(page)
  return api
}

const dialogOf = (page: Page): Locator => page.locator(DIALOG).last()

async function openDialog(
  page: Page,
  route: string,
  heading: string,
  trigger: (page: Page) => Locator | Promise<Locator>,
  title: string | RegExp,
  extra: ApiRoute[] = [],
  data?: HouseholdData,
): Promise<ApiMock> {
  const api = await openPage(page, route, heading, extra, data)
  // Tracked from before the click, so a lookup the dialog starts as it opens is counted until it finishes.
  const requests = trackRequests(page)
  try {
    await (await trigger(page)).click()
    await expect(dialogOf(page).getByRole('heading', { name: title }).first()).toBeVisible()
    await untilStill(page, requests)
  } finally {
    requests.stop()
  }
  return api
}

const transactionRow = (page: Page, description: string): Locator => page.locator('[data-transaction-id]').filter({ hasText: description }).first()

/** The account Add account saves in the native-semantics tests, answered by the fixture's create route. */
const createdAccounts: Account[] = [createdAccount(household, 90, { ...newAccountInput, tag_ids: [...newAccountInput.tag_ids] })]

/** One place the tests look at: a page, or a dialog opened from one. */
interface Surface {
  key: string
  dialog: boolean
  open: (page: Page) => Promise<ApiMock>
  /**
   * The migrated controls (`[data-variant]`) the surface shows, by accessible name in document order. A name is
   * never shared with an unmigrated control on the same surface, so the nth entry with a name is the nth control
   * with that name.
   */
  migrated: string[]
  /** Whether a phone's sheet has a "Close" before them, for a window with nothing at its top that closes it (STU-998). */
  phoneClose?: boolean
  /**
   * Fills the surface's form so the named control submits a valid one: AC6 then compares a real save (its request,
   * arguments and result) rather than the form's validation.
   */
  fill?: Record<string, (page: Page) => Promise<void>>
  /** For a seeded save that adds or changes a list row: what the lists read once it lands, and that row. */
  saved?: Record<string, Saved>
  /** A migrated control whose name another control on the surface shares, by name: the test id that pins it. */
  targets?: Record<string, string>
  /** What closes a surface that was changed while it opened, so the question has to be answered (STU-998). */
  asks?: string[]
}

/**
 * A save's resulting row. `routes` replace the list reads just before the click, so the refetch the save triggers
 * returns the saved record; `row` finds the rows it shows, and AC6 compares their text with the base's.
 */
interface Saved {
  routes: ApiRoute[]
  row: (page: Page) => Locator
}

/** Picks an account in the transaction form's account dropdown (STU-818). */
async function pickAccount(page: Page, name: string): Promise<void> {
  await chooseAccount(dialogOf(page), 'account_id', name)
  await expect(accountTrigger(dialogOf(page), 'account_id').locator('[data-account-option-name]')).toHaveText(name)
}

/** Valid forms for the saves AC6 clicks: each fills only what its form requires. */
const fillTransaction = async (page: Page): Promise<void> => {
  await descriptionBox(dialogOf(page)).fill('Button check')
  await pickAccount(page, 'BPI Payroll')
  await dialogOf(page).locator('input[type="number"][placeholder="0.00"]').first().fill('120')
}
const fillInstallment = async (page: Page): Promise<void> => {
  await descriptionBox(dialogOf(page)).fill('Button check laptop')
  // An installment asks for the purchase total, split over the months picked.
  await dialogOf(page).getByRole('textbox', { name: 'Purchase total' }).fill('12000')
}
const fillRecurring = async (page: Page): Promise<void> => {
  await dialogOf(page).locator('input[type="text"]').first().fill('Water delivery')
  await chooseAccount(dialogOf(page), 'account_id', 'BPI Payroll')
  await dialogOf(page).locator('input[type="number"]').first().fill('350')
}
const fillAllocation = async (page: Page): Promise<void> => {
  await dialogOf(page).locator('input[type="text"]').first().fill('Pet care')
  // A budget envelope tracks at least one category.
  await dialogOf(page).getByRole('button', { name: 'Dining out', exact: true }).click()
  // The empty amounts: a budget's spending limit, a savings tracker's target.
  for (const amount of await dialogOf(page).locator('input[type="number"]').all()) {
    if ((await amount.inputValue()) === '') await amount.fill('3000')
  }
}
const fillName = async (page: Page): Promise<void> => {
  await dialogOf(page).locator('input[type="text"], input:not([type])').first().fill('Pet care')
}
const fillWishlist = async (page: Page): Promise<void> => {
  await dialogOf(page).getByPlaceholder('What are you saving for?').fill('Standing desk')
  await dialogOf(page).locator('input[type="number"]').first().fill('12000')
}
const fillShare = async (page: Page): Promise<void> => {
  await page.getByTestId('share-email').fill('lia@example.com')
}
const fillHouseholdShare = async (page: Page): Promise<void> => {
  await page.getByTestId('household-share-email').fill('lia@example.com')
}

const fillAccount = async (page: Page): Promise<void> => {
  await dialogOf(page).getByPlaceholder('Enter account name').fill(newAccountInput.name)
}

/** The rows (list items, table rows and cards) that show `text`. */
/** A choice in a Settings row's "More", to open its dialog with. */
const rowChoice = (row: string, choice: string) => async (page: Page): Promise<Locator> => {
  await moreButton(page, row).click()
  return menuChoice(page, choice)
}
const rowsWith = (page: Page, text: string): Locator => page.locator('li, tr, article').filter({ hasText: text })

const accountNamed = (name: string): Account => {
  const account = household.accounts.find((a) => a.name === name)
  if (!account) throw new Error(`the fixture has no ${name}`)
  return account
}
const PAYROLL = accountNamed('BPI Payroll')
const CARD = accountNamed('HSBC Red Mastercard')
const DINING_OUT = household.categories.find((c) => c.name === 'Dining out')?.id ?? 0
/** The category Settings lists first, whose Edit opens the category Update, and the tag whose Edit opens the tag Update. */
const FIRST_CATEGORY = household.categories[0]
const TRIP_TAG = 'Japan trip'
/** The name every seeded category, tag and allocation save sends. */
const SAVED_NAME = 'Pet care'

/** What the seeded saves leave in their lists: each list re-read with the saved record, and that record's row. */
const savedRow = (data: HouseholdData, text: string): Saved => ({ routes: householdRoutes(data), row: (p) => rowsWith(p, text) })
const SAVED_TRANSACTION = savedRow({ ...household, transactions: [savedTransaction(household, 990, 'Button check', 120, PAYROLL.id), ...household.transactions] }, 'Button check')
const SAVED_INSTALLMENT = savedRow(
  { ...household, transactions: [savedTransaction(household, 991, 'Button check laptop', 2000, CARD.id), ...household.transactions] },
  'Button check laptop',
)
const SAVED_ENTRY = savedRow({ ...household, entries: [...household.entries, savedEntry(household, 990, 'Water delivery', 350, PAYROLL.id)] }, 'Water delivery')
const SAVED_ALLOCATION = savedRow(
  {
    ...household,
    allocations: [
      ...household.allocations,
      savedAllocation({
        id: 69,
        name: SAVED_NAME,
        allocation_type: 'budget',
        account_id: PAYROLL.id,
        current_amount: 0,
        target_amount: 3000,
        period_frequency: 'monthly',
        period_start: '2026-03-01',
        period_end: '2026-04-01',
        configuration: { category_ids: [DINING_OUT] },
      }),
    ],
  },
  SAVED_NAME,
)
const newCategory: Category = { id: 90, name: SAVED_NAME, description: '', color: '#2563eb', is_expense: true, kind: 'expense', is_active: true, created_at: `${household.today}T09:00:00Z` }
const SAVED_CATEGORY = savedRow({ ...household, categories: [...household.categories, newCategory] }, SAVED_NAME)
const UPDATED_CATEGORY = savedRow({ ...household, categories: household.categories.map((c) => (c.id === FIRST_CATEGORY.id ? { ...c, name: SAVED_NAME } : c)) }, SAVED_NAME)
const newTag: Tag = { id: 90, name: SAVED_NAME, color: '#2563eb', is_system: false, ...LONG_LIVED_TAG_FIELDS, created_at: `${household.today}T09:00:00Z` }
const SAVED_TAG = savedRow({ ...household, tags: [...household.tags, newTag] }, SAVED_NAME)
const UPDATED_TAG = savedRow({ ...household, tags: household.tags.map((t) => (t.name === TRIP_TAG ? { ...t, name: SAVED_NAME } : t)) }, SAVED_NAME)
/** The account AC6's Create account saves: only the name is filled, so the rest is the form's defaults. */
const formAccount = createdAccount(household, 91, { name: newAccountInput.name, account_type: 'checking', balance: 0, description: '', currency: 'PHP', is_spending_wallet: false, is_active: true, tag_ids: [] })
const SAVED_ACCOUNT = savedRow({ ...household, accounts: [...household.accounts, formAccount] }, newAccountInput.name)
const newWish: WishlistItem = { id: 803, user_id: household.user.id, name: 'Standing desk', estimated_cost: 12000, currency: 'PHP', priority: 'medium', is_purchased: false, payment_plan: 'full', created_at: `${household.today}T09:00:00Z` }
const SAVED_WISH: Saved = { routes: householdWishlistRoutes([...householdWishlist, newWish]), row: (p) => rowsWith(p, newWish.name) }
const SAVED_SHARE: Saved = { routes: [accountSharesRoute(household, PAYROLL, [sharedWithMatch(household, PAYROLL)])], row: (p) => rowsWith(p, 'Lia M.') }

/** Quick balances Mara pinned in reverse order, so the editor offers Reset to defaults. */
const PINNED_BALANCES: QuickBalances = { ...household.quickBalances, pinned: true, tiles: [...household.quickBalances.tiles].reverse() }
const PINNED = { ...household, quickBalances: PINNED_BALANCES }
/** Reset to defaults saves no pins: the dashboard reads the default tiles again. */
const RESET_BALANCES: Saved = {
  routes: [apiRoute<QuickBalances>('PUT', '/dashboard/quick-balances', household.quickBalances), apiRoute<QuickBalances>('GET', '/dashboard/quick-balances', household.quickBalances)],
  row: (p) => p.getByTestId('quick-balance-tile'),
}

/** The categories Settings lists, each with Edit and Delete. */
/** The accounts the dashboard's Quick balances show, in order. */
const QUICK_BALANCES = household.quickBalances.tiles.map((t) => t.name)
/** The buttons of Home's Due next: three of its first five rows are paid by hand, and money coming in posts by itself. */
const DUE_NEXT = ['All due', 'Mark paid', 'Mark paid', 'Mark paid', '3 more in the next 30 days']

/** The first savings goal, whose row opens its actions. */
const GOAL = household.allocations.find((a) => a.allocation_type !== 'budget')?.name ?? ''

const PAGES: Surface[] = [
  { key: 'dashboard', dialog: false, open: (p) => openPage(p, '/', 'Home'), migrated: ['Filters', ...DUE_NEXT, 'Edit', '5 budgets', 'Forecast'] },
  {
    key: 'transactions',
    dialog: false,
    // The list's controls are the view switch with Spending breakdown, the line about bills, then one toolbar row ending in Filters.
    open: (p) => openPage(p, '/transactions', 'Activity'),
    migrated: ['Breakdown', 'See due list', 'View previous month', 'View next month', 'Filters', 'Previous', 'Next'],
  },
  {
    key: 'allocations-recurring',
    dialog: false,
    open: async (p) => {
      const api = await openPage(p, '/allocations', 'Plans')
      await expect(p.getByRole('button', { name: 'Recurring', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await expandDue(p)
      return api
    },
    // The due list's buttons, the list's Filters, then the entries': the salary, nine bills and two subscriptions that can be recorded.
    migrated: [
      'Add recurring entry',
      'Mark paid',
      'Pay',
      'Filters',
      'Mark received',
      ...Array<string>(9).fill('Mark paid'),
      'Charged',
      'Charged',
    ],
  },
  { key: 'accounts', dialog: false, open: (p) => openPage(p, '/accounts', 'Accounts'), migrated: ['Filters', 'Add account'] },
  {
    key: 'settings',
    dialog: false,
    open: (p) => openPage(p, '/settings', 'Settings'),
    migrated: [
      'JSON',
      'CSV (ZIP)',
      'Add category',
      'Add tag',
      'Look up',
    ],
    fill: { 'Look up': fillHouseholdShare },
  },
  {
    key: 'allocations-wishlist',
    dialog: false,
    open: async (p) => {
      const api = await openPage(p, '/allocations?tab=wishlist', 'Plans')
      await expect(p.getByText(householdWishlist[0].name, { exact: true })).toBeVisible()
      await settle(p)
      return api
    },
    migrated: ['Add wishlist item', ...householdWishlist.map(() => 'Mark purchased')],
  },
]

/** The window that edits Home's Quick balances, with and without a choice to reset. */
const EDITORS: Surface[] = [
  {
    key: 'quick-balances-editor',
    dialog: true,
    open: async (p) => {
      const api = await openPage(p, '/', 'Home')
      await p.getByTestId('quick-balances-edit').click()
      await expect(p.getByTestId('quick-balances-save')).toBeVisible()
      await settle(p)
      return api
    },
    migrated: ['Close', ...QUICK_BALANCES.flatMap((name) => [`Move ${name} earlier`, `Move ${name} later`, `Remove ${name}`]), 'Add account', 'Save'],
  },
  {
    key: 'quick-balances-editor-pinned',
    dialog: true,
    open: async (p) => {
      const api = await openPage(p, '/', 'Home', [], PINNED)
      await p.getByTestId('quick-balances-edit').click()
      await expect(p.getByTestId('quick-balances-reset')).toBeVisible()
      await settle(p)
      return api
    },
    migrated: ['Close', ...PINNED_BALANCES.tiles.flatMap(({ name }) => [`Move ${name} earlier`, `Move ${name} later`, `Remove ${name}`]), 'Add account', 'Reset to defaults', 'Save'],
    saved: { 'Reset to defaults': RESET_BALANCES },
  },
]

const DIALOGS: Surface[] = [
  {
    key: 'transaction-create',
    dialog: true,
    open: (p) => openDialog(p, '/transactions', 'Activity', (q) => addButton(q), 'Add entry'),
    migrated: ['Close', 'Puregold weekly groceries ₱3,184.50', 'Lunch, Kanto Freestyle ₱420.00', 'Grab to Makati ₱286.00', 'More options', 'Save', 'Save, add another'],
    fill: { 'Save': fillTransaction, 'Save, add another': fillTransaction },
    saved: { 'Save': SAVED_TRANSACTION, 'Save, add another': SAVED_TRANSACTION },
  },
  {
    key: 'transaction-create-installment',
    dialog: true,
    open: async (p) => {
      const api = await surface('transaction-create').open(p)
      await pickAccount(p, 'HSBC Red Mastercard')
      await openMore(p)
      await p.getByTestId('installment-toggle').check()
      await p.getByTestId('installment-months-6').click()
      await expect(p.getByTestId('installment-change')).toBeVisible()
      await settle(p)
      return api
    },
    migrated: ['Close', 'More options', 'Change', 'Save', 'Save, add another'],
    asks: ['Close'],
    // The Category field shows a "Change" of its own; this case is the installment's.
    targets: { Change: 'installment-change' },
    fill: { 'Save': fillInstallment, 'Save, add another': fillInstallment },
    saved: { 'Save': SAVED_INSTALLMENT, 'Save, add another': SAVED_INSTALLMENT },
  },
  {
    key: 'transaction-actions',
    dialog: true,
    open: (p) => openDialog(p, '/transactions', 'Activity', (q) => transactionRow(q, ROW_TRANSACTION), ROW_TRANSACTION),
    migrated: ['Upload receipt', 'Mark as not posted', 'Edit transaction', 'Delete transaction'],
  },
  {
    key: 'transaction-delete-confirm',
    dialog: true,
    open: async (p) => {
      const api = await openDialog(p, '/transactions', 'Activity', (q) => transactionRow(q, ROW_TRANSACTION), ROW_TRANSACTION)
      await dialogOf(p).getByRole('button', { name: 'Delete transaction' }).click()
      await expect(p.getByRole('alertdialog')).toBeVisible()
      await settle(p)
      return api
    },
    migrated: ['Cancel', 'Delete transaction'],
  },
  {
    key: 'spending-breakdown',
    dialog: true,
    open: (p) => openDialog(p, '/transactions', 'Activity', (q) => q.getByRole('button', { name: 'Breakdown', exact: true }), /Spending breakdown/i),
    migrated: ['Close'],
  },
  {
    key: 'due-mark-paid',
    dialog: true,
    open: (p) => openDialog(p, '/allocations?tab=recurring', 'Plans', async (q) => (await expandDue(q), q.getByTestId('due-mark-paid').first()), /./),
    migrated: ['Close', 'Mark paid', 'Cancel'],
  },
  {
    key: 'due-pay',
    dialog: true,
    open: (p) => openDialog(p, '/allocations?tab=recurring', 'Plans', async (q) => (await expandDue(q), q.getByTestId('due-pay').first()), /./),
    migrated: ['Close', 'Pay', 'Cancel'],
  },
  {
    key: 'due-change-date',
    dialog: true,
    open: async (p) => {
      const api = await openPage(p, '/allocations?tab=recurring', 'Plans')
      await expandDue(p)
      await chooseFromRow(p.getByTestId('due-row').filter({ has: p.getByTestId('due-mark-paid') }).first(), 'Change date')
      await expect(p.getByTestId('force-date-dialog')).toBeVisible()
      return api
    },
    migrated: ['Close', 'Save'],
  },
  {
    key: 'recurring-create',
    dialog: true,
    open: (p) => openDialog(p, '/allocations', 'Plans', (q) => q.getByRole('button', { name: 'Add recurring entry', exact: true }), 'Add recurring entry'),
    migrated: ['Save recurring entry', 'Cancel'],
    fill: { 'Save recurring entry': fillRecurring },
    saved: { 'Save recurring entry': SAVED_ENTRY },
  },
  {
    key: 'recurring-charged',
    dialog: true,
    open: (p) => openDialog(p, '/allocations', 'Plans', (q) => q.getByTestId('entry-charged-button').first(), /./),
    migrated: ['Close', 'Charged', 'Posted', 'Cancel'],
  },
  {
    key: 'account-create',
    dialog: true,
    open: (p) => openDialog(p, '/accounts', 'Accounts', (q) => q.getByRole('button', { name: 'Add account', exact: true }), 'Create account', [createAccountRoute([formAccount])]),
    migrated: ['Create account', 'Cancel'],
    fill: { 'Create account': fillAccount },
    saved: { 'Create account': SAVED_ACCOUNT },
  },
  {
    key: 'share-account',
    dialog: true,
    open: async (p) => {
      const api = await openPage(p, '/accounts', 'Accounts')
      await openFromList(p, 'BPI Payroll')
      await chooseAction(p, 'Share account')
      await expect(p.getByTestId('share-email')).toBeVisible()
      await expect(p.getByText('Jun R.', { exact: true })).toBeVisible()
      await settle(p)
      return api
    },
    migrated: ['Remove', 'Look up'],
    fill: { 'Look up': fillShare },
  },
  {
    key: 'share-account-found',
    dialog: true,
    open: async (p) => {
      const api = await surface('share-account').open(p)
      await fillShare(p)
      await p.getByTestId('share-lookup').click()
      await expect(p.getByTestId('share-submit')).toBeVisible()
      await settle(p)
      return api
    },
    migrated: ['Remove', 'Look up', 'Share with Lia M.'],
    saved: { 'Share with Lia M.': SAVED_SHARE },
  },
  {
    key: 'installment-review',
    dialog: true,
    open: async (p) => {
      const data = withInstallmentReview(household)
      // What Change date asks for.
      const noneListed = apiRoute<EntryOccurrences>('GET', `/budget-entries/${REVIEW_PLAN_ID}/occurrences`, { entry_id: REVIEW_PLAN_ID, today: data.today, capped: false, kind: 'installment', due_unposted: 0, omitted: 0, occurrences: [] })
      const api = await openPage(p, '/allocations?tab=recurring', 'Plans', [noneListed], data)
      await expandDue(p)
      await filterDue(p, 'installments')
      await p.getByTestId('due-review').first().click()
      await expect(p.getByTestId('installment-review-submit')).toBeVisible()
      await settle(p)
      return api
    },
    // STU-993: what its row could do beside the review is in the review.
    migrated: ['Close', 'Record 1 month and turn on auto-post', 'Change date', 'Cancel'],
  },
  {
    key: 'settings-category',
    dialog: true,
    open: (p) => openDialog(p, '/settings', 'Settings', (q) => q.getByRole('button', { name: 'Add category', exact: true }), 'Add category'),
    migrated: ['Create', 'Cancel'],
    phoneClose: true,
    fill: { Create: fillName },
    saved: { Create: SAVED_CATEGORY },
  },
  {
    key: 'settings-category-edit',
    dialog: true,
    open: (p) => openDialog(p, '/settings', 'Settings', rowChoice(FIRST_CATEGORY.name, 'Edit'), 'Edit category'),
    migrated: ['Update', 'Cancel'],
    phoneClose: true,
    fill: { Update: fillName },
    saved: { Update: UPDATED_CATEGORY },
  },
  {
    key: 'settings-tag',
    dialog: true,
    open: (p) => openDialog(p, '/settings', 'Settings', (q) => q.getByRole('button', { name: 'Add tag', exact: true }), 'Add tag'),
    migrated: ['Create', 'Cancel'],
    phoneClose: true,
    fill: { Create: fillName },
    saved: { Create: SAVED_TAG },
  },
  {
    key: 'settings-tag-edit',
    dialog: true,
    open: (p) => openDialog(p, '/settings', 'Settings', rowChoice(`tag ${TRIP_TAG}`, 'Edit'), 'Edit tag'),
    migrated: ['Update', 'Cancel'],
    phoneClose: true,
    fill: { Update: fillName },
    saved: { Update: UPDATED_TAG },
  },
  {
    key: 'wishlist-item',
    dialog: true,
    open: (p) => openDialog(p, '/allocations?tab=wishlist', 'Plans', (q) => q.getByRole('button', { name: 'Add wishlist item', exact: true }), 'Add item'),
    migrated: ['Add', 'Cancel'],
    fill: { Add: fillWishlist },
    saved: { Add: SAVED_WISH },
  },
  {
    key: 'allocation-create',
    dialog: true,
    open: (p) => openDialog(p, '/allocations?tab=budgets', 'Plans', (q) => q.getByRole('button', { name: 'Add budget', exact: true }), 'Create budget'),
    migrated: ['Create budget', 'Cancel'],
    fill: { 'Create budget': fillAllocation },
    saved: { 'Create budget': SAVED_ALLOCATION },
  },
  {
    key: 'allocation-actions',
    dialog: true,
    open: (p) => openDialog(p, '/allocations?tab=savings', 'Plans', (q) => goalRow(q, GOAL).getByTestId('goal-name'), GOAL),
    migrated: ['Pause savings goal', 'Edit savings goal', 'Delete savings goal'],
  },
  {
    key: 'due-details',
    dialog: true,
    open: (p) => openDialog(p, '/', 'Home', (q) => q.getByTestId('due-row').first().getByTestId('due-name'), /./),
    migrated: ['Close', 'Mark paid', 'Change amount or account', 'Change date', 'Edit recurring entry'],
  },
]

const SURFACES = [...PAGES, ...EDITORS, ...DIALOGS]
const surface = (key: string): Surface => {
  const s = SURFACES.find((x) => x.key === key)
  if (!s) throw new Error(`no surface ${key}`)
  return s
}
const scopeOf = (page: Page, s: Pick<Surface, 'dialog'>): Locator => (s.dialog ? dialogOf(page) : page.locator('body'))
const capture = (page: Page, s: Surface, name: string): Promise<string> => (s.dialog ? viewportShot(page, name) : shot(page, name))

/** One visible `button` or `a` in a scope, as the layout check compares it with the base. */
interface Control {
  name: string
  height: number
  icons: number
  variant: string | null
  selection: boolean
  /** A selection control's look, which the migration must leave alone. */
  look: string
  /** Whether STU-682's 44px coarse-pointer floor applies to it (`.button`, `.seg`, `.tap-target`, and since STU-1003 `.swatch`). Not in the baseline. */
  floored?: boolean
}

/** Every visible `button` and `a` in the scope, in document order, but for a field that opens a list (STU-999). */
const controlsIn = (scope: Locator): Promise<Control[]> =>
  scope.evaluate(
    (root, selection) =>
      Array.from(root.querySelectorAll('button:not([data-select]), a, [role="tab"], label:has([role="switch"])'))
        .filter((e) => (e as HTMLElement).offsetParent !== null || getComputedStyle(e).position === 'fixed')
        .map((e) => {
          const cs = getComputedStyle(e)
          const isSelection = (e.closest(selection) ?? e.querySelector(':scope [role="switch"]')) !== null
          // In a strip the fill, edge and corners are the pill's, and a switch's are its track's. The current tab's edge is
          // a border. On a phone its pill is round the icon, not the tab, and isn't the tab's own look.
          const track = e.querySelector('.switch-track')
          const pill = e.querySelector(':scope > .seg-pill')
          const edge = getComputedStyle(track ?? (pill?.matches('.nav-mark') ? pill : e))
          const fill = getComputedStyle(pill ?? track ?? e)
          return {
            // On a phone a due row's button is a check named after its row too ("Mark paid: Rent"). Here it is "Mark paid" on both screens.
            name: (e.getAttribute('aria-label') ?? e.querySelector('[role="switch"]')?.getAttribute('aria-label') ?? ((e.textContent ?? '').trim() || e.getAttribute('title') || '')).replace(/\s+/g, ' ').trim().replace(e.matches('[data-due-main]') ? /: .*/ : '', ''),
            height: Math.round(e.getBoundingClientRect().height),
            icons: e.querySelectorAll('svg, img, [aria-hidden="true"]').length,
            variant: e.getAttribute('data-variant'),
            selection: isSelection,
            look: isSelection ? [fill.backgroundColor, cs.color, cs.fontWeight, fill.boxShadow, edge.borderTopColor, fill.borderRadius].join(' | ') : '',
            floored: e.matches('.button, .seg, .tap-target, .swatch'),
          }
        }),
    SELECTION,
  )

/** A control's name, its left and top on the page (a dialog's on the screen) and its width, in px. */
type Box = [name: string, left: number, top: number, width: number]
const readBoxes = (): Record<string, Record<string, Box[]>> => (fs.existsSync(BOXES) ? (JSON.parse(fs.readFileSync(BOXES, 'utf8')) as Record<string, Record<string, Box[]>>) : {})

/** The box of every visible control in the scope, in document order. */
const boxesIn = (scope: Locator): Promise<Box[]> =>
  scope.evaluate((root) =>
    Array.from(root.querySelectorAll('button:not([data-select]), a, [role="tab"], label:has([role="switch"])'))
      .filter((e) => (e as HTMLElement).offsetParent !== null || getComputedStyle(e).position === 'fixed')
      .map((e): Box => {
        const box = e.getBoundingClientRect()
        const name = (e.getAttribute('aria-label') ?? e.querySelector('[role="switch"]')?.getAttribute('aria-label') ?? ((e.textContent ?? '').trim() || e.getAttribute('title') || '')).replace(/\s+/g, ' ').trim()
        return [name, Math.round(box.left + window.scrollX), Math.round(box.top + window.scrollY), Math.round(box.width)]
      }),
  )

/** The scope's text, whitespace collapsed: labels, status words and figures, independent of layout. */
/** The text of a surface, without the chosen words of a list and the name only a screen reader has: neither was text in a browser's own. */
const textOf = async (scope: Locator): Promise<string> => {
  await leadRowFirst(scope)
  return scope.evaluate((root, newWords) => {
    const copy = root.cloneNode(true) as Element
    for (const el of copy.querySelectorAll(newWords)) el.remove()
    // A list's hidden select has every choice, as the browser's own had, and white space around them.
    for (const el of copy.querySelectorAll('[data-testid="hidden-select-container"]')) el.textContent = el.textContent.trim()
    return (copy.textContent ?? '').replace(/\s+/g, ' ').trim()
  }, NEW_WORDS)
}

/** What activating a control does: where the page is, what it asked the API, and what is on screen afterwards. */
interface Effect {
  url: string
  requests: string[]
  dialogs: number
  headings: string[]
  buttons: string[]
  /** The top dialog's fields after the click, as `type:value` (`type:true` for a ticked box): a reset form reads empty. */
  fields: string[]
  /** The text of each row a seeded save produced or changed (`Saved.row`), innermost first match only. */
  rows: string[]
}

/**
 * An effect as one pop-up on `<body>` is compared with one inside the page (STU-989). `DIALOG` finds a pop-up's dark area
 * and its panel, and at the base a form had no role, so a form counted once and any other twice: `popUps` turns the count
 * into pop-ups. The controls keep their names, but not their order: the pop-up now comes after the phone's navigation.
 */
const onBody = (effect: Effect, popUps: (count: number) => number): Effect =>
  effect.dialogs === 0 ? effect : { ...effect, dialogs: popUps(effect.dialogs), buttons: [...effect.buttons].sort() }

/** The visible screen after a click: the URL, the open dialogs, the headings, every button and link, and the form. */
async function screenOf(page: Page, row?: Locator): Promise<Omit<Effect, 'requests'>> {
  const url = new URL(page.url())
  // evaluateAll reads whatever is open now and never waits, so a dialog that closes while it is read gives [].
  const fields = await page.locator(DIALOG).evaluateAll((roots, field) =>
    roots.length === 0
      ? []
      : Array.from(roots[roots.length - 1].querySelectorAll(`input:not([role="switch"]), ${field}, textarea`))
          .filter((e) => (e as HTMLElement).offsetParent !== null)
          .map((e) => {
            const el = e as HTMLInputElement
            if (el.matches(field)) return `select-one:${el.getAttribute('data-value') ?? el.value}`
            return el.type === 'checkbox' || el.type === 'radio' ? `${el.type}:${el.checked}` : `${el.type}:${el.value}`
          }),
    FIELD,
  )
  // A row nested in another matching row counts once, as the innermost.
  const rows = row
    ? await row.evaluateAll((els, newWords) =>
        els
          .filter((e) => (e as HTMLElement).offsetParent !== null && !els.some((o) => o !== e && e.contains(o)))
          .map((e) => {
            // As `textOf` reads it: what a browser's own list had in the text of its row.
            const copy = e.cloneNode(true) as Element
            for (const el of copy.querySelectorAll(newWords)) el.remove()
            for (const el of copy.querySelectorAll('[data-testid="hidden-select-container"]')) el.textContent = el.textContent.trim()
            return (copy.textContent ?? '').replace(/\s+/g, ' ').trim()
          }),
      NEW_WORDS)
    : []
  return {
    fields,
    rows,
    url: `${url.pathname}${url.search}`,
    dialogs: await page.locator(DIALOG).count(),
    headings: await page
      .locator('h1, h2, h3')
      .evaluateAll((els) => els.filter((e) => (e as HTMLElement).offsetParent !== null).map((e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim())),
    buttons: (await controlsIn(page.locator('body'))).map((c) => c.name),
  }
}

/** How long the screen and the requests must hold still before a click's effect is read, and the most to wait. */
const QUIET_MS = 500
const QUIET_TRIES = 20

/** The requests a page has sent and not yet seen finish or fail, plus a count of every send, finish and failure. */
interface RequestTracker {
  inFlight: Set<Request>
  events: () => number
  stop: () => void
}

function trackRequests(page: Page): RequestTracker {
  const inFlight = new Set<Request>()
  let events = 0
  const sent = (r: Request): void => {
    events += 1
    inFlight.add(r)
  }
  const done = (r: Request): void => {
    events += 1
    inFlight.delete(r)
  }
  page.on('request', sent)
  page.on('requestfinished', done)
  page.on('requestfailed', done)
  return {
    inFlight,
    events: () => events,
    stop: () => {
      page.off('request', sent)
      page.off('requestfinished', done)
      page.off('requestfailed', done)
    },
  }
}

/**
 * Waits until a just-opened dialog has filled in: no request in flight, none sent or finished, and no change on screen
 * for QUIET_MS. `networkidle` alone returns at once after the first load, so a dialog's own lookups could still be in
 * flight and move its buttons under the next click. Throws if that never happens within QUIET_TRIES windows.
 */
async function untilStill(page: Page, requests: RequestTracker): Promise<void> {
  let screen = await screenOf(page)
  for (let i = 0; i < QUIET_TRIES; i += 1) {
    const count = requests.events()
    await settle(page)
    await page.waitForTimeout(QUIET_MS)
    const next = await screenOf(page)
    const still = requests.inFlight.size === 0 && requests.events() === count && JSON.stringify(next) === JSON.stringify(screen)
    screen = next
    if (still) return
  }
  const pending = [...requests.inFlight].map((r) => `${r.method()} ${r.url()}`)
  throw new Error(`the dialog did not settle within ${QUIET_TRIES} windows of ${QUIET_MS}ms (in flight: ${pending.join(', ') || 'none'})`)
}

async function effectOf(page: Page, target: Locator, row?: Locator, asks = false): Promise<Effect> {
  const seen: string[] = []
  const onRequest = (r: Request): void => {
    const url = new URL(r.url())
    if (!url.pathname.startsWith('/api/v1/')) return
    seen.push(`${r.method()} ${url.pathname.slice('/api/v1'.length)}${url.search} ${r.postData() ?? ''}`.trim())
  }
  page.on('request', onRequest)
  await endDoublePress(page)
  await target.click()
  if (asks) await discard(page)
  // A save refetches what it invalidates after it lands, and a dialog fills in after its lookups: read the effect
  // only once neither the requests nor the screen have changed for QUIET_MS.
  let screen = await screenOf(page, row)
  for (let i = 0; i < QUIET_TRIES; i += 1) {
    const count = seen.length
    await settle(page)
    await page.waitForTimeout(QUIET_MS)
    // A save button says "Saved" for a moment and then has its own words back (STU-1004).
    await expect(page.locator('[data-saved]')).toHaveCount(0)
    const next = await screenOf(page, row)
    const still = seen.length === count && JSON.stringify(next) === JSON.stringify(screen)
    screen = next
    if (still) break
  }
  page.off('request', onRequest)
  // Requests sent together may leave in either order; what matters is which were sent.
  return { ...screen, requests: [...seen].sort() }
}

interface ProjectBaseline {
  layout: Record<string, { controls: Control[]; text: string }>
  effects: Record<string, Effect>
}
type Baseline = Record<string, ProjectBaseline>

const readBaseline = (): Baseline => (fs.existsSync(BASELINE) ? (JSON.parse(fs.readFileSync(BASELINE, 'utf8')) as Baseline) : {})

/** The same record with its keys in sorted order. */
const byKey = <T,>(entries: Record<string, T>): Record<string, T> =>
  Object.fromEntries(Object.entries(entries).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))

/**
 * Writes one entry of the baseline: a recording run uses one worker, so read-modify-write is safe. Projects and
 * entries are written in key order, so the file does not depend on the order the tests ran in, and an entry recorded
 * again on its own lands where a full run would have put it.
 */
function record(project: string, update: (b: ProjectBaseline) => void): void {
  const all = readBaseline()
  const mine = all[project] ?? { layout: {}, effects: {} }
  update(mine)
  all[project] = { layout: byKey(mine.layout), effects: byKey(mine.effects) }
  fs.writeFileSync(BASELINE, `${JSON.stringify(byKey(all), null, 2)}\n`)
}

/** The nth visible `button` or `a` in the scope with this accessible name. */
async function controlAt(scope: Locator, name: string, nth: number): Promise<Locator> {
  const index = await scope.evaluate(
    (root, { want, n }) => {
      const every = Array.from(root.querySelectorAll('button:not([data-select]), a, [role="tab"], label:has([role="switch"])'))
      const named = every
        .filter((e) => (e as HTMLElement).offsetParent !== null || getComputedStyle(e).position === 'fixed')
        .filter((e) => (e.getAttribute('aria-label') ?? e.querySelector('[role="switch"]')?.getAttribute('aria-label') ?? ((e.textContent ?? '').trim() || e.getAttribute('title') || '')).replace(/\s+/g, ' ').trim().replace(e.matches('[data-due-main]') ? /: .*/ : '', '') === want)
      const el = named[n]
      return el ? every.indexOf(el) : -1
    },
    { want: name, n: nth },
  )
  expect(index, `the control "${name}" #${nth + 1} is on the surface`).toBeGreaterThanOrEqual(0)
  return scope.locator('button:not([data-select]), a, [role="tab"], label:has([role="switch"])').nth(index)
}

/** Each migrated control once, with its occurrence among controls of the same name (and its test id when pinned). */
const migratedCases = (s: Surface): { name: string; nth: number; key: string }[] => {
  const seen = new Map<string, number>()
  return s.migrated.map((name) => {
    const nth = seen.get(name) ?? 0
    seen.set(name, nth + 1)
    const pin = s.targets?.[name]
    return { name, nth, key: `${s.key} | ${pin ? `${name} [${pin}]` : name} | ${nth + 1}` }
  })
}

/** The four variants' examples from AC1, each opened on its own page. */
const EXAMPLES: { variant: string; open: (page: Page) => Promise<Locator> }[] = [
  {
    variant: 'primary',
    open: async (p) => {
      await openPage(p, '/allocations', 'Plans')
      return p.getByRole('button', { name: 'Add recurring entry', exact: true })
    },
  },
  {
    variant: 'secondary',
    open: async (p) => {
      await openPage(p, '/allocations?tab=recurring', 'Plans')
      await expandDue(p)
      // On a phone a due row's button is a check without an edge, so there it is one in its details.
      return onPhone(p) ? (await openDetails(entryRow(p, 'Netflix Standard'))).getByRole('button', { name: 'Posted', exact: true }) : p.getByTestId('due-mark-paid').first()
    },
  },
  {
    variant: 'quiet',
    open: async (p) => {
      await surface('recurring-create').open(p)
      return dialogOf(p).getByRole('button', { name: 'Cancel', exact: true })
    },
  },
  {
    variant: 'danger',
    open: async (p) => {
      await surface('transaction-delete-confirm').open(p)
      return p.getByRole('alertdialog').getByRole('button', { name: 'Delete transaction' })
    },
  },
]
const example = (variant: string): ((page: Page) => Promise<Locator>) => {
  const e = EXAMPLES.find((x) => x.variant === variant)
  if (!e) throw new Error(`no ${variant} example`)
  return e.open
}

test.describe('AC1: button variants match the system', () => {
  test('button variants match the system: primary (Add recurring entry)', async ({ page }) => {
    test.skip(RECORD, 'a recording run only writes the baseline')
    const add = await example('primary')(page)
    await expect(add).toHaveAttribute('data-variant', 'primary')
    expect(await style(add, 'background-color'), 'primary fill: accent').toBe(ACCENT)
    expect(await style(add, 'color'), 'primary text: on-accent').toBe(ON_ACCENT)
    expect(await style(add, 'border-top-left-radius'), 'primary radius').toBe('12px')
    expect(await style(add, 'font-weight'), 'primary weight').toBe('600')
    await shot(page, 'variant-primary')
  })

  test('button variants match the system: secondary (a Due card Mark paid)', async ({ page }) => {
    test.skip(RECORD, 'a recording run only writes the baseline')
    const markPaid = await example('secondary')(page)
    await expect(markPaid).toHaveAttribute('data-variant', 'secondary')
    expect(await style(markPaid, 'background-color'), 'secondary background').toBe(TRANSPARENT)
    expect(await style(markPaid, 'border-top-width'), 'secondary border width').toBe('1px')
    expect(await style(markPaid, 'border-top-color'), 'secondary border: line-strong').toBe(LINE_STRONG)
    expect(await style(markPaid, 'color'), 'secondary text: ink').toBe(INK)
    await shot(page, 'variant-secondary')
  })

  test('button variants match the system: quiet (a dialog Cancel)', async ({ page }) => {
    test.skip(RECORD, 'a recording run only writes the baseline')
    const cancel = await example('quiet')(page)
    await expect(cancel).toHaveAttribute('data-variant', 'quiet')
    expect(await style(cancel, 'background-color'), 'quiet background').toBe(TRANSPARENT)
    // No border: the 1px edge every variant shares (it keeps the heights equal) is transparent on quiet.
    const borders = await cancel.evaluate((e) => {
      const cs = getComputedStyle(e)
      return [cs.borderTopColor, cs.borderRightColor, cs.borderBottomColor, cs.borderLeftColor]
    })
    expect(borders, 'quiet has no visible border').toEqual([TRANSPARENT, TRANSPARENT, TRANSPARENT, TRANSPARENT])
    await viewportShot(page, 'variant-quiet')
  })

  test('button variants match the system: danger (Delete in the in-app Confirm)', async ({ page }) => {
    test.skip(RECORD, 'a recording run only writes the baseline')
    const del = await example('danger')(page)
    await expect(del).toHaveAttribute('data-variant', 'danger')
    expect(await style(del, 'border-top-color'), 'danger border: red pencil').toBe(DANGER)
    expect(await style(del, 'color'), 'danger text: red pencil').toBe(DANGER)
    await viewportShot(page, 'variant-danger')
  })
})

test.describe('AC2: no hand-rolled fills remain', () => {
  for (const s of SURFACES) {
    test(`no hand-rolled fills remain: ${s.key}`, async ({ page }) => {
      test.skip(RECORD, 'a recording run only writes the baseline')
      await s.open(page)
      const found = await scopeOf(page, s).evaluate(
        (root, { selection, green, ink, clear }) =>
          Array.from(root.querySelectorAll('button:not([data-select]), a, [role="tab"], label:has([role="switch"])'))
            .filter((e) => (e as HTMLElement).offsetParent !== null || getComputedStyle(e).position === 'fixed')
            .filter((e) => (e.closest(selection) ?? e.querySelector(':scope [role="switch"]')) === null)
            .map((e) => {
              const bg = getComputedStyle(e).backgroundColor
              const name = (e.getAttribute('aria-label') ?? e.querySelector('[role="switch"]')?.getAttribute('aria-label') ?? ((e.textContent ?? '').trim() || e.getAttribute('title') || '')).replace(/\s+/g, ' ').trim().slice(0, 40)
              return {
                control: `${e.tagName.toLowerCase()} "${name}"`,
                oldFill: bg === green || bg === ink,
                // The avatar on Settings carries the bar's current-page mark (STU-990), which is no button fill, and Add in the bar has a colour of its own.
                unstyledFill: e.tagName === 'BUTTON' && bg !== clear && e.getAttribute('data-variant') !== 'primary' && !e.classList.contains('nav-mark') && !e.hasAttribute('data-add-entry'),
              }
            }),
        { selection: SELECTION, green: OLD_GREEN, ink: INK, clear: TRANSPARENT },
      )
      expect(found.length, 'the surface has controls to check').toBeGreaterThan(0)
      expect(found.filter((f) => f.oldFill).map((f) => f.control), 'controls with the old green or an ink fill').toEqual([])
      expect(found.filter((f) => f.unstyledFill).map((f) => f.control), 'buttons with a fill that are not data-variant="primary"').toEqual([])
      await capture(page, s, `fills-${s.key}`)
    })
  }
})

test.describe('AC3: row actions are secondary', () => {
  const ROW_VARIANTS = /^(secondary|quiet)$/

  test('row actions are secondary: the due list', async ({ page }) => {
    test.skip(RECORD, 'a recording run only writes the baseline')
    await openPage(page, '/allocations?tab=recurring', 'Plans')
    await expandDue(page)
    const all = page.getByTestId('due-list').locator('[data-due-main]')
    expect(await all.count(), 'the due list shows main buttons').toBeGreaterThan(0)
    for (const el of await all.all()) await expect(el).toHaveAttribute('data-variant', ROW_VARIANTS)
    await shot(page, 'row-actions-due')
  })

  test('row actions are secondary: the recurring entries, and one main button in what they open', async ({ page }) => {
    test.skip(RECORD, 'a recording run only writes the baseline')
    await surface('allocations-recurring').open(page)
    const all = page.getByTestId('recurring-list').locator('[data-due-main]')
    expect(await all.count(), 'the entries show main buttons').toBeGreaterThan(0)
    for (const el of await all.all()) await expect(el).toHaveAttribute('data-variant', ROW_VARIANTS)
    await shot(page, 'row-actions-recurring')
    const details = await openDetails(entryRow(page, 'Netflix Standard'))
    await expect(details.locator('[data-variant="primary"]')).toHaveText(['Charged'])
    await expect(details.getByRole('button', { name: 'Posted', exact: true })).toHaveAttribute('data-variant', ROW_VARIANTS)
  })

  test('row actions are secondary: the Wishlist rows, and one main button in what they open', async ({ page }) => {
    test.skip(RECORD, 'a recording run only writes the baseline')
    await surface('allocations-wishlist').open(page)
    await expect(wishRows(page)).toHaveCount(householdWishlist.length)
    for (const el of await purchase(page).all()) await expect(el).toHaveAttribute('data-variant', ROW_VARIANTS)
    await expect(purchase(page)).toHaveCount(householdWishlist.length)
    await shot(page, 'row-actions-wishlist')
    const item = await openWish(page, 'Work laptop')
    await expect(item.locator('[data-variant="primary"]')).toHaveText(['Mark purchased'])
    for (const name of ['Edit', 'Create savings goal', 'Create budget']) await expect(item.getByRole('button', { name, exact: true }), name).toHaveAttribute('data-variant', ROW_VARIANTS)
    await expect(item.getByRole('button', { name: 'Delete', exact: true })).toHaveAttribute('data-variant', 'danger')
  })

  test('row actions are secondary: every row-level Edit', async ({ page }) => {
    test.skip(RECORD, 'a recording run only writes the baseline')
    let seen = 0
    for (const s of PAGES) {
      await s.open(page)
      for (const el of await page.getByRole('button', { name: /^Edit\b/ }).all()) {
        if (!(await el.isVisible())) continue
        seen += 1
        await expect(el, `${s.key}: an Edit`).toHaveAttribute('data-variant', ROW_VARIANTS)
      }
    }
    expect(seen, 'row-level Edits checked').toBeGreaterThan(0)
    await shot(page, 'row-actions-edit')
  })
})

test.describe('AC4: one primary per row', () => {
  for (const s of PAGES) {
    test(`one primary per row: ${s.key}`, async ({ page }) => {
      test.skip(RECORD, 'a recording run only writes the baseline')
      await s.open(page)
      const rows = await page.evaluate(() =>
        Array.from(document.querySelectorAll('article, li, tr, [data-testid$="-row"]')).map((r) => ({
          row: `${r.tagName.toLowerCase()} "${(r.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)}"`,
          primaries: r.querySelectorAll('[data-variant="primary"]').length,
        })),
      )
      expect(rows.length, 'the page has rows').toBeGreaterThan(0)
      expect(rows.filter((r) => r.primaries > 1), 'rows with more than one primary').toEqual([])
      await shot(page, `one-primary-${s.key}`)
    })
  }
})

test.describe('AC5: buttons have hover and disabled states', () => {
  /** What hover and disabled may change: background, border, text colour and opacity. */
  const looks = (el: Locator): Promise<string[]> =>
    el.evaluate((e) => {
      const cs = getComputedStyle(e)
      return [cs.backgroundColor, cs.borderTopColor, cs.color, cs.opacity]
    })

  for (const { variant } of EXAMPLES) {
    test(`buttons have hover and disabled states: ${variant} hover`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== 'desktop' || RECORD, 'hover is a desktop pointer state')
      const el = await example(variant)(page)
      await expect(el).toHaveAttribute('data-variant', variant)
      const rest = await looks(el)
      await el.hover()
      await transitionsDone(page)
      const hovered = await looks(el)
      if (variant === 'primary' || variant === 'secondary') {
        expect([hovered[0], hovered[1]], `${variant}: hover changes the background or border colour`).not.toEqual([rest[0], rest[1]])
      } else {
        expect(hovered, `${variant}: hover changes the background, border, text colour or opacity`).not.toEqual(rest)
      }
      await viewportShot(page, `hover-${variant}`)
    })

    test(`buttons have hover and disabled states: ${variant} disabled`, async ({ page }) => {
      test.skip(RECORD, 'a recording run only writes the baseline')
      const el = await example(variant)(page)
      await expect(el).toHaveAttribute('data-variant', variant)
      const rest = await looks(el)
      // The live control, disabled natively, so the variant's own `:disabled` rule applies.
      await el.evaluate((e) => {
        (e as HTMLButtonElement).disabled = true
      })
      await transitionsDone(page)
      await expect(el).toBeDisabled()
      expect(await style(el, 'cursor'), `${variant}: disabled cursor`).toBe('not-allowed')
      const off = await looks(el)
      expect(Number(off[3]) < Number(rest[3]) || off[2] !== rest[2], `${variant}: disabled has a reduced opacity or a muted colour (rest ${rest.join(', ')}; disabled ${off.join(', ')})`).toBe(true)
      await viewportShot(page, `disabled-${variant}`)
    })
  }
})

test.describe('AC6: button migration preserves surrounding behavior and layout', () => {
  for (const s of SURFACES) {
    test(`button migration preserves surrounding behavior and layout: ${s.key} layout`, async ({ page }, testInfo) => {
      await s.open(page)
      const scope = scopeOf(page, s)
      const controls = (await controlsIn(scope)).filter((c) => !(isWishlist(s.key) && WISHLIST_SEGMENTS.has(c.name)) && !(isSettings(s.key) && (TAG_KIND_BUTTONS.has(c.name) || TAG_SUMMARY_LINK.test(c.name) || ROW_ACTION.test(c.name))))
      const rawText = await textOf(scope)
      const text = isWishlist(s.key) ? wishlistBaselineText(rawText) : isSettings(s.key) ? tagBaselineText(rawText) : rawText
      await capture(page, s, `layout-${s.key}`)
      const project = testInfo.project.name
      if (RECORD) {
        record(project, (b) => {
          b.layout[s.key] = { controls, text }
        })
        return
      }
      const recorded = readBaseline()[project]?.layout[s.key]
      const base = recorded && isSettings(s.key) ? { controls: recorded.controls.filter((c) => !ROW_ACTION.test(c.name)), text: rowTextless(recorded.text) } : recorded
      expect(base, `the baseline has ${s.key} for ${project}`).toBeDefined()
      if (!base) return
      expect(controls.filter((c) => c.variant !== null).map((c) => c.name), 'the migrated controls on the surface').toEqual(project === 'phone' && s.phoneClose ? ['Close', ...s.migrated] : s.migrated)
      expect(controls.map((c) => c.name), 'every button and link keeps its accessible name, in order').toEqual(base.controls.map((c) => c.name))
      const migrated = controls.flatMap((c, i) => (c.variant === null ? [] : [{ c, b: base.controls[i] }]))
      expect(migrated.map(({ c }) => `${c.name}: ${c.icons}`), 'migrated controls keep their icons').toEqual(migrated.map(({ b }) => `${b.name}: ${b.icons}`))
      // STU-682: on a coarse pointer (the phone project) a control under the 44px floor is at least 44px tall, so its
      // base height there is floored at 44; desktop keeps every base height exactly.
      const floor = (h: number, c: Control | undefined): number => (project === 'phone' && c?.floored ? Math.max(h, 44) : h)
      const heights = migrated.map(({ c, b }) => ({ name: c.name, base: floor(b.height, c), now: c.height }))
      expect(heights.filter((h) => Math.abs(h.now - h.base) > 1), 'migrated controls more than 1px off their base height').toEqual([])
      const selectionNow = controls.filter((c) => c.selection).map((c) => `${c.name}: ${c.look}, ${c.height}px`)
      const selectionBase = base.controls.flatMap((c, i) => (c.selection ? [`${c.name}: ${c.look}, ${floor(c.height, controls[i])}px`] : []))
      expect(selectionNow, 'selection controls and tabs are untouched').toEqual(selectionBase)
      expect(text, 'labels and status text are untouched').toBe(base.text.replace(REMOVED_ALLOCATIONS_HELP, ''))
    })

    for (const c of migratedCases(s)) {
      test(`button migration preserves surrounding behavior and layout: ${c.key}`, async ({ page }, testInfo) => {
        await s.open(page)
        const seed = s.fill?.[c.name]
        if (seed) await seed(page)
        const saved = s.saved?.[c.name]
        if (saved) await addRoutes(page, saved.routes)
        const pin = s.targets?.[c.name]
        const target = pin ? scopeOf(page, s).getByTestId(pin) : await controlAt(scopeOf(page, s), c.name, c.nth)
        if (pin) {
          await expect(target, `${c.key} is the control with test id ${pin}`).toHaveAttribute('data-testid', pin)
          await expect(target, `${c.key} is named ${c.name}`).toHaveAccessibleName(c.name)
        }
        const project = testInfo.project.name
        const enabled = await target.isEnabled()
        const seen = enabled ? await effectOf(page, target, saved?.row(page), s.asks?.includes(c.name)) : null
        const withoutWishlist = seen && isWishlist(s.key) ? withoutWishlistAdditions(seen, c.name === 'Add wishlist item' || c.name === 'Edit') : seen
        const effect = withoutWishlist && isSettings(s.key) ? withoutTagKindAdditions(withoutWishlist) : withoutWishlist
        await viewportShot(page, `effect-${c.key.replace(/[^a-z0-9]+/gi, '-')}`)
        if (RECORD) {
          record(project, (b) => {
            if (effect) b.effects[c.key] = effect
            else delete b.effects[c.key]
          })
          return
        }
        const recorded = readBaseline()[project]?.effects[c.key]
        const kept = recorded && isWishlist(s.key) ? { ...recorded, fields: recorded.fields.filter((f) => !PRIORITY_SELECT.test(f)) } : recorded
        const trimmed = kept && isSettings(s.key) ? { ...kept, buttons: kept.buttons.filter((n) => !ROW_ACTION.test(n)), rows: kept.rows.map(rowTextless) } : kept
        const base = trimmed && onBody(trimmed, (n) => Math.ceil(n / 2))
        expect(effect === null, `${c.name} is disabled now as it was at the base`).toBe(base === undefined)
        expect(effect && onBody(effect, (n) => n / 2), `activating ${c.name} does what it did at the base`).toEqual(base ?? null)
      })
    }
  }

  /** The pages with a strip that the surfaces above do not show, and the open form for a loan's payment. */
  const STRIP_PAGES: Pick<Surface, 'key' | 'dialog' | 'open'>[] = [
    { key: 'forecast', dialog: false, open: (p) => openPage(p, '/forecast', 'Forecast') },
    { key: 'household', dialog: false, open: (p) => openPage(p, '/accounts/household', 'Accounts', householdViewRoutes(household)) },
    { key: 'allocations-budgets', dialog: false, open: (p) => openPage(p, '/allocations?tab=budgets', 'Plans') },
    {
      key: 'loan-payment-form',
      dialog: true,
      open: async (p) => {
        const api = await openPage(p, '/accounts', 'Accounts', [loanScheduleRoute()], withLoan(household))
        await openFromList(p, housingLoan.name)
        await p.getByRole('button', { name: 'Record payment', exact: true }).click()
        await expect(p.getByTestId('loan-payment-date')).toBeVisible()
        await settle(p)
        return api
      },
    },
  ]
  for (const s of [...SURFACES, ...STRIP_PAGES]) {
    test(`button migration preserves surrounding behavior and layout: ${s.key} positions and widths`, async ({ page }, testInfo) => {
      test.skip(RECORD, 'a recording run only writes the baseline')
      await s.open(page)
      const boxes = await boxesIn(scopeOf(page, s))
      const project = testInfo.project.name
      if (RECORD_BOXES) {
        const all = readBoxes()
        all[project] = byKey({ ...all[project], [s.key]: boxes })
        fs.writeFileSync(BOXES, `${JSON.stringify(byKey(all)).replace(/(\{|\],)("|\[)/g, '$1\n$2')}\n`)
        return
      }
      const base = readBoxes()[project]?.[s.key] ?? []
      expect(boxes.map(([name]) => name), 'the same controls, in order').toEqual(base.map(([name]) => name))
      const moved = boxes.flatMap(([name, ...now], i) => {
        const [, ...was] = base[i]
        return now.some((v, k) => Math.abs(v - was[k]) > 1) ? [`${name}: left, top and width ${now.join(', ')}, was ${was.join(', ')}`] : []
      })
      expect(moved, 'controls more than 1px off their place or width at the base').toEqual([])
    })
  }

  test('button migration preserves surrounding behavior and layout: the page-header primary width', async ({ page }, testInfo) => {
    test.skip(RECORD, 'a recording run only writes the baseline')
    await surface('allocations-recurring').open(page)
    // AC6 as amended for STU-685: the primary sits in PageHeader on the title's row, inside the page content, and nothing scrolls sideways.
    const header = page.getByTestId('page-header')
    await expect(header.getByRole('button', { name: 'Add recurring entry', exact: true })).toHaveCount(1)
    const add = header.getByRole('button', { name: 'Add recurring entry', exact: true })
    const m = await add.evaluate((e) => {
      const root = e.closest('.page') as HTMLElement
      const head = e.closest('[data-testid="page-header"]') as HTMLElement
      const title = (head.querySelector('h1') as HTMLElement).getBoundingClientRect()
      const r = e.getBoundingClientRect()
      const rootBox = root.getBoundingClientRect()
      const rootStyle = getComputedStyle(root)
      return {
        width: r.width,
        left: r.left,
        right: r.right,
        centreY: r.top + r.height / 2,
        title: { top: title.top, bottom: title.bottom },
        contentLeft: rootBox.left + parseFloat(rootStyle.paddingLeft),
        contentRight: rootBox.right - parseFloat(rootStyle.paddingRight),
        header: { scroll: head.scrollWidth, client: head.clientWidth },
        doc: { scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth },
      }
    })
    // It fits beside "Plans" on both projects, so it sits on the title's row: its centre y lies within the h1.
    expect(m.centreY, `Add recurring entry's centre y (${m.centreY}) is at or below the title's top (${m.title.top})`).toBeGreaterThanOrEqual(m.title.top)
    expect(m.centreY, `Add recurring entry's centre y (${m.centreY}) is at or above the title's bottom (${m.title.bottom})`).toBeLessThanOrEqual(m.title.bottom)
    expect(m.left, `Add recurring entry starts inside the page content (left ${m.left}, content left ${m.contentLeft})`).toBeGreaterThanOrEqual(m.contentLeft)
    expect(m.right, `Add recurring entry ends inside the page content (right ${m.right}, content right ${m.contentRight})`).toBeLessThanOrEqual(m.contentRight)
    expect(m.header.scroll, 'the page header does not overflow sideways').toBeLessThanOrEqual(m.header.client)
    expect(m.doc.scroll, 'the document does not overflow sideways').toBeLessThanOrEqual(m.doc.client)
    if (testInfo.project.name === 'desktop') expect(m.width, 'Add recurring entry: width on a desktop').toBeLessThanOrEqual(HEADER_MAX_PX)
    await shot(page, 'header-primary')
  })
})

test.describe('AC7: source has one button path', () => {
  /** Every `.ts`, `.tsx` and `.css` file under frontend/src, as `src/...` paths. */
  const sourceFiles = (dir: string = SRC): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
      const full = path.join(dir, d.name)
      if (d.isDirectory()) return sourceFiles(full)
      return /\.(ts|tsx|css)$/.test(d.name) ? [path.relative(FRONTEND, full)] : []
    })
  /** Every line matching `pattern`, as `file:line: text`. */
  const scan = (pattern: RegExp, files: string[] = sourceFiles()): string[] =>
    files.flatMap((file) =>
      fs
        .readFileSync(path.join(FRONTEND, file), 'utf8')
        .split('\n')
        .flatMap((line, i) => (pattern.test(line) ? [`${file}:${i + 1}: ${line.trim()}`] : [])),
    )
  const BUTTON_FILE = 'src/components/Button.tsx'
  const CSS_FILE = 'src/assets/index.css'
  /** `bg-ok` uses that are not actions: a status dot, a status icon and the mark for money in beside Forecast's chart. */
  const OK_FILLS = [
    { file: CSS_FILE, marker: '@apply bg-ok' },
    { file: 'src/components/forecast/ChartSpace.tsx', marker: '<Mark className="size-3 bg-ok" name="In" />' },
  ]

  test('source has one button path', async ({ page }) => {
    test.skip(RECORD, 'a recording run only writes the baseline')
    const tsx = sourceFiles().filter((f) => /\.tsx?$/.test(f))
    expect(scan(/bg-ink text-paper/), 'bg-ink text-paper').toEqual([])
    expect(scan(/hover:bg-ok\b/), 'hover:bg-ok').toEqual([])
    const okFills = scan(/\bbg-ok\b/)
    expect(okFills.filter((hit) => !OK_FILLS.some((o) => hit.startsWith(`${o.file}:`) && hit.includes(o.marker))), 'bg-ok outside the status dots, the icon and the mark').toEqual([])
    expect(okFills.filter((hit) => /<(button|a|Link)\b|onClick/.test(hit)), 'bg-ok on an action').toEqual([])
    expect(scan(/\bbtn-(primary|secondary|danger)\b/, tsx), 'React elements using btn-primary, btn-secondary or btn-danger').toEqual([])
    const helpers = scan(/\b(const|let|var|function)\s+(buttonClass|primaryButtonClass)\b/).map((h) => h.split(':')[0])
    expect(helpers, 'buttonClass helpers outside Button.tsx').toEqual([BUTTON_FILE])
    // A .btn-* rule kept in index.css would have to name its non-React consumer; there is none, so none is kept.
    expect(scan(/\.btn-[\w-]+/, [CSS_FILE]), '.btn-* rules in index.css').toEqual([])
    const variantFiles = [...new Set(scan(/\bbutton-(primary|secondary|quiet|danger)\b/).map((h) => h.split(':')[0]))].sort()
    expect(variantFiles, 'the variant classes are set only in Button.tsx and defined only in index.css').toEqual([CSS_FILE, BUTTON_FILE].sort())
    await openPage(page, '/transactions', 'Activity')
    await shot(page, 'one-path')
  })
})

test.describe('STU-989: shared controls come from the library', () => {
  /** Each shared part that is React Aria's: its file, the library's part it draws, and that part's path in the library. */
  const MIGRATED = [
    { name: 'Button', file: 'src/components/Button.tsx', draws: 'AriaButton', imported: 'Button as AriaButton', from: 'Button' },
    { name: 'Segment', file: 'src/components/SegmentedControl.tsx', draws: 'ToggleButton', imported: 'ToggleButton', from: 'ToggleButton' },
    { name: 'Swatch', file: 'src/components/SegmentedControl.tsx', draws: 'ToggleButton', imported: 'ToggleButton', from: 'ToggleButton' },
    { name: 'Switch', file: 'src/components/Switch.tsx', draws: 'AriaSwitch', imported: 'Switch as AriaSwitch', from: 'Switch' },
    { name: 'Menu', file: 'src/components/Menu.tsx', draws: 'AriaMenu', imported: 'Menu as AriaMenu', from: 'Menu' },
    { name: 'MenuLink', file: 'src/components/Menu.tsx', draws: 'MenuItem', imported: 'MenuItem', from: 'Menu' },
    { name: 'MenuAction', file: 'src/components/Menu.tsx', draws: 'MenuItem', imported: 'MenuItem', from: 'Menu' },
    { name: 'Tabs', file: 'src/components/Tabs.tsx', draws: 'AriaTabs', imported: 'Tabs as AriaTabs', from: 'Tabs' },
    { name: 'Tab', file: 'src/components/Tabs.tsx', draws: 'AriaTab', imported: 'Tab as AriaTab', from: 'Tabs' },
  ] as const
  /** The parts and links that keep their own code. */
  const OURS = ['src/components/ListSheet.tsx', 'src/components/EmptyState.tsx', 'src/components/Pager.tsx', 'src/components/StatusText.tsx']
  const read = (file: string): string => fs.readFileSync(path.join(FRONTEND, file), 'utf8')

  test('shared controls use their specified parts: source', async () => {
    test.skip(RECORD, 'a recording run only writes the baseline')
    for (const m of MIGRATED) {
      const source = read(m.file)
      const names = [...source.matchAll(new RegExp(`^import \\{ ([^}]*) \\} from 'react-aria-components/${m.from}'$`, 'gm'))].flatMap((found) => found[1].split(', '))
      expect.soft(names, `${m.file} imports ${m.imported}`).toContain(m.imported)
      // The part's own code, up to the next one in the file.
      const own = source.split(/^(?=export )/m).find((code) => new RegExp(`^export (function|const) ${m.name}\\b`).test(code)) ?? ''
      expect.soft(own, `${m.name} draws React Aria's part`).toMatch(new RegExp(`<${m.draws}\\b`))
    }
    for (const file of ['src/components/AccountStatusSwitch.tsx', 'src/pages/Allocations.tsx']) expect.soft(read(file), `${file} uses the shared switch`).toMatch(/^import \{ Switch \} from '[./\w]+\/Switch'$/m)
    for (const file of OURS) expect.soft(read(file), `${file} keeps its own code`).not.toContain('react-aria')
  })

  test('shared controls use their specified parts: Button', async ({ page }) => {
    test.skip(RECORD, 'a recording run only writes the baseline')
    await openPage(page, '/transactions', 'Activity')
    // React Aria marks every element it draws with `data-rac`.
    const buttons = page.locator('button[data-variant]')
    expect(await buttons.count(), 'Buttons on Transactions').toBeGreaterThan(3)
    await expect(page.locator('button[data-variant]:not([data-rac])'), 'Buttons drawn without the library').toHaveCount(0)
    // A link styled as a button stays a plain link.
    await openPage(page, '/', 'Home')
    const links = page.locator('a[data-variant]')
    expect(await links.count(), 'button links on Home').toBeGreaterThan(0)
    await expect(page.locator('a[data-variant][data-rac]'), 'links drawn by the library').toHaveCount(0)
  })

  /** Every one of these is on screen and drawn by the library, which marks each element it draws with `data-rac`. */
  async function drawnByLibrary(what: Locator, name: string, count?: number): Promise<void> {
    await expect(what.first(), `${name} shows`).toBeVisible()
    if (count !== undefined) await expect(what, name).toHaveCount(count)
    expect(await what.evaluateAll((els) => els.filter((e) => !e.hasAttribute('data-rac')).map((e) => e.outerHTML.slice(0, 120))), `${name} drawn without the library`).toEqual([])
  }

  test('shared controls use their specified parts: Segment and Swatch', async ({ page }) => {
    test.skip(RECORD, 'a recording run only writes the baseline')
    await openPage(page, '/forecast', 'Forecast')
    await drawnByLibrary(page.getByRole('group', { name: 'Days ahead' }).locator('button.seg[aria-pressed]'), 'segments', 5)
    await surface('settings-tag').open(page)
    const form = dialogOf(page)
    await drawnByLibrary(form.locator('button.swatch[aria-pressed]'), 'swatches')
    expect(await form.locator('button.swatch').count(), 'the tag form offers colours').toBeGreaterThan(3)
    await drawnByLibrary(form.getByRole('button', { name: /^(Long-lived|Temporary)$/ }), 'the tag kinds', 2)
  })

  for (const c of [
    { name: 'the account form', key: 'account-create', control: 'Account active' },
    { name: 'the budget form', key: 'allocation-create', control: 'Carry over to next period' },
  ]) {
    test(`shared controls use their specified parts: Switch in ${c.name}`, async ({ page }) => {
      test.skip(RECORD, 'a recording run only writes the baseline')
      await surface(c.key).open(page)
      await drawnByLibrary(dialogOf(page).locator('label.switch').filter({ has: page.getByRole('switch', { name: c.control, exact: true }) }), c.control, 1)
    })
  }

  test('shared controls use their specified parts: Menu', async ({ page }) => {
    test.skip(RECORD, 'a recording run only writes the baseline')
    await openPage(page, '/', 'Home')
    await avatarButton(page).click()
    await drawnByLibrary(page.getByRole('menu'), 'the user menu', 1)
    await drawnByLibrary(page.getByRole('menuitem'), 'its items', 3)
  })

  test('shared controls use their specified parts: Tabs', async ({ page }) => {
    test.skip(RECORD, 'a recording run only writes the baseline')
    await openPage(page, '/accounts/household', 'Accounts', householdViewRoutes(household))
    await drawnByLibrary(page.getByRole('tablist'), 'the Household strip', 1)
    await drawnByLibrary(page.getByRole('tab'), 'the Household tabs', 4)
    await openPage(page, '/allocations?tab=recurring', 'Plans')
    await expandDue(page)
    if (onPhone(page)) return
    await drawnByLibrary(page.getByTestId('due-tabs'), 'the due strip', 1)
    await drawnByLibrary(page.getByTestId('due-tabs').getByRole('tab'), 'the due tabs', 5)
  })

  test('button keeps its attributes', async ({ page }) => {
    test.skip(RECORD, 'a recording run only writes the baseline')
    await openPage(page, '/settings', 'Settings')
    await moreButton(page, 'tag Household').click()
    const remove = menuChoice(page, 'Delete')
    await expect(remove.locator('[title]')).toHaveAttribute('title', 'The Household tag cannot be deleted')
    await expect(remove).toHaveAttribute('aria-disabled', 'true')
    await page.keyboard.press('Escape')
    // The first savings goal cannot move up: its button says so with aria-disabled and still takes focus.
    await openPage(page, '/allocations?tab=savings', 'Plans')
    const up = page.getByTestId('ranked-goal-up').first()
    await expect(up).toHaveAttribute('aria-disabled', 'true')
    await expect(up).toHaveJSProperty('disabled', false)
    await up.focus()
    await expect(up).toBeFocused()
  })
})

test.describe('AC8: button preserves native interaction semantics', () => {
  /** Counts the document's submit events in `window.__submits` (capture phase, so every form is seen). */
  const countSubmits = (page: Page): Promise<void> =>
    page.evaluate(() => {
      const w = window as unknown as { __submits: number }
      w.__submits = 0
      document.addEventListener('submit', () => (w.__submits += 1), true)
    })
  const submits = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as { __submits: number }).__submits)
  const openCreateAccount = (page: Page): Promise<ApiMock> =>
    openDialog(page, '/accounts', 'Accounts', (q) => q.getByRole('button', { name: 'Add account', exact: true }), 'Create account', [createAccountRoute(createdAccounts)])

  test('button preserves native interaction semantics: an omitted type is a button and does not submit', async ({ page }) => {
    test.skip(RECORD, 'a recording run only writes the baseline')
    const api = await openCreateAccount(page)
    await countSubmits(page)
    const cancel = dialogOf(page).getByRole('button', { name: 'Cancel', exact: true })
    await expect(cancel).toHaveAttribute('data-variant', 'quiet')
    await expect(cancel).toHaveAttribute('type', 'button')
    expect(await cancel.evaluate((e) => (e as HTMLButtonElement).form !== null), 'Cancel sits inside the account form').toBe(true)
    await dialogOf(page).getByPlaceholder('Enter account name').fill(newAccountInput.name)
    await cancel.click()
    await discard(page)
    await expect(page.getByRole('heading', { name: 'Create account' })).toBeHidden()
    await settle(page)
    expect(await submits(page), 'form submits from Cancel').toBe(0)
    expect(api.count('POST', '/accounts/'), 'accounts saved by Cancel').toBe(0)
    await shot(page, 'native-omitted-type')
  })

  for (const by of ['click', 'Enter', 'Enter in a field'] as const) {
    test(`button preserves native interaction semantics: type submit submits once, by ${by}`, async ({ page }) => {
      test.skip(RECORD, 'a recording run only writes the baseline')
      const api = await openCreateAccount(page)
      await countSubmits(page)
      const create = dialogOf(page).getByRole('button', { name: 'Create account', exact: true })
      await expect(create).toHaveAttribute('data-variant', 'primary')
      await expect(create).toHaveAttribute('type', 'submit')
      const name = dialogOf(page).getByPlaceholder('Enter account name')
      await name.fill(newAccountInput.name)
      if (by === 'click') await create.click()
      else await (by === 'Enter' ? create : name).press('Enter')
      await expect.poll(() => api.count('POST', '/accounts/'), { message: 'accounts saved' }).toBe(1)
      await settle(page)
      expect(await submits(page), 'form submits').toBe(1)
      expect(api.count('POST', '/accounts/'), 'accounts saved once the page settles').toBe(1)
      await shot(page, `native-submit-${by.replaceAll(' ', '-').toLowerCase()}`)
    })
  }

  test('button preserves native interaction semantics: an enabled Button runs its handler once', async ({ page }) => {
    test.skip(RECORD, 'a recording run only writes the baseline')
    await openPage(page, '/transactions', 'Activity')
    // STU-687: one Filters button whose aria-expanded says whether the filters are open.
    const toggle = page.getByRole('button', { name: 'Filters', exact: true })
    await expect(toggle).toHaveAttribute('data-variant', 'secondary')
    await toggle.click()
    await settle(page)
    // The handler flips the filters open; run twice, it would flip them shut again.
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByTestId('transactions-filters')).toBeVisible()
    await shot(page, 'native-handler-once')
  })

  test('button preserves native interaction semantics: a disabled Button runs neither its handler nor a submit', async ({ page }) => {
    test.skip(RECORD, 'a recording run only writes the baseline')
    const api = await openPage(page, '/transactions', 'Activity')
    // An app-disabled Button: the month cannot move past this one.
    const next = page.getByRole('button', { name: 'View next month' })
    await expect(next).toHaveAttribute('data-variant', 'secondary')
    await expect(next).toBeDisabled()
    const url = page.url()
    const before = api.requests().length
    await next.click({ force: true })
    await settle(page)
    expect(page.url(), 'the month did not move').toBe(url)
    expect(api.requests().length, 'requests after clicking a disabled Button').toBe(before)

    // A disabled submit Button: neither a click nor Enter in the form submits.
    const created = await openCreateAccount(page)
    await countSubmits(page)
    const create = dialogOf(page).getByRole('button', { name: 'Create account', exact: true })
    await dialogOf(page).getByPlaceholder('Enter account name').fill(newAccountInput.name)
    await create.evaluate((e) => {
      (e as HTMLButtonElement).disabled = true
    })
    await expect(create).toBeDisabled()
    await create.click({ force: true })
    await dialogOf(page).getByPlaceholder('Enter account name').press('Enter')
    await settle(page)
    expect(await submits(page), 'submits from a disabled submit Button').toBe(0)
    expect(created.count('POST', '/accounts/'), 'accounts saved').toBe(0)
    await viewportShot(page, 'native-disabled')
  })

  test('pending keeps width and focus', async ({ page }) => {
    test.skip(RECORD, 'a recording run only writes the baseline')
    await openCreateAccount(page)
    let reply: () => void = () => undefined
    const held = new Promise<void>((resolve) => (reply = resolve))
    await page.route('**/api/v1/accounts/', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      await held
      return route.fallback()
    })
    await dialogOf(page).getByPlaceholder('Enter account name').fill(newAccountInput.name)
    const create = dialogOf(page).getByTestId('account-form-submit')
    const boxBefore = await create.boundingBox()
    // What is announced, each time it is. The library adds its empty region first and speaks in one of its logs 100 ms later.
    await page.evaluate(() => {
      const w = window as unknown as { announced: string[] }
      w.announced = []
      new MutationObserver((changes) => {
        for (const change of changes)
          for (const node of change.addedNodes)
            if (node instanceof Element && node.parentElement?.closest('[data-live-announcer] [role="log"]')) w.announced.push(node.textContent || node.getAttribute('aria-labelledby') || '')
      }).observe(document.body, { subtree: true, childList: true })
    })
    await create.focus()
    await create.press('Enter')
    await expect(create).toHaveAttribute('aria-disabled', 'true')
    await expect(create).not.toHaveAttribute('disabled', /.*/)
    await expect(create).toBeFocused()
    await expect(create).toHaveAccessibleName('Saving…')
    const box = await create.boundingBox()
    expect([box?.width, box?.height], 'the same width and height').toEqual([boxBefore?.width, boxBefore?.height])
    expect(await create.evaluate((element) => element.getAnimations({ subtree: true }).filter((a) => a instanceof CSSAnimation).length), 'no new animation').toBe(0)
    await expect.poll(() => page.evaluate(() => (window as unknown as { announced: string[] }).announced.length), { message: 'announced' }).toBe(1)
    reply()
    await expect(create).toBeHidden()
    expect(await page.evaluate(() => (window as unknown as { announced: string[] }).announced.length), 'announced once').toBe(1)
  })
})
