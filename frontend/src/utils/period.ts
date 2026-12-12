/**
 * The Transactions list's automatic period (STU-825): a calendar month, or a whole calendar year. The page keeps one
 * anchor, the first day of a month, and these turn it into the period shown, its range and its steps. `today` is the
 * browser's local calendar, as the month stepper reads it; a year is never shown past today's.
 */
export type Period = 'month' | 'year'

/**
 * A local calendar day with the year set exactly: `new Date(year, month, day)` reads years 0–99 as 1900–1999, and a
 * custom start can be typed in any year. Month and day may overflow, as with `new Date`.
 */
const localDay = (year: number, month: number, day: number): Date => {
  const date = new Date(2000, 0, 1)
  date.setFullYear(year, month, day)
  return date
}

const monthStart = (date: Date): Date => localDay(date.getFullYear(), date.getMonth(), 1)

const isSameMonth = (a: Date, b: Date): boolean => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth()

/** The year Year shows for an anchor: the anchor's own year, capped at today's (a start in 2028 shows this year). */
export const shownYear = (anchor: Date, today: Date): number => Math.min(anchor.getFullYear(), today.getFullYear())

/** The first and last day of the period shown: the anchor's month, or 1 January to 31 December of the shown year. */
export const periodRange = (period: Period, anchor: Date, today: Date): { start: Date; end: Date } => {
  if (period === 'year') {
    const year = shownYear(anchor, today)
    return { start: localDay(year, 0, 1), end: localDay(year, 11, 31) }
  }
  return { start: monthStart(anchor), end: localDay(anchor.getFullYear(), anchor.getMonth() + 1, 0) }
}

/** Whether next is spent: the anchor is today's month in Month, or the shown year is today's in Year. */
export const isLatestPeriod = (period: Period, anchor: Date, today: Date): boolean =>
  period === 'year' ? shownYear(anchor, today) >= today.getFullYear() : isSameMonth(anchor, today)

/** The anchor one month or one year before or after. Next from the latest period keeps the anchor. */
export const stepPeriod = (period: Period, anchor: Date, direction: 'prev' | 'next', today: Date): Date => {
  if (direction === 'next' && isLatestPeriod(period, anchor, today)) {
    return anchor
  }
  const offset = direction === 'next' ? 1 : -1
  if (period === 'year') {
    return localDay(shownYear(anchor, today) + offset, 0, 1)
  }
  return localDay(anchor.getFullYear(), anchor.getMonth() + offset, 1)
}

/**
 * The anchor after switching to `to`. Year keeps the year shown (capped at today's); Month goes to today's month in
 * today's year and to January in an earlier one.
 */
export const switchPeriod = (to: Period, anchor: Date, today: Date): Date => {
  const year = shownYear(anchor, today)
  if (to === 'year') {
    return localDay(year, 0, 1)
  }
  return year === today.getFullYear() ? monthStart(today) : localDay(year, 0, 1)
}
