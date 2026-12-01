import { statementCloseDay, statementCycleClose } from './markPaid'
import type { StatementCycleSettings } from './markPaid'
import { ENTRY_NEXT_YEARS_AHEAD, recordDateMax } from './recordDates'
import { daysInMonth } from './recurrence'

/**
 * Buy now, pay later (STU-805): a 0% monthly card installment whose first charge lands on a
 * later statement close than the purchase's own. Days are `YYYY-MM-DD` strings; the close
 * arithmetic is the statement cycle's (`statementCycleClose`), so a close day past a short
 * month's end lands on its last day.
 */

/** How many later closes the First charge choice offers at most. */
export const DEFERRED_CLOSE_COUNT = 3

const DAY = /^\d{4}-\d{2}-\d{2}$/

const pad = (value: number, width = 2): string => String(value).padStart(width, '0')

/**
 * The statement closes a deferred installment's first charge can land on: the `count` closes
 * after the one the purchase day falls in, leaving out any on or before `today` (Manila's) and
 * any past a recurring entry's next-date limit (`ENTRY_NEXT_YEARS_AHEAD` years from `today`,
 * as the API checks it). Empty when the card has no statement cycle or a day is unreadable.
 */
export function deferredCloses(
  card: StatementCycleSettings,
  purchaseDay: string,
  today: string,
  count: number = DEFERRED_CLOSE_COUNT,
): string[] {
  const closeDay = statementCloseDay(card)
  if (closeDay === null || !DAY.test(purchaseDay) || !DAY.test(today)) return []
  const own = statementCycleClose(card, purchaseDay)
  if (own === null) return []
  const latest = recordDateMax(today, ENTRY_NEXT_YEARS_AHEAD)
  let year = Number(own.slice(0, 4))
  let month = Number(own.slice(5, 7))
  const closes: string[] = []
  for (let step = 0; step < count; step += 1) {
    month += 1
    if (month > 12) {
      month = 1
      year += 1
    }
    const close = `${pad(year, 4)}-${pad(month)}-${pad(Math.min(closeDay, daysInMonth(year, month)))}`
    if (close > today && close <= latest) closes.push(close)
  }
  return closes
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * A First charge choice's label: "Jan 5", with the year ("Jan 5, 2028") when it is not
 * `today`'s year. An unreadable day is returned as it is.
 */
export function firstChargeLabel(day: string, today: string): string {
  if (!DAY.test(day)) return day
  const label = `${MONTHS[Number(day.slice(5, 7)) - 1] ?? day.slice(5, 7)} ${Number(day.slice(8, 10))}`
  return day.slice(0, 4) === today.slice(0, 4) ? label : `${label}, ${day.slice(0, 4)}`
}
