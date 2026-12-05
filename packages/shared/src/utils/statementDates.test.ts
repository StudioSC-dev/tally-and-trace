import { describe, expect, it } from 'vitest'
import type { StatementDatesReport } from '../types/api'
import { datesBounds, datesSourceText, needsHistoryAck, previewLines, statementPeriodText } from './statementDates'

describe('statementPeriodText', () => {
  it('period text with due', () => {
    expect(statementPeriodText({ period_start: '2026-10-04', close_date: '2026-11-02', due_date: '2026-11-23' })).toBe('Oct 4 – Nov 2 · due Nov 23')
    expect(statementPeriodText({ period_start: '2026-10-04', close_date: '2026-11-02' })).toBe('Oct 4 – Nov 2')
    expect(statementPeriodText({ period_start: '2026-12-03', close_date: '2027-01-02', due_date: '2027-01-23' })).toBe(
      'Dec 3, 2026 – Jan 2, 2027 · due Jan 23',
    )
  })
})

describe('datesSourceText', () => {
  it('source text for override and usual', () => {
    const usual = { close_overridden: false, start_overridden: false, period_start: '2026-10-03', close_date: '2026-11-02' }
    expect(datesSourceText(usual)).toBe('Usual dates')
    expect(datesSourceText({ ...usual, close_overridden: true, close_date: '2026-10-03', period_start: '2026-09-03' })).toBe('Closed Oct 3 from your statement')
    expect(datesSourceText({ ...usual, start_overridden: true, period_start: '2026-07-02' })).toBe('Started Jul 2 from your statement')
  })
})

describe('datesBounds', () => {
  it('is 7 days either way, kept in the month', () => {
    expect(datesBounds('2026-10-02')).toEqual({ min: '2026-10-01', max: '2026-10-09' })
    expect(datesBounds('2026-10-15')).toEqual({ min: '2026-10-08', max: '2026-10-22' })
    expect(datesBounds('2026-02-28')).toEqual({ min: '2026-02-21', max: '2026-02-28' })
  })
})

const report = (over: Partial<StatementDatesReport> = {}): StatementDatesReport => ({
  card_id: 1,
  dry_run: true,
  changed: true,
  refused: false,
  reasons: [],
  close_date_before: '2026-10-02',
  close_date_after: '2026-10-03',
  period_start: '2026-09-03',
  usual_start: '2026-09-03',
  usual_close: '2026-10-02',
  statements: [
    {
      close_before: '2026-10-02',
      close_after: '2026-10-03',
      period_start_before: '2026-09-03',
      period_start_after: '2026-09-03',
      total_before: 1000,
      total_after: 1250.5,
      line_count_before: 4,
      line_count_after: 5,
      reconciled: false,
      paid: false,
      needs_acknowledgement: false,
    },
  ],
  moved_rows: [],
  redated_installment_rows: [],
  rekeyed: { due: 0, minimum: 0, reconciliation: 0 },
  needs_acknowledgement: false,
  history_shift_accepted: false,
  ...over,
})

describe('previewLines and needsHistoryAck', () => {
  it('lists the new close and the moved totals', () => {
    expect(previewLines(report())).toEqual(['Closes Oct 3 instead of Oct 2.', 'Statement closing Oct 3: 1,000.00 to 1,250.50 (4 lines to 5).'])
  })

  it('gives the reasons of a refusal and says when nothing changes', () => {
    expect(previewLines(report({ refused: true, reasons: ['out_of_range'] }))).toEqual(['out_of_range'])
    expect(previewLines(report({ changed: false }))).toEqual(['Nothing changes.'])
  })

  it('asks for acknowledgement when the server says so, unless refused', () => {
    expect(needsHistoryAck(report())).toBe(false)
    expect(needsHistoryAck(report({ needs_acknowledgement: true }))).toBe(true)
    expect(needsHistoryAck(report({ needs_acknowledgement: true, refused: true }))).toBe(false)
  })
})
