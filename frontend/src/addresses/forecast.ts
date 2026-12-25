import { oneOf, positiveId } from '../utils/search'

/** The choices the Forecast address carries; 60 days and the main account are the defaults (STU-971). */
export const readForecast = (raw: Record<string, unknown>): { tag?: number; scope?: 'all'; days?: 30 | 90 | '6m' | 'eoy' } => ({
  tag: positiveId(raw.tag),
  scope: oneOf(raw.scope, ['all'] as const),
  days: oneOf(raw.days, [30, 90, '6m', 'eoy'] as const),
})
