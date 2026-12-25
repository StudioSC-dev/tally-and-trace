import { addDays, shortDay, transactionDate, wallDay } from '@tally-trace/shared'
import type { CurrencyCode, Transaction } from '@tally-trace/shared'
import { formatAmount } from './amount'

/** One currency's posted income less its posted expenses on a day, in whole centavos. */
export interface DayTotal {
  currency: CurrencyCode
  centavos: number
}

/**
 * What the rows of one day come to: posted income less posted expenses, each currency on its own and `first` before the
 * others. A transfer (its fee included) and a row that isn't posted count for nothing. Empty when no row counts.
 */
export function dayTotals(rows: readonly Transaction[], first: CurrencyCode): DayTotal[] {
  const totals = new Map<CurrencyCode, number>()
  for (const row of rows) {
    if (!row.is_posted || row.transaction_type === 'transfer') continue
    const currency = row.currency as CurrencyCode
    // Centavos before adding: a sum of fractions drifts.
    const centavos = Math.round(row.amount * 100)
    totals.set(currency, (totals.get(currency) ?? 0) + (row.transaction_type === 'credit' ? centavos : -centavos))
  }
  return [...totals]
    .map(([currency, centavos]) => ({ currency, centavos }))
    .sort((a, b) => Number(b.currency === first) - Number(a.currency === first))
}

/** "−₱1,250.00", "+₱500.00", or "₱0.00" when both sides are equal. */
export function dayTotalText({ centavos, currency }: DayTotal): string {
  return formatAmount(centavos < 0 ? 'negative' : 'in', centavos / 100, currency)
}

/** "Mar 28", with the year when it isn't this one. */
export const dayText = (day: string, today: string): string => (day === '' ? 'Invalid date' : shortDay(day, today))

/** A day's heading: "Today", "Yesterday", "Tomorrow", or its date. */
export function dayHeading(day: string, today: string): string {
  if (day === today) return 'Today'
  if (day === addDays(today, -1)) return 'Yesterday'
  if (day === addDays(today, 1)) return 'Tomorrow'
  return dayText(day, today)
}

/** The days a page of rows cuts, whose other rows may be on the page before or after it: their totals wouldn't be whole. */
export function cutDays(rows: readonly Transaction[], { offset, total }: { offset: number; total: number }): ReadonlySet<string> {
  const cut = new Set<string>()
  const [firstRow] = rows
  const lastRow = rows[rows.length - 1]
  if (firstRow && offset > 0) cut.add(wallDay(transactionDate(firstRow)))
  if (lastRow && total > offset + rows.length) cut.add(wallDay(transactionDate(lastRow)))
  return cut
}
