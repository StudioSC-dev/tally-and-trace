/**
 * A calendar day as text, "Mar 20", with no timezone shift. `value` is `YYYY-MM-DD`, or a date with a time that starts
 * so. The year is added when it isn't `thisYear`'s (any day of it), and always when that is left out.
 */
export function dayText(value: string, thisYear?: string): string {
  const day = value.slice(0, 10)
  const withYear = thisYear === undefined || day.slice(0, 4) !== thisYear.slice(0, 4)
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC' })
}

/** The same day without its year, for the dates along a chart. */
export const shortDate = (value: string): string => dayText(value, value)

const LONG_FROM_DAYS = 90

/** Whether a period of so many days, its first and last counted, is read by its months. */
export const isLong = (days: number): boolean => days > LONG_FROM_DAYS
