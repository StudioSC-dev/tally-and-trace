// What a page may say of the usual spending in a forecast (STU-992), from the server's figures. A currency's row in
// `by_currency` is about what is spent in it, and its days in `balances` about what is paid from it.
import type { CashflowTimeline, CashflowTimelineCurrencyRow, CurrencyCode, CurrencyEstimate, CurrencyEstimateFigures, EstimatedBalance, EstimatedDay, EstimateMode, SpendingEstimate } from '@tally-trace/shared'
import { dayText } from './calendarDay'

/** One currency's balance with usual spending, as the sentence, the figures and the chart take it. */
export interface UsualBalance {
  days: readonly EstimatedDay[]
  lowest: number
  /** Null: the opening balance is the lowest. */
  lowestOn: string | null
  /** The first day it goes below zero. */
  belowZeroOn: string | null
  /** Only with usual spending does it go below zero: the server says so, never the lines. */
  couldRunShort: boolean
}

/** The estimate of what is spent in `currency`, when it has figures and the timeline has days to show them on. */
export function figuresIn(timeline: CashflowTimeline | undefined, currency: CurrencyCode): { spent: CurrencyEstimateFigures; balance: EstimatedBalance } | null {
  const spent = timeline?.estimate?.by_currency.find((row) => row.currency === currency)
  const balance = timeline?.estimate?.balances.find((row) => row.currency === currency)
  if (!spent || (spent.status !== 'ok' && spent.status !== 'rough_guess') || !balance || balance.days.length === 0) return null
  return { spent, balance }
}

/** Whether a currency with figures counts under `mode`. Three full months are the server's rule, told by the status. */
export const countsUnder = (mode: EstimateMode, status: CurrencyEstimateFigures['status']): boolean => mode === 'on' || (mode === 'default' && status === 'ok')

/** What turning one currency on or off saves, so that no currency with a rough guess comes on by itself, nor goes off with it. */
export const modeFor = (status: CurrencyEstimateFigures['status'], on: boolean): EstimateMode => (status === 'ok' ? (on ? 'default' : 'off') : on ? 'on' : 'default')

/**
 * The balance with usual spending. Its lowest point is the lowest day, or the scheduled one where that is as low or
 * lower: a bill that comes before the pay of its day, or a balance that only rises.
 */
export function usualBalance(row: Pick<CashflowTimelineCurrencyRow, 'lowest_balance' | 'trough_date'>, balance: EstimatedBalance): UsualBalance {
  const least = balance.days.reduce((low, day) => (day.estimated < low.estimated ? day : low))
  const scheduled = row.lowest_balance <= least.estimated
  return {
    days: balance.days,
    lowest: scheduled ? row.lowest_balance : least.estimated,
    lowestOn: scheduled ? row.trough_date : least.date,
    belowZeroOn: balance.estimated_below_zero_on,
    // A balance that starts below zero is short already, though the schedule may lift it on the first day.
    couldRunShort: balance.estimate_only_shortfall && row.lowest_balance >= 0,
  }
}

/** What is usually spent in a month, with the saved adjustment. */
export const aMonth = ({ everyday_level, one_off_share }: CurrencyEstimateFigures, { adjust }: SpendingEstimate): number => (everyday_level + one_off_share) * (1 + adjust / 100)

/** `10% less than usual`, and nothing with no adjustment. */
export const adjustText = (adjust: number): string | null => (adjust === 0 ? null : `${Math.abs(adjust)}% ${adjust < 0 ? 'less' : 'more'} than usual`)

export const monthsText = (count: number): string => `${count} ${count === 1 ? 'month' : 'months'} of history`

/** Why a currency has no usual spending to count. Null when that isn't known. */
export function whyNone(row: CurrencyEstimate | undefined, today: string): string | null {
  if (row?.status === 'not_available') return "Usual spending isn't available while a tag is chosen."
  if (row?.status !== 'not_enough_history') return null
  return row.starts_on === null
    ? 'Usual spending can be counted after one full month of entries.'
    : `Usual spending can be counted from ${dayText(row.starts_on, today)}, after one full month of entries.`
}
