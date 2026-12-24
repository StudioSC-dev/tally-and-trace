// The Edit dates dialog's content for each phase, rendered to static markup (the frontend has no DOM
// test environment), and the request it builds for a draft.
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { StatementDatesReport } from '@tally-trace/shared'

vi.mock('../store/api', () => ({ useStatementDatesMutation: () => [vi.fn()] }))
vi.mock('../store/outbox', () => ({ newOutboxId: () => 'key' }))

const { StatementDatesView } = await import('./StatementDatesDialog')
const { datesRequest } = await import('../utils/statementDates')
type Phase = import('./StatementDatesDialog').DatesPhase
type Draft = import('../utils/statementDates').DatesDraft

// The owner's case: usual close day 2. The Oct statement starts Oct 4 because Sep closed on Oct 3.
const report = (over: Partial<StatementDatesReport> = {}): StatementDatesReport => ({
  card_id: 5,
  dry_run: true,
  changed: true,
  refused: false,
  reasons: [],
  close_date_before: '2026-11-02',
  close_date_after: '2026-11-02',
  period_start: '2026-10-04',
  usual_start: '2026-10-03',
  usual_close: '2026-11-02',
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
  moved_rows: [
    { transaction_id: 11, day: '2026-10-03', description: 'Grocery run', amount: -250.5, from_close: '2026-10-02', to_close: '2026-10-03' },
  ],
  redated_installment_rows: [],
  rekeyed: { due: 0, minimum: 0, reconciliation: 0 },
  needs_acknowledgement: false,
  history_shift_accepted: false,
  ...over,
})

const draft: Draft = { start: '2026-10-04', close: '2026-11-02', usual: false }

const render = (phase: Phase, ack = false, over: Partial<Draft> = {}) =>
  renderToStaticMarkup(
    <StatementDatesView
      phase={phase}
      draft={{ ...draft, ...over }}
      usualStart="2026-10-03"
      usualClose="2026-11-02"
      currency="PHP"
      ack={ack}
      titleId="t"
      edited
      onStart={() => undefined}
      onClose={() => undefined}
      onUsual={() => undefined}
      onAck={() => undefined}
      onSave={() => undefined}
      onCancel={() => undefined}
      onRetry={() => undefined}
    />,
  )

const confirmDisabled = (html: string) => /<button[^>]*data-testid="statement-dates-confirm"[^>]*>/.exec(html)?.[0].includes(' disabled=""') ?? null

describe('StatementDatesView', () => {
  it('preview lists moved rows and totals', () => {
    const html = render({ kind: 'review', report: report() })
    expect(html).toContain('What moves')
    expect(html).toContain('Grocery run')
    expect(html).toContain('moves from the Oct 2 statement to the Oct 3 one')
    expect(html).not.toContain('Statement closing')
    expect(html).toMatch(/Closing Oct 3: [^<]*1,000\.00[^<]* to [^<]*1,250\.50/)
    expect(html).toContain('A start of Oct 4 means the Sep statement closed on Oct 3.')
    expect(html).toContain('Save dates')
    expect(html).toContain('Go back to the usual dates')
    expect(confirmDisabled(html)).toBe(false)
  })

  // The dialog itself (tick, Save dates, the request body) is exercised in e2e/statement-dates.spec.ts.
  it.each([
    ['reconciled', { reconciled: true }],
    ['paid', { paid: true }],
  ] as const)('view gates Save on the acknowledgement for history shifts (%s)', (_name, flag) => {
    const base = report()
    const shifted = report({
      needs_acknowledgement: true,
      statements: base.statements.map((s) => ({ ...s, ...flag, needs_acknowledgement: true })),
    })
    const unticked = render({ kind: 'review', report: shifted }, false)
    expect(unticked).toContain('data-testid="statement-dates-ack"')
    expect(confirmDisabled(unticked)).toBe(true)
    expect(confirmDisabled(render({ kind: 'review', report: shifted }, true))).toBe(false)
    // No history shift: no checkbox, and Save is open.
    const plain = render({ kind: 'review', report: base })
    expect(plain).not.toContain('statement-dates-ack"')
    expect(confirmDisabled(plain)).toBe(false)
  })

  it('a moved row with no stored rate shows the charge in its own currency', () => {
    const html = render({
      kind: 'review',
      report: report({
        moved_rows: [
          { transaction_id: 12, day: '2026-10-03', description: 'Hotel', amount: null, original_amount: 120, original_currency: 'USD', from_close: '2026-10-02', to_close: '2026-10-03' },
        ],
      }),
    })
    expect(html).toContain('Hotel')
    expect(html).toMatch(/120\.00[^<]*\(no exchange rate yet\) moves from the Oct 2 statement to the Oct 3 one/)
  })

  it('a refused report shows its reasons and cannot be saved', () => {
    const html = render({ kind: 'refused', report: report({ refused: true, reasons: ['The close must stay in its month.'] }) })
    expect(html).toContain('The close must stay in its month.')
    expect(confirmDisabled(html)).toBe(true)
  })
})

describe('datesRequest', () => {
  const initial = { start: '2026-10-04', close: '2026-11-02' }

  it('go back sends nulls', () => {
    const request = datesRequest({ start: '2026-10-03', close: '2026-11-02', usual: true }, initial, { dryRun: false, acceptHistoryShift: false })
    expect(request).toEqual({ start: null, close: null, dry_run: false, accept_history_shift: false })
    expect('start' in request && request.start === null && request.close === null).toBe(true)
  })

  it('sends only the changed field and the save flags', () => {
    expect(datesRequest({ ...draft, close: '2026-11-03' }, initial, { dryRun: true, acceptHistoryShift: false })).toEqual({
      close: '2026-11-03',
      dry_run: true,
      accept_history_shift: false,
    })
    expect(datesRequest({ ...draft, start: '2026-10-05' }, initial, { dryRun: false, acceptHistoryShift: true })).toEqual({
      start: '2026-10-05',
      dry_run: false,
      accept_history_shift: true,
    })
  })
})
