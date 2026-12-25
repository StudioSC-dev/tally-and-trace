// What `horizon` adds to a made-up forecast, as the server does it (backend/app/services/timeline_facts.py, STU-977).
import type { CashflowGroup, CashflowShortfallFacts, CashflowTimeline, CashflowTimelineCurrencyRow, CashflowTimelineEvent, CurrencyCode, CurrencyEstimate, CurrencyEstimateFigures, EstimatedBalance, FxRate, LimitedTimelineEvent, SpendingEstimate } from '@tally-trace/shared'
import { queryRoute } from './mockApi'
import type { ApiRoute } from './mockApi'

type Event = CashflowTimelineCurrencyRow['events'][number]

/** The day `count` days after `iso`. */
export const dayAfter = (iso: string, count: number): string => new Date(Date.parse(iso) + count * 86_400_000).toISOString().slice(0, 10)

/** The cash it moves, signed. */
const moves = (e: Event): number => (e.view === 'limited' ? e.cash_delta : e.amount)
const isIncome = (e: Event): boolean => (e.view === 'limited' ? e.kind === 'income' : e.type === 'income')
const isBill = (e: Event): boolean => (e.view === 'limited' ? e.kind === 'expense' : e.type === 'expense' || e.source === 'statement')
const daysBetween = (from: string, to: string): number => (Date.parse(to) - Date.parse(from)) / 86_400_000

function factsOf({ events, shortfalls }: CashflowTimelineCurrencyRow): CashflowShortfallFacts {
  if (events.length === 0) return { status: 'no_events' }
  const at = events.findIndex((e) => e.running_balance < 0)
  if (at < 0) return { status: 'no_shortfall' }
  const short = events[at]
  const income = events.slice(at + 1).find((e) => moves(e) > 0 && isIncome(e))
  const name = (e: Event): string | null => (e.view === 'limited' ? e.display_name : e.name)
  return {
    status: 'shortfall',
    first: {
      ...(shortfalls[0] ?? { date: short.date, name: name(short) ?? '', balance_after: short.running_balance, currency: 'PHP' }),
      days_until_income: income ? daysBetween(short.date, income.date) : null,
      bills: events
        .slice(0, at + 1)
        .filter((e) => moves(e) < 0 && isBill(e))
        .sort((a, b) => moves(a) - moves(b))
        .slice(0, 3)
        .map((e) => ({ date: e.date, name: name(e), amount: -moves(e) })),
    },
  }
}

/** The date six months on, or the last of its month where that has no such day. */
export function sixMonthsOn(iso: string): string {
  const [year, month, date] = iso.slice(0, 10).split('-').map(Number)
  const last = new Date(Date.UTC(year, month + 6, 0)).getUTCDate()
  return new Date(Date.UTC(year, month + 5, Math.min(date, last))).toISOString().slice(0, 10)
}

/** The timeline's days from its first one to the last that `horizon` names. */
export function withHorizon(timeline: CashflowTimeline, horizon: string): CashflowTimeline {
  const first = timeline.window_start.slice(0, 10)
  const named = /^(30|60|90)d$/.exec(horizon)?.[1]
  const last = named ? dayAfter(first, Number(named) - 1) : horizon === '6m' ? sixMonthsOn(first) : horizon === 'eoy' ? `${first.slice(0, 4)}-12-31` : null
  if (last === null) throw new Error(`no such horizon: ${horizon}`)
  const count = daysBetween(first, last) + 1
  const days = Array.from({ length: count }, (_, i) => dayAfter(first, i))
  const grouping = count <= 30 ? 'day' : last <= sixMonthsOn(first) ? 'week' : 'month'
  const spans: string[][] = []
  // A week is Monday to Sunday and a month the calendar's, cut to the period.
  for (const day of days) {
    if (spans.length === 0 || grouping === 'day' || (grouping === 'week' ? new Date(day).getUTCDay() === 1 : day.endsWith('-01'))) spans.push([])
    spans[spans.length - 1].push(day)
  }
  const cents = (amounts: number[]): number => Math.round(amounts.reduce((sum, a) => sum + a, 0) * 100) / 100
  return {
    ...timeline,
    // For so many days the server names the day after their last.
    window_end: named ? timeline.window_end : last,
    ends_today: count === 1,
    grouping,
    by_currency: timeline.by_currency.map((row) => {
      let balance = row.opening_balance
      return {
        ...row,
        groups: spans.map((span): CashflowGroup => {
          const moved = row.events.filter((e) => span.includes(e.date.slice(0, 10))).map(moves)
          return { start: span[0], end: span[span.length - 1], money_in: cents(moved.filter((a) => a > 0)), money_out: cents(moved.filter((a) => a < 0).map((a) => -a)) }
        }),
        daily_balances: days.map((date) => {
          balance = row.events.filter((e) => e.date.slice(0, 10) === date).at(-1)?.running_balance ?? balance
          return { date, balance }
        }),
        shortfall_facts: factsOf(row),
      }
    }),
  }
}

const rounded = (amount: number): number => Math.round(amount * 100) / 100

/** What is usually spent in a currency (STU-992). */
export const spends = (currency: CurrencyCode, more: Partial<CurrencyEstimateFigures> = {}): CurrencyEstimateFigures => {
  const status = more.status ?? 'ok'
  return {
    currency,
    status,
    counts_by_default: status === 'ok',
    months_used: status === 'ok' ? 9 : 2,
    everyday_level: 11_200,
    one_off_share: 900,
    one_offs: [],
    categories: [],
    left_out: [],
    monthly_repeats: [],
    months: [],
    notes: [],
    ...more,
    purchases: { total: 12_100, cash: 12_100, cards_in_period: 0, still_owed_on_cards: 0, absorbed: 0, unconverted: 0, ...more.purchases },
  }
}

