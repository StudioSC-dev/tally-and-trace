// The scheduled items of a long forecast, by month (STU-992).
import { timelineEventAmount } from '@tally-trace/shared'
import type { CashflowTimelineCurrencyRow } from '@tally-trace/shared'

export interface ItemMonth<T> {
  /** `2027-04`. */
  key: string
  /** `April 2027`. */
  name: string
  events: T[]
  /** What its items add up to, in and out, both above zero. */
  moneyIn: number
  moneyOut: number
}

/** Adds in hundredths, so the sum has no more digits than its parts. */
const sumOf = (amounts: readonly number[]): number => amounts.reduce((sum, amount) => sum + Math.round(amount * 100), 0) / 100

/** The months that have items, in the order the items come. */
export function monthsOf<T extends CashflowTimelineCurrencyRow['events'][number]>(events: readonly T[]): ItemMonth<T>[] {
  const months = new Map<string, T[]>()
  for (const event of events) {
    const key = event.date.slice(0, 7)
    months.set(key, [...(months.get(key) ?? []), event])
  }
  return [...months].map(([key, own]) => {
    const amounts = own.map(timelineEventAmount)
    return {
      key,
      name: new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${key}-01T00:00:00Z`)),
      events: own,
      moneyIn: sumOf(amounts.filter((amount) => amount > 0)),
      moneyOut: sumOf(amounts.filter((amount) => amount < 0).map((amount) => -amount)),
    }
  })
}
