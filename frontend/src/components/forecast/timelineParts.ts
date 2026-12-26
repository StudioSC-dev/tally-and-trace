// What a page that shows a forecast reads from the server's figures (STU-991).
import type { AccountShortfall, CashflowTimeline, CashflowTimelineCurrencyRow, CurrencyCode } from '@tally-trace/shared'

/** Not enough to forecast: no account counts in this currency, and nothing is scheduled in it. */
export const isBare = (row: CashflowTimelineCurrencyRow | undefined): boolean => !row || (row.by_account.length === 0 && row.events.length === 0)

/** The funding shortfalls in every currency, whichever one is selected. */
export const fundingShortfallsOf = (timeline: CashflowTimeline | undefined): (AccountShortfall & { currency: CurrencyCode })[] =>
  timeline?.by_currency.flatMap((r) => r.account_shortfalls.map((sf) => ({ ...sf, currency: r.currency }))) ?? []
