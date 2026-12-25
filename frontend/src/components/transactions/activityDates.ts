// The Activity page's days as it writes them: a filter's day, a period's name, a range's ends.
import { ordinalDay } from '@tally-trace/shared'

export const formatDateWithOrdinal = (date: Date) => {
  if (Number.isNaN(date.getTime())) {
    return 'Invalid date'
  }
  const month = new Intl.DateTimeFormat('en-US', { month: 'short' }).format(date)
  const day = date.getDate()
  const year = date.getFullYear()
  return `${month} ${ordinalDay(day)}, ${year}`
}

export const getMonthStart = (date: Date) => new Date(date.getFullYear(), date.getMonth(), 1)

export const getMonthEnd = (date: Date) => new Date(date.getFullYear(), date.getMonth() + 1, 0)

export const formatMonthYear = (date: Date) =>
  date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })

export const formatDateInput = (date: Date) => {
  const year = date.getFullYear()
  const month = `${date.getMonth() + 1}`.padStart(2, '0')
  const day = `${date.getDate()}`.padStart(2, '0')
  return `${year}-${month}-${day}`
}

export const parseDateInput = (value: string) => {
  const [year, month, day] = value.split('-').map(Number)
  return new Date(year, (month || 1) - 1, day || 1)
}
