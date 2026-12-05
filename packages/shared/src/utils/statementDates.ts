import type { StatementDatesReport, StatementPeriodFields } from '../types/api'
import { daysInMonth } from './recurrence'

/**
 * Per-statement dates (STU-827): the period and source texts of a card statement, the bounds of
 * its date inputs, and the lines of a dates-change preview. Days are `YYYY-MM-DD` strings.
 */

const DAY = /^\d{4}-\d{2}-\d{2}$/
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** How far a printed close may sit from the usual one. */
const BOUND_DAYS = 7

const pad = (value: number): string => String(value).padStart(2, '0')

/** "Oct 4", or "Oct 4, 2026" with the year; an unreadable day as it is. */
function short(value: string, withYear: boolean): string {
  if (!DAY.test(value)) return value
  const label = `${MONTHS[Number(value.slice(5, 7)) - 1] ?? value.slice(5, 7)} ${Number(value.slice(8, 10))}`
  return withYear ? `${label}, ${value.slice(0, 4)}` : label
}

/**
 * A statement's period and due day: "Oct 4 – Nov 2 · due Nov 23". The year is added to both
 * ends when the period crosses a year, and to the due when it falls in another year than the close.
 */
export function statementPeriodText(args: { period_start: string; close_date: string; due_date?: string | null }): string {
  const crosses = args.period_start.slice(0, 4) !== args.close_date.slice(0, 4)
  const range = `${short(args.period_start, crosses)} – ${short(args.close_date, crosses)}`
  if (!args.due_date) return range
  const dueYear = args.due_date.slice(0, 4) !== args.close_date.slice(0, 4)
  return `${range} · due ${short(args.due_date, dueYear)}`
}

/**
 * Where a statement's dates came from: "Usual dates", "Closed Oct 3 from your statement",
 * "Started Jul 2 from your statement", or both.
 */
export function datesSourceText(
  args: Pick<StatementPeriodFields, 'close_overridden' | 'start_overridden' | 'period_start'> & { close_date: string },
): string {
  if (args.close_overridden && args.start_overridden) {
    return `Started ${short(args.period_start, false)} and closed ${short(args.close_date, false)} from your statement`
  }
  if (args.close_overridden) return `Closed ${short(args.close_date, false)} from your statement`
  if (args.start_overridden) return `Started ${short(args.period_start, false)} from your statement`
  return 'Usual dates'
}

/**
 * The earliest and latest day a date input takes for a statement whose usual close is
 * `usualClose`: 7 days either way, kept in the usual close's month.
 */
export function datesBounds(usualClose: string): { min: string; max: string } {
  if (!DAY.test(usualClose)) return { min: usualClose, max: usualClose }
  const year = Number(usualClose.slice(0, 4))
  const month = Number(usualClose.slice(5, 7))
  const day = Number(usualClose.slice(8, 10))
  const first = Math.max(1, day - BOUND_DAYS)
  const last = Math.min(daysInMonth(year, month), day + BOUND_DAYS)
  const prefix = `${usualClose.slice(0, 4)}-${pad(month)}`
  return { min: `${prefix}-${pad(first)}`, max: `${prefix}-${pad(last)}` }
}

function amount(value: number): string {
  return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

/**
 * The plain-language lines of a dates-change preview: why it is refused, or the new close,
 * each statement whose total moves, the rows that change statement, the installment rows
 * that are re-dated and the printed figures that move with their statement.
 */
export function previewLines(report: StatementDatesReport): string[] {
  if (report.refused) return report.reasons.length > 0 ? [...report.reasons] : ['These dates cannot be saved.']
  if (!report.changed) return ['Nothing changes.']
  const lines: string[] = []
  if (report.close_date_before !== report.close_date_after) {
    lines.push(`Closes ${short(report.close_date_after, false)} instead of ${short(report.close_date_before, false)}.`)
  }
  for (const statement of report.statements) {
    const close = short(statement.close_after, false)
    if (statement.total_before !== statement.total_after || statement.line_count_before !== statement.line_count_after) {
      lines.push(
        `Statement closing ${close}: ${amount(statement.total_before)} to ${amount(statement.total_after)} (${plural(statement.line_count_before, 'line', 'lines')} to ${statement.line_count_after}).`,
      )
    }
  }
  if (report.moved_rows.length > 0) {
    lines.push(`${plural(report.moved_rows.length, 'transaction moves', 'transactions move')} to another statement.`)
  }
  if (report.redated_installment_rows.length > 0) {
    lines.push(`${plural(report.redated_installment_rows.length, 'installment month is', 'installment months are')} re-dated.`)
  }
  const { due, minimum, reconciliation } = report.rekeyed
  if (due > 0) lines.push(`${plural(due, 'printed due day moves', 'printed due days move')} with its statement.`)
  if (minimum > 0) lines.push(`${plural(minimum, 'minimum due moves', 'minimum dues move')} with its statement.`)
  if (reconciliation > 0) lines.push(`${plural(reconciliation, 'reconciliation moves', 'reconciliations move')} with its statement.`)
  return lines
}

/**
 * Whether saving needs the user's acknowledgement: the preview is accepted and a reconciled
 * or paid statement would hold other rows or another total.
 */
export function needsHistoryAck(report: StatementDatesReport): boolean {
  if (report.refused || !report.changed) return false
  return report.statements.some(
    (statement) =>
      (statement.reconciled || statement.paid) &&
      (statement.total_before !== statement.total_after || statement.line_count_before !== statement.line_count_after),
  )
}
