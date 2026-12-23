import { oneOf, positiveId } from '../utils/search'

/** The choices Home's address carries; month is the default period (STU-971). */
export const readHome = (raw: Record<string, unknown>): { period?: 'week' | 'year'; tag?: number } => ({
  period: oneOf(raw.period, ['week', 'year'] as const),
  tag: positiveId(raw.tag),
})
