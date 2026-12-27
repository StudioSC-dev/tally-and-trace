// STU-991: Forecast, for the test every page takes: its states, and its actions, listed by name for the five rules. Every
// figure is made up.
import { expect } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { avatarButton } from './avatarMenu'
import { balanceWith, dayAfter, estimateOf, forecastOf, planned, spends, timelineRoute } from './forecast'
import { HOUSEHOLD_TODAY, household, mockHousehold, withMainAccount } from './fixtures/household'
import type { HouseholdData } from './fixtures/household'
import type { CashflowTimeline, EstimateSettings, SpendingEstimate } from '@tally-trace/shared'
import { addRoutes, apiRoute, errorRoute } from './mockApi'
import type { ActionRule, RuleCase } from './pageRules'
import type { PageCase, PageState } from './pageStates'
import { chooseCurrency } from './forecastChart'
import { labelOf } from './switch'
import { adjustButton, CHOSEN, FULL, openUsualWindow, saveButton, SETTINGS, settingsWith, slider, total, usualServer, usualWindow } from './usualWindow'
import { chooseTag, openTagFilter, tagField, tagFilterRule } from './tagFilter'

const day = (n: number): string => dayAfter(HOUSEHOLD_TODAY, n)
const MONTHS = Array.from({ length: 14 }, (_, i) => planned(day(i * 2 + 1), i % 7 === 6 ? 'Salary' : `Bill ${i + 1}`, i % 7 === 6 ? 42_500 : -(1_200.5 + i * 400)))
const withPesos = (items = MONTHS, opening = 18_000): HouseholdData => ({ ...household, timeline: forecastOf(household.timeline, opening, items) })
/** The row an account that doesn't count leaves: no account in it, and nothing scheduled. */
const UNCOUNTED: HouseholdData = { ...household, timeline: { ...household.timeline, by_currency: [{ ...withPesos([], 0).timeline.by_currency[0], by_account: [] }] } }

/** ₱150 of usual spending a day, which counts (STU-992). */
const usual = (timeline: CashflowTimeline): SpendingEstimate => estimateOf([spends('PHP')], [balanceWith(timeline, 'PHP', (i) => 150 * (i + 1), (i) => 300 * Math.sqrt(i + 1))])

/** Shows Forecast, with `path` never answered or refused. */
async function show(page: Page, data: HouseholdData, path: string, state: PageState, estimate?: typeof usual, address = '/forecast'): Promise<void> {
  await mockHousehold(page, data)
  await addRoutes(page, [timelineRoute(data.timeline, estimate)])
  if (state === 'error') await addRoutes(page, [errorRoute('GET', path, 500, 'boom')])
  // Never answered, so the page stays in its loading state.
  if (state === 'loading') await page.route((url) => url.pathname === `/api/v1${path}`, () => undefined)
  await page.goto(address)
  await expect(page.getByRole('heading', { level: 1, name: 'Forecast' })).toBeVisible({ timeout: 15_000 })
}

/** What the window has a line of every kind for. */
const full: typeof usual = (timeline) => ({ ...usual(timeline), by_currency: [FULL()] })
const everyList = (page: Page): Record<string, Locator> =>
  Object.fromEntries(['usual-categories', 'usual-one-offs', 'usual-repeats', 'usual-choices', 'usual-reasons'].map((list) => [list, page.getByTestId(list)]))

const outline = (page: Page): Locator => page.getByTestId('forecast-outline')
const words = (page: Page): Locator => page.getByText('Not enough to forecast yet')
const toYearEnd = (page: Page): Locator => page.getByRole('button', { name: 'End of 2026', exact: true })

