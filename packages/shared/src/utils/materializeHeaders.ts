import type { MaterializeOutcome, OccurrenceOutcome } from '../types/api'

/** Anything with a case-insensitive `get`, which is what `Headers` is. */
export interface HeaderReader {
  get(name: string): string | null
}

const OUTCOMES: readonly OccurrenceOutcome[] = ['created', 'posted_pending', 'already_posted']

/**
 * The `X-Occurrence-*` headers of a materialise response. Absent headers read as
 * no outcome, no recorded day, nothing skipped; `X-Occurrences-Skipped` is a
 * comma-separated list of days.
 */
export function readMaterializeHeaders(headers: HeaderReader): Omit<MaterializeOutcome, 'transaction'> {
  const outcome = headers.get('X-Occurrence-Outcome')
  const count = Number.parseInt(headers.get('X-Occurrences-Skipped-Count') ?? '', 10)
  const skipped = (headers.get('X-Occurrences-Skipped') ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value !== '')
  return {
    outcome: OUTCOMES.find((known) => known === outcome) ?? null,
    recorded: headers.get('X-Occurrence-Recorded'),
    skippedCount: Number.isFinite(count) && count > 0 ? count : 0,
    skipped,
  }
}
