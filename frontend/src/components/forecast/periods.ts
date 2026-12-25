// The periods Forecast can show (STU-992), by what the address calls them. The server counts their days.
import type { ForecastHorizon } from '@tally-trace/shared'

export type Period = 30 | 60 | 90 | '6m' | 'eoy'

/** What the server calls each. */
export const HORIZONS: Record<Period, ForecastHorizon> = { 30: '30d', 60: '60d', 90: '90d', '6m': '6m', eoy: 'eoy' }

/** The periods in order, each with its name and a shorter one for a phone. `today` is the day in Manila. */
export const periodsFrom = (today: string): { value: Period; name: string; short: string }[] => [
  { value: 30, name: '30 days', short: '30d' },
  { value: 60, name: '60 days', short: '60d' },
  { value: 90, name: '90 days', short: '90d' },
  { value: '6m', name: '6 months', short: '6 mo' },
  { value: 'eoy', name: `End of ${today.slice(0, 4)}`, short: `End ${today.slice(0, 4)}` },
]
