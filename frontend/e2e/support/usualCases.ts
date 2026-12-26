// STU-992: made-up balances and what is usually spent of them: every sentence Forecast has with usual spending, and
// dollars beside the pesos. Home's small forecast is held to the same ones (STU-997).
import type { CashflowTimeline, SpendingEstimate } from '@tally-trace/shared'
import { balanceWith, dayAfter, estimateOf, forecastOf, planned, spends } from './forecast'
import type { Planned, PlannedLimited } from './forecast'
import { shortDate } from './forecastChart'
import { household } from './fixtures/household'
import type { HouseholdData } from './fixtures/household'

export const TODAY = household.timeline.window_start
/** The made-up day `n`: 0 is today. */
export const day = (n: number): string => dayAfter(TODAY, n)
export const on = (n: number): string => shortDate(day(n))
/** An estimated amount, as the page writes it. */
export const whole = (n: number, sign = '₱'): string => `${n < 0 ? '−' : ''}${sign}${Math.max(Math.round(Math.abs(n)), n < 0 ? 1 : 0).toLocaleString('en-US')}`

export type Estimate = (timeline: CashflowTimeline, query: URLSearchParams) => SpendingEstimate

export const withItems = (opening: number, items: readonly (Planned | PlannedLimited)[], data: HouseholdData = household): HouseholdData => ({ ...data, timeline: forecastOf(data.timeline, opening, items) })
/** `data` with dollars of its own beside the pesos. */
export const withDollars = (data: HouseholdData, opening: number, items: readonly Planned[]): HouseholdData => ({ ...data, timeline: forecastOf(data.timeline, opening, items, 'USD') })
export const RENT = planned(day(12), 'Rent', -15_000)
export const SALARY = planned(day(16), 'Salary', 42_500)
/** On schedule it never goes below ₱5,000. */
export const DATA = withItems(20_000, [RENT, SALARY])

export const spread = (i: number): number => 250.25 * Math.sqrt(i + 1)
/** `perDay` is spent every day, in pesos. */
export const daily = (perDay: number, more: Parameters<typeof spends>[1] = {}, extra: Parameters<typeof estimateOf>[2] = {}): Estimate => (timeline) =>
  estimateOf([spends('PHP', more)], [balanceWith(timeline, 'PHP', (i) => perDay * (i + 1) + 0.37, spread)], extra)
/** It leaves ₱2,399.63 before the salary. */
export const FINE = daily(200)
/** It leaves −₱1,500.37 before the salary: below zero from the day the rent is paid. */
export const SHORT = daily(406.25)

// On schedule the rent leaves −₱3,000 on day 12, and the salary comes on day 16.
const short = withItems(12_000, [RENT, SALARY])
const red = `Rent leaves it at −₱3,000.00. The next income is 4 days later. The largest bills up to then: Rent ₱15,000.00.`
export const SENTENCES: { what: string; data: HouseholdData; estimate: Estimate; look: 'danger' | 'warn' | 'ok'; title: string; text: string }[] = [
  { what: 'short now', data: withItems(-500, [SALARY]), estimate: SHORT, look: 'danger', title: 'Short now', text: 'The balance is −₱500.00. The lowest point is −₱500.00, now.' },
  {
    what: 'short now, lifted today, and below zero again with usual spending',
    data: withItems(-500, [planned(day(0), 'Refund', 3_000)]),
    estimate: daily(200),
    look: 'danger',
    title: 'Short now',
    text: 'The balance is −₱500.00. The lowest point is −₱500.00, now.',
  },
  { what: 'on schedule, and earlier with usual spending', data: short, estimate: daily(1_500), look: 'danger', title: `Will run short on ${on(12)}`, text: `${red} With your usual spending, it could be as early as ${on(7)}.` },
  { what: 'on schedule, and today with usual spending', data: short, estimate: daily(12_500), look: 'danger', title: `Will run short on ${on(12)}`, text: `${red} With your usual spending, it could be as early as today.` },
  { what: 'on schedule, and the same day with usual spending', data: short, estimate: daily(200), look: 'danger', title: `Will run short on ${on(12)}`, text: red },
  {
    // The rent goes out before the pay of its day, so no day ends below zero until the estimate does, later.
    what: 'on schedule, and later with usual spending',
    data: withItems(12_000, [RENT, { ...SALARY, date: RENT.date }, planned(day(20), 'Tuition', -36_000)]),
    estimate: daily(200),
    look: 'danger',
    title: `Will run short on ${on(12)}`,
    text: 'Rent leaves it at −₱3,000.00. Income arrives later that day. The largest bills up to then: Rent ₱15,000.00.',
  },
  { what: 'only with usual spending', data: DATA, estimate: SHORT, look: 'warn', title: `Could run short: about −₱1,500 on ${on(15)}`, text: `Scheduled items alone stay above zero. With your usual spending on top, it first dips below zero on ${on(12)}.` },
  { what: 'only with usual spending, today', data: withItems(300, [planned(day(1), 'Salary', 42_500)]), estimate: daily(400), look: 'warn', title: 'Could run short: about −₱100 today', text: 'Scheduled items alone stay above zero. With your usual spending on top, it first dips below zero today.' },
  { what: 'nothing scheduled', data: withItems(9_000, []), estimate: daily(150), look: 'ok', title: 'On track', text: `Nothing is scheduled in this period. With your usual spending, the lowest point is about ₱4,500 on ${on(29)}.` },
  { what: 'on track', data: DATA, estimate: FINE, look: 'ok', title: 'On track', text: `With your usual spending, the lowest point is about ₱1,800 on ${on(15)}.` },
  { what: 'on track from now', data: withItems(9_000, [planned(day(0), 'Salary', 42_500)]), estimate: daily(50), look: 'ok', title: 'On track', text: 'With your usual spending, the lowest point is about ₱9,000, now.' },
]

export const inDollars = planned(day(20), 'Hosting', -60, { currency: 'USD' })
export const both = withDollars(DATA, 100, [inDollars])
/** Dollars go below zero with ₱2 spent a day: it is −$20.50 at the end. */
export const pair =
  (dollars: Parameters<typeof spends>[1] = {}, perDay = 2): Estimate =>
  (t, q) => {
    const pesos = FINE(t, q)
    return estimateOf([...pesos.by_currency, spends('USD', dollars)], [...pesos.balances, balanceWith(t, 'USD', (i) => perDay * (i + 1) + 0.5, () => 5)])
  }