export const FORECAST_CASES: readonly PageCase[] = [
  {
    name: 'forecast',
    open: (page, state) => show(page, withPesos([], 9_000), '/forecast/timeline', state),
    proof: {
      empty: (page) => ({
        'the sentence': page.getByText('Nothing is scheduled in this period'),
        'the four figures': page.getByTestId('forecast-figures'),
        'the flat line': page.getByTestId('chart-balance'),
        'the items message': page.getByText('No income or payables scheduled in this window.'),
      }),
      loading: (page) => ({ 'the outline': outline(page), 'the figures outline': page.getByTestId('forecast-lowest-pending') }),
      error: (page) => ({ 'the message': page.getByText("Couldn't load the forecast"), 'Try again': page.getByRole('button', { name: 'Try again' }) }),
    },
    figures: (page) => ({
      leading: page.locator('[data-testid="forecast-lowest"], [data-testid="forecast-lowest-pending"], [data-testid="load-failed"]'),
      others: page.locator('[data-testid="forecast-figure"], [data-testid="day-line-balance"], [data-testid="timeline-amount"], [data-testid="timeline-balance"]'),
    }),
  },
  {
    name: 'forecast with usual spending',
    open: (page, state) => show(page, withPesos([], 9_000), '/forecast/timeline', state, usual),
    proof: {
      empty: (page) => ({
        'the sentence': page.getByText('Nothing is scheduled in this period. With your usual spending'),
        'the dashed line': page.locator('.chart-usual path'),
        'the switch': labelOf(page.getByRole('switch', { name: 'Count usual spending' })),
        'the range in words': page.getByText('about 8 in 10 times'),
      }),
      loading: (page) => ({ 'the outline': outline(page), 'the room for the words': page.getByTestId('usual-spending') }),
      error: (page) => ({ 'the message': page.getByText("Couldn't load the forecast"), 'Try again': page.getByRole('button', { name: 'Try again' }) }),
    },
    figures: (page) => ({
      leading: page.locator('[data-testid="forecast-lowest"], [data-testid="forecast-lowest-pending"], [data-testid="load-failed"]'),
      others: page.locator('[data-testid="forecast-figure"], [data-testid="day-line-balance"], [data-testid="usual-words"]'),
    }),
  },
  {
    name: 'forecast to the end of the year',
    open: (page, state) => show(page, withPesos([], 9_000), '/forecast/timeline', state, usual, '/forecast?days=eoy'),
    proof: {
      empty: (page) => ({
        'the period': toYearEnd(page),
        'the bars by month': page.getByText('Money in and out, by month'),
        'the items message': page.getByText('No income or payables scheduled in this window.'),
      }),
      loading: (page) => ({ 'the period': toYearEnd(page), 'the outline': outline(page) }),
      error: (page) => ({ 'the period': toYearEnd(page), 'the message': page.getByText("Couldn't load the forecast"), 'Try again': page.getByRole('button', { name: 'Try again' }) }),
    },
    figures: (page) => ({
      leading: page.locator('[data-testid="forecast-lowest"], [data-testid="forecast-lowest-pending"], [data-testid="load-failed"]'),
      others: page.locator('[data-testid="forecast-figure"], [data-testid="day-line-balance"], [data-testid="usual-words"]'),
    }),
  },
  {
    // The window over the page, before and after its choices are read. Empty: nothing was bought.
    name: 'usual spending window',
    open: async (page, state) => {
      const bare: typeof usual = (timeline) => estimateOf([spends('PHP', { everyday_level: 0, one_off_share: 0 })], [balanceWith(timeline, 'PHP', () => 0)])
      await show(page, withPesos([], 9_000), SETTINGS, state, state === 'empty' ? bare : full)
      if (state === 'empty') await usualServer(page)
      await page.getByTestId('chart-balance').waitFor()
      await adjustButton(page).click()
    },
    proof: {
      empty: (page) => ({ 'the total': total(page), 'the slider': page.locator('.slider-knob'), 'how it is counted': page.getByTestId('usual-how'), 'Use this': saveButton(page) }),
      loading: (page) => ({ 'the outline': page.getByTestId('usual-window-outline'), 'Use this': saveButton(page) }),
      error: (page) => ({ 'the message': usualWindow(page).getByText("Couldn't load your choices"), 'Try again': usualWindow(page).getByRole('button', { name: 'Try again' }) }),
    },
    figures: null,
  },
  {
    name: 'usual spending window with every list',
    open: async (page) => {
      await show(page, withPesos([], 9_000), SETTINGS, 'empty', full)
      await usualServer(page, settingsWith({ entries: CHOSEN, categories_left_out: [{ category_id: 109, name: 'Hobbies' }] }))
      await page.getByTestId('chart-balance').waitFor()
      await openUsualWindow(page)
    },
    proof: { empty: everyList, loading: everyList, error: everyList },
    figures: (page) => ({ leading: total(page), others: page.locator('[data-testid="usual-category-amount"], [data-testid="usual-percent"]') }),
  },
  {
    // Its button waits for the accounts, and goes without them.
    name: 'forecast, no account counts',
    open: (page, state) => show(page, UNCOUNTED, '/accounts/', state),
    proof: {
      empty: (page) => ({ 'the message': words(page), 'its button': page.getByRole('button', { name: 'Add your pay or a bill' }) }),
      loading: (page) => ({ 'the outline': outline(page) }),
      error: (page) => ({ 'the message': words(page) }),
    },
    figures: null,
  },
]

