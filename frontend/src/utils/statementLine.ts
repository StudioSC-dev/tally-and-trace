import type { Account } from '../store/api'
import { ordinalDay } from '@tally-trace/shared'

/**
 * A card's statement settings as one quiet line: "Statement closes on the 20th · due 21 days later", or what the
 * settings it has allow ("Statement closes on the 20th", the legacy "Statement due every 5th", "Due 21 days after
 * statement close"). Null when it has none of them.
 */
export function statementLine(account: Pick<Account, 'billing_cycle_start' | 'days_until_due_date' | 'due_date'>): string | null {
  const close = account.billing_cycle_start
  const days = account.days_until_due_date
  const later = days != null ? `${days} ${days === 1 ? 'day' : 'days'}` : null
  if (close != null) {
    return later !== null ? `Statement closes on the ${ordinalDay(close)} · due ${later} later` : `Statement closes on the ${ordinalDay(close)}`
  }
  if (account.due_date != null) return `Statement due every ${ordinalDay(account.due_date)}`
  if (later !== null) return `Due ${later} after statement close`
  return null
}