/** The days of a balance less what is spent of it: `gone(i)` by the end of day `i`, give or take `off(i)`. */
export function balanceWith(timeline: CashflowTimeline, currency: CurrencyCode, gone: (i: number) => number, off: (i: number) => number = () => 0): EstimatedBalance {
  const row = timeline.by_currency.find((r) => r.currency === currency)
  if (!row?.daily_balances) throw new Error(`the timeline has no days in ${currency}`)
  const days = row.daily_balances.map(({ date, balance }, i) => {
    const estimated = rounded(balance - gone(i))
    return { date, estimated, low: rounded(estimated - off(i)), high: Math.min(rounded(estimated + off(i)), balance) }
  })
  const below = (key: 'estimated' | 'low'): string | null => days.find((d) => d[key] < 0)?.date ?? null
  const planned = row.shortfall || row.daily_balances.some(({ balance }) => balance < 0)
  return { currency, days, estimated_below_zero_on: below('estimated'), low_below_zero_on: below('low'), estimate_only_shortfall: below('estimated') !== null && !planned }
}

export const estimateOf = (by_currency: CurrencyEstimate[], balances: EstimatedBalance[], { adjust = 0, rates = [] }: { adjust?: number; rates?: FxRate[] } = {}): SpendingEstimate => ({
  adjust,
  by_currency,
  balances,
  fx: { rates, unconverted_count: 0 },
})

/** What the server says of a person without a full month of entries, or with a tag chosen: nothing counts. */
const nothingCounts = ({ by_currency }: CashflowTimeline, q: URLSearchParams): SpendingEstimate =>
  estimateOf(by_currency.map(({ currency }) => (q.has('tag') ? { currency, status: 'not_available', reason: 'tag', counts_by_default: false } : { currency, status: 'not_enough_history', starts_on: null, counts_by_default: false })), [])

/**
 * Answers `GET /forecast/timeline` with `timeline`, and with what a horizon adds when one is asked for. `estimate` is
 * what is usually spent, for a timeline that has its days. Without it nothing counts.
 */
export const timelineRoute = (
  timeline: CashflowTimeline | ((query: URLSearchParams) => CashflowTimeline),
  estimate: (timeline: CashflowTimeline, query: URLSearchParams) => SpendingEstimate = nothingCounts,
): ApiRoute =>
  queryRoute<CashflowTimeline>('GET', '/forecast/timeline', (q) => {
    const answer = typeof timeline === 'function' ? timeline(q) : timeline
    const horizon = q.get('horizon')
    if (horizon === null) {
      if (q.has('estimate')) throw new Error('the server refuses estimate without a horizon')
      return answer
    }
    if (q.has('days')) throw new Error('the server refuses horizon and days together')
    const full = withHorizon(answer, horizon)
    return q.get('estimate') === 'true' ? { ...full, estimate: estimate(full, q) } : full
  })

export type Planned = Omit<CashflowTimelineEvent, 'running_balance' | 'event_id'>
export type PlannedLimited = Omit<LimitedTimelineEvent, 'running_balance'>

/** A made-up recurring entry on `date`: money in above zero, money out below it. */
export const planned = (date: string, name: string, amount: number, extra: Partial<Planned> = {}): Planned => ({
  date,
  name,
  amount,
  type: amount < 0 ? 'expense' : 'income',
  source: 'budget_entry',
  source_id: 9000,
  currency: 'PHP',
  ...extra,
})

/**
 * `base` with its pesos replaced: `opening`, then `items` in date order, each with the balance after it. Another
 * `currency` gets a row of its own beside them.
 */
export function forecastOf(base: CashflowTimeline, opening: number, items: readonly (Planned | PlannedLimited)[], currency: CurrencyCode = 'PHP'): CashflowTimeline {
  let running = opening
  const events: Event[] = [...items]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((item, i) => {
      running = Math.round((running + (item.view === 'limited' ? item.cash_delta : item.amount)) * 100) / 100
      return item.view === 'limited' ? { ...item, running_balance: running } : { ...item, event_id: `h${i}`, running_balance: running }
    })
  const lowest = Math.min(opening, ...events.map((e) => e.running_balance))
  const shortfalls = events
    .filter((e) => e.running_balance < 0)
    .map((e) => ({ date: e.date, name: (e.view === 'limited' ? e.display_name : e.name) ?? '', balance_after: e.running_balance, currency }))
  const body = {
    opening_balance: opening,
    lowest_balance: lowest,
    // As the server says it: no date when nothing goes below what there is now.
    trough_date: lowest < opening ? (events.find((e) => e.running_balance === lowest)?.date ?? null) : null,
    closing_balance: running,
    shortfall: shortfalls.length > 0,
    shortfalls,
    events,
  }
  if (currency !== 'PHP') {
    const row: CashflowTimelineCurrencyRow = { ...base.by_currency[0], account_shortfalls: [], overflow_moves: [], ...body, currency }
    return { ...base, currencies: [...base.currencies, currency], by_currency: [...base.by_currency, row] }
  }
  return { ...base, ...body, by_currency: base.by_currency.map((row) => (row.currency === 'PHP' ? { ...row, ...body } : row)) }
}
