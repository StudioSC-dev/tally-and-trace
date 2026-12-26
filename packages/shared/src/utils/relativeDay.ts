import { formatEntryDate } from './entryDate'
import { wallDay } from './transactionList'

/** How far a wire date is from `today`: "Today", "Yesterday", "3 days ago", "Tomorrow", "In 3 days". */
export function relativeEntryDay(wire: string, today: string): string {
  const day = wallDay(wire)
  if (day === '') return formatEntryDate(wire)
  const ahead = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000)
  if (ahead === 0) return 'Today'
  if (ahead === -1) return 'Yesterday'
  if (ahead === 1) return 'Tomorrow'
  return ahead < 0 ? `${-ahead} days ago` : `In ${ahead} days`
}
