import { addDays } from '@tally-trace/shared'
import type { PayableOrEvent } from '@tally-trace/shared'

/** How far ahead a bill counts as due soon, in days after today. */
const SOON_DAYS = 3

/** How many of the snapshot's `payables` are overdue, and how many of the others are due from `today` to three days on. */
export function billCounts(payables: readonly PayableOrEvent[], today: string): { overdue: number; soon: number } {
  const last = addDays(today, SOON_DAYS)
  let overdue = 0
  let soon = 0
  for (const row of payables) {
    const day = (row.view === 'limited' ? row.date : row.due_date).slice(0, 10)
    if (row.overdue) overdue += 1
    else if (day >= today && day <= last) soon += 1
  }
  return { overdue, soon }
}

/** "3 due soon, 2 overdue", or only the kind there is. Null for none. */
export function billCountText({ overdue, soon }: { overdue: number; soon: number }): string | null {
  const parts = [...(soon > 0 ? [`${soon} due soon`] : []), ...(overdue > 0 ? [`${overdue} overdue`] : [])]
  return parts.length > 0 ? parts.join(', ') : null
}
