import type { StatementDatesInput, StatementDatesReport } from '@tally-trace/shared'

/** What the two date inputs hold. `usual` is "Go back to the usual dates": both go back to the card's own. */
export interface DatesDraft {
  start: string
  close: string
  usual: boolean
}

/**
 * The request for a draft. A field the user did not change is left out (unchanged on the server);
 * going back to the usual dates sends null for both.
 */
export function datesRequest(
  draft: DatesDraft,
  initial: { start: string; close: string },
  options: { dryRun: boolean; acceptHistoryShift: boolean },
): StatementDatesInput {
  const flags = { dry_run: options.dryRun, accept_history_shift: options.acceptHistoryShift }
  if (draft.usual) return { start: null, close: null, ...flags }
  return {
    ...(draft.start !== initial.start ? { start: draft.start } : {}),
    ...(draft.close !== initial.close ? { close: draft.close } : {}),
    ...flags,
  }
}

/** A 409 whose body is a refused report; any other failure is not one. */
export function statementDatesRefusal(error: unknown): StatementDatesReport | null {
  const failure = error as { status?: unknown; data?: unknown } | undefined
  if (failure?.status !== 409 || typeof failure.data !== 'object' || failure.data === null) return null
  const body = failure.data as Partial<StatementDatesReport>
  return body.refused === true && Array.isArray(body.reasons) ? (body as StatementDatesReport) : null
}
