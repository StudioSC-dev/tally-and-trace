import { ordinalDay } from '@tally-trace/shared'

export const formatDateWithOrdinal = (value: Date) => {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'Unknown date'
  const month = new Intl.DateTimeFormat('en-US', { month: 'short' }).format(date)
  const day = date.getDate()
  const year = date.getFullYear()
  return `${month} ${ordinalDay(day)}, ${year}`
}

/** A backend ISO date or datetime ("2026-10-31", "2026-10-31T00:00:00") as a local calendar day. */
export const parseCalendarDay = (iso: string): Date => {
  const [year = 0, month = 1, day = 1] = iso.slice(0, 10).split('-').map(Number)
  return new Date(year, month - 1, day)
}
