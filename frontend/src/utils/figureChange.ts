// How a figure of Home's lead has moved (STU-994), in words, from the comparison's own numbers.
import type { ComparedFigure, ComparisonBlock } from '@tally-trace/shared'
import { CURRENCY_CONFIGS, formatCurrency } from './currency'
import type { CurrencyCode } from './currency'

export interface ChangeLine {
  text: string
  /** `null` when nothing moved, or nothing could be compared. */
  direction: 'up' | 'down' | null
  /** The figure on screen holds accounts the change doesn't. */
  householdLeftOut: boolean
  /** The server could not compare: a sentence, which may take a second line. */
  blocked: boolean
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** The same day a year before `day` (`YYYY-MM-DD`): 28 February for 29 February. */
const aYearBefore = (day: string): string => `${Number(day.slice(0, 4)) - 1}-${day.slice(5) === '02-29' ? '02-28' : day.slice(5)}`

/** "Mar 12, 2025" when a full year is on record; else the compared day ends the first month, written "Oct 2025". */
export function sinceDate(comparedDay: string, today: string): string {
  const [year = 0, month = 1, day = 1] = comparedDay.split('-').map(Number)
  return comparedDay === aYearBefore(today) ? `${MONTHS[month - 1]} ${day}, ${year}` : `${MONTHS[month - 1]} ${year}`
}

/** A magnitude in whole units, "₱84,507". */
function wholeUnits(amount: number, currency: CurrencyCode): string {
  const { decimalPlaces, decimalSeparator } = CURRENCY_CONFIGS[currency]
  const text = formatCurrency(amount, currency)
  return decimalPlaces === 0 ? text : text.replace(`${decimalSeparator}${'0'.repeat(decimalPlaces)}`, '')
}

const REASONS: Record<ComparisonBlock | 'both', string> = {
  closed_with_balance: 'An account was closed with a balance left.',
  currency_changed: 'An account\'s currency was changed.',
  both: 'An account was closed with a balance left, and a currency was changed.',
}

/** Two amounts that agree to the cent. */
export const sameCents = (a: number, b: number): boolean => Math.round(a * 100) === Math.round(b * 100)

/**
 * The line under one figure. `headline` is the same figure as the snapshot shows it, `today` and `comparedDay` the
 * reply's own days. `null` when the reply gives nothing to say.
 */
export function changeLine(figure: ComparedFigure, headline: number, comparedDay: string, today: string, currency: CurrencyCode): ChangeLine | null {
  const since = sinceDate(comparedDay, today)
  const [first, second] = figure.blocked_by
  if (first) {
    return { text: `Can't compare with ${since}. ${REASONS[second ? 'both' : first]}`, direction: null, householdLeftOut: false, blocked: true }
  }
  const { now, then, change } = figure
  if (now === null || then === null || change === null) return null
  const householdLeftOut = !sameCents(headline, now)
  // Halves go up in size, whatever the sign.
  const size = Math.round(Math.abs(change))
  if (size === 0) return { text: `No change since ${since}`, direction: null, householdLeftOut, blocked: false }
  let percentage = ''
  if (now > 0 && then > 0) {
    const share = (Math.abs(change) / then) * 100
    percentage = share < 1 ? ' (under 1%)' : ` (${Math.round(share)}%)`
  }
  const direction = change > 0 ? 'up' : 'down'
  return { text: `${direction === 'up' ? 'Up' : 'Down'} ${wholeUnits(size, currency)}${percentage} since ${since}`, direction, householdLeftOut, blocked: false }
}
