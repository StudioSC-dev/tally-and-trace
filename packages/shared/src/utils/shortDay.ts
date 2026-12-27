/** "Mar 15", with the year when it isn't `today`'s. */
export function shortDay(value: string, today: string): string {
  const year = value.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' as const }
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', ...year, timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`))
}