const openForecast = async (page: Page): Promise<void> => {
  const pesos = withPesos()
  const both: HouseholdData = { ...pesos, timeline: forecastOf(pesos.timeline, 100, [planned(day(20), 'Hosting', -220, { currency: 'USD' })], 'USD') }
  await mockHousehold(page, withMainAccount(both))
  await addRoutes(page, [timelineRoute((q) => (q.has('account_id') ? { ...both.timeline, account: { account_id: 11, account_name: 'BPI Payroll', currency: 'PHP' } } : both.timeline), usual), apiRoute<EstimateSettings>('PATCH', '/forecast/estimate-settings', { mode: 'off', adjust: 0, categories_left_out: [], entries: [] })])
  await page.goto('/forecast')
  await page.getByTestId('chart-balance').waitFor()
  await page.waitForLoadState('networkidle')
}

const press = (name: string, sends: number, find: (page: Page) => Locator, how?: ActionRule['press']): ActionRule => ({
  name,
  method: 'GET',
  // What sends nothing is watched for any request at all.
  path: sends > 0 ? /\/forecast\/timeline$/ : /\/api\/v1\//,
  sends,
  open: async (page) => {
    await openForecast(page)
    return find(page)
  },
  press: how,
})

export const FORECAST_RULES: RuleCase = {
  name: 'forecast',
  open: openForecast,
  dialogs: [
    tagFilterRule(openForecast),
    {
      name: 'usual spending window',
      open: async (page) => {
        await openForecast(page)
        await usualServer(page)
      },
      show: openUsualWindow,
      panel: usualWindow,
      close: (page) => usualWindow(page).getByRole('button', { name: 'Close', exact: true }).click(),
      form: { last: (page) => page.getByTestId('usual-how'), main: saveButton },
    },
  ],
  menus: [{ name: 'User menu', button: avatarButton }],
  actions: [
    press('period', 1, (page) => page.getByRole('button', { name: '30 days', exact: true })),
    press('accounts', 1, (page) => page.getByRole('button', { name: 'All cash accounts', exact: true })),
    { ...press('tag', 1, tagField, (page) => chooseTag(page, 'Household')), open: async (page) => {
      await openForecast(page)
      await openTagFilter(page)
      return tagField(page)
    } },
    press('currency', 0, (page) => page.getByTestId('currency-control').getByRole('button', { name: 'USD', exact: true }).or(page.getByTestId('currency-select')).filter({ visible: true }), (page) => chooseCurrency(page, 'USD')),
    press('an item', 0, (page) => page.getByTestId('timeline-date').nth(2)),
    {
      name: 'use this',
      method: 'PATCH',
      path: /\/forecast\/estimate-settings$/,
      open: async (page) => {
        await openForecast(page)
        await usualServer(page)
        await openUsualWindow(page)
        await slider(page).press('ArrowLeft')
        return saveButton(page)
      },
    },
    {
      name: 'usual spending',
      method: 'PATCH',
      path: /\/forecast\/estimate-settings$/,
      open: async (page) => {
        await openForecast(page)
        return labelOf(page.getByRole('switch', { name: 'Count usual spending' }))
      },
    },
    press('show more items', 0, (page) => page.getByTestId('timeline-more')),
    press('a long period', 1, toYearEnd),
    {
      ...press('a month', 0, (page) => page.getByTestId('items-month-toggle').nth(1)),
      open: async (page) => {
        await openForecast(page)
        await toYearEnd(page).click()
        await page.waitForLoadState('networkidle')
        return page.getByTestId('items-month-toggle').nth(1)
      },
    },
  ],
}
