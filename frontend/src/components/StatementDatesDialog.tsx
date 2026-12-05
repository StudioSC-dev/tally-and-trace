import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { addDays, datesBounds, needsHistoryAck, previewLines } from '@tally-trace/shared'
import type { StatementDatesInput, StatementDatesReport } from '@tally-trace/shared'
import { Button } from './Button'
import { useStatementDatesMutation } from '../store/api'
import { newOutboxId } from '../store/outbox'
import { apiErrorMessage } from '../utils/apiError'
import { formatCurrency } from '../utils/currency'
import type { CurrencyCode } from '../utils/currency'
import { formatSigned } from '../utils/amount'
import { formatCoded } from '../utils/fx'

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAY = /^\d{4}-\d{2}-\d{2}$/

/** "Oct 4" for a `YYYY-MM-DD` day; anything else as it is. */
const dayLabel = (value: string): string =>
  DAY.test(value) ? `${MONTHS[Number(value.slice(5, 7)) - 1] ?? ''} ${Number(value.slice(8, 10))}` : value

/** A moved row's amount: the card's currency, or the charge's own with a note when it has no stored rate. */
function movedAmount(row: StatementDatesReport['moved_rows'][number], currency: CurrencyCode): string {
  if (row.amount !== null) return formatSigned(row.amount, currency)
  if (row.original_amount == null || !row.original_currency) return 'a foreign charge (no exchange rate yet)'
  return `${formatCoded(row.original_amount, row.original_currency as CurrencyCode)} (no exchange rate yet)`
}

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

/** Where the dialog is. */
export type DatesPhase =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'review'; report: StatementDatesReport }
  | { kind: 'applying'; report: StatementDatesReport }
  | { kind: 'refused'; report: StatementDatesReport }
  | { kind: 'error'; message: string; retry: 'check' | 'apply'; report: StatementDatesReport | null }

interface ViewProps {
  phase: DatesPhase
  draft: DatesDraft
  /** The usual start and close of this statement, which bound the inputs. */
  usualStart: string
  usualClose: string
  currency: CurrencyCode
  ack: boolean
  titleId: string
  /** The draft differs from what the statement has now. */
  edited: boolean
  onStart: (value: string) => void
  onClose: (value: string) => void
  onUsual: () => void
  onAck: (value: boolean) => void
  onSave: () => void
  onCancel: () => void
  onRetry: () => void
}

/** The month the previous statement is named for: the one before the month this statement starts in. */
function previousMonthName(usualStart: string): string {
  const month = Number(usualStart.slice(5, 7))
  return MONTHS[(month + 10) % 12] ?? ''
}

/** The dialog's content for one phase. Presentational: the dialog owns the state and the calls. */
export function StatementDatesView(props: ViewProps) {
  const { phase, draft, usualStart, usualClose, currency, ack, titleId, edited } = props
  const report = 'report' in phase ? phase.report : null
  const needsAck = report !== null && !report.refused && needsHistoryAck(report)
  const busy = phase.kind === 'applying'
  const canSave = phase.kind === 'review' && report !== null && report.changed && (!needsAck || ack)
  const closeBounds = datesBounds(usualClose)
  // The start is the day after the previous close, which keeps to the bounds of its usual close.
  const previousUsualClose = DAY.test(usualStart) ? addDays(usualStart, -1) : usualStart
  const startBounds = datesBounds(previousUsualClose)
  const startMin = DAY.test(startBounds.min) ? addDays(startBounds.min, 1) : startBounds.min
  const startMax = DAY.test(startBounds.max) ? addDays(startBounds.max, 1) : startBounds.max
  const previousClose = DAY.test(draft.start) ? addDays(draft.start, -1) : ''
  // The moved rows and the totals have their own lists above; the rest of the plain lines (installment
  // months re-dated, printed figures that move, "Nothing changes.") follow them.
  const lines = (report && !report.refused ? previewLines(report) : []).filter(
    (line) => !line.startsWith('Statement closing') && !/ to another statement\.$/.test(line),
  )
  return (
    <>
      <h2 id={titleId} className="text-lg font-semibold text-ink">Edit dates</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <label className="text-sm font-semibold text-ink" htmlFor={`${titleId}-start`}>
            Starts
            {previousClose && <span className="font-normal text-muted"> (previous statement closed {dayLabel(previousClose)})</span>}
          </label>
          <input
            id={`${titleId}-start`}
            type="date"
            min={startMin}
            max={startMax}
            value={draft.start}
            disabled={busy}
            onChange={(event) => props.onStart(event.target.value)}
            className="input-field focus-ring w-full"
            data-testid="statement-dates-start"
          />
        </div>
        <div className="space-y-1">
          <label className="text-sm font-semibold text-ink" htmlFor={`${titleId}-close`}>Closes</label>
          <input
            id={`${titleId}-close`}
            type="date"
            min={closeBounds.min}
            max={closeBounds.max}
            value={draft.close}
            disabled={busy}
            onChange={(event) => props.onClose(event.target.value)}
            className="input-field focus-ring w-full"
            data-testid="statement-dates-close"
          />
        </div>
      </div>
      {previousClose && (
        <p className="text-xs text-muted" data-testid="statement-dates-note">
          A start of {dayLabel(draft.start)} means the {previousMonthName(usualStart)} statement closed on {dayLabel(previousClose)}.
        </p>
      )}

      {phase.kind === 'checking' && (
        <p className="text-sm text-muted" role="status" data-testid="statement-dates-checking">Checking what moves…</p>
      )}
      {phase.kind === 'idle' && !edited && (
        <p className="text-sm text-muted" data-testid="statement-dates-idle">Change a date to see what moves.</p>
      )}

      {report && !report.refused && (
        <div className="space-y-3" data-testid="statement-dates-preview">
          {report.moved_rows.length > 0 && (
            <div className="space-y-1" data-testid="statement-dates-moved">
              <p className="text-sm font-semibold text-ink">What moves</p>
              <ul className="list-disc space-y-1 pl-5 text-sm text-ink">
                {report.moved_rows.map((row) => (
                  <li key={row.transaction_id} data-testid="statement-dates-moved-row">
                    {dayLabel(row.day)} · {row.description} · {movedAmount(row, currency)} moves from the {dayLabel(row.from_close)} statement to the {dayLabel(row.to_close)} one
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="space-y-1" data-testid="statement-dates-totals">
            <p className="text-sm font-semibold text-ink">Totals</p>
            <ul className="list-disc space-y-1 pl-5 text-sm text-ink">
              {report.statements.map((statement) => (
                <li key={statement.close_after} data-testid="statement-dates-total" data-close={statement.close_after}>
                  Closing {dayLabel(statement.close_after)}: {formatCurrency(statement.total_before, currency)} → {formatCurrency(statement.total_after, currency)}
                </li>
              ))}
            </ul>
          </div>
          {lines.length > 0 && (
            <ul className="list-disc space-y-1 pl-5 text-sm text-body" data-testid="statement-dates-lines">
              {lines.map((line) => <li key={line}>{line}</li>)}
            </ul>
          )}
        </div>
      )}

      {phase.kind === 'refused' && (
        <div className="space-y-2" data-testid="statement-dates-refused">
          <p className="text-sm font-semibold text-danger">These dates cannot be saved.</p>
          <ul className="list-disc space-y-1 pl-5 text-sm text-ink" role="alert" data-testid="statement-dates-reasons">
            {phase.report.reasons.map((reason) => <li key={reason}>{reason}</li>)}
          </ul>
        </div>
      )}
      {phase.kind === 'error' && (
        <p className="text-sm text-danger" role="alert" data-testid="statement-dates-error">{phase.message}</p>
      )}

      {(phase.kind === 'review' || phase.kind === 'applying') && needsAck && (
        <label className="flex items-start gap-2 text-sm text-ink cursor-pointer" data-testid="statement-dates-ack-label">
          <input
            type="checkbox"
            className="mt-0.5 h-5 w-5 border-line text-ink focus-ring"
            checked={ack}
            disabled={busy}
            onChange={(event) => props.onAck(event.target.checked)}
            data-testid="statement-dates-ack"
          />
          <span>I understand past statements will change</span>
        </label>
      )}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="quiet" onClick={props.onUsual} disabled={busy} className="min-h-11 sm:mr-auto" data-testid="statement-dates-usual">
          Go back to the usual dates
        </Button>
        <Button variant="quiet" onClick={props.onCancel} disabled={busy} className="min-h-11" data-testid="statement-dates-cancel">
          Cancel
        </Button>
        {phase.kind === 'error' ? (
          <Button variant="primary" onClick={props.onRetry} className="min-h-11" data-testid="statement-dates-retry">
            Try again
          </Button>
        ) : (
          <Button variant="primary" onClick={props.onSave} disabled={!canSave} className="min-h-11" data-testid="statement-dates-confirm">
            {busy ? 'Saving…' : 'Save dates'}
          </Button>
        )}
      </div>
    </>
  )
}

interface Props {
  accountId: number
  currency: CurrencyCode
  /** The close that names the statement (or the open cycle) in the API. */
  closeDate: string
  periodStart: string
  usualStart: string
  usualClose: string
  onClose: () => void
}

/**
 * Edit the printed start and close of one statement (STU-827). Every change of a date asks the API
 * for a preview; Save dates sends the same request as a save. A reconciled or paid statement
 * that would change needs the checkbox first. "Go back to the usual dates" previews the usual start
 * and close and saves them as nulls. Rendered through a portal; while open the app root is `inert`
 * and focus goes back to the opener on close.
 */
export function StatementDatesDialog({ accountId, currency, closeDate, periodStart, usualStart, usualClose, onClose }: Props) {
  const titleId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const [send] = useStatementDatesMutation()
  const initial = { start: periodStart, close: closeDate }
  const [draft, setDraft] = useState<DatesDraft>({ ...initial, usual: false })
  const [phase, setPhase] = useState<DatesPhase>({ kind: 'idle' })
  const [ack, setAck] = useState(false)
  // One key per checked report: Try again after an unknown outcome replays the same save.
  const keyRef = useRef(newOutboxId())
  const attempt = useRef(0)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const applyingRef = useRef(false)
  applyingRef.current = phase.kind === 'applying'

  const openerRef = useRef<Element | null>(null)
  useLayoutEffect(() => {
    openerRef.current ??= document.activeElement
  }, [])

  useEffect(() => {
    const opener = openerRef.current instanceof HTMLElement ? openerRef.current : null
    const root = document.getElementById('root')
    root?.setAttribute('inert', '')
    dialogRef.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      if (!applyingRef.current) onCloseRef.current()
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      attempt.current += 1
      root?.removeAttribute('inert')
      if (opener?.isConnected) opener.focus()
    }
  }, [])

  const edited = draft.usual || draft.start !== initial.start || draft.close !== initial.close

  const check = async (next: DatesDraft) => {
    const mine = ++attempt.current
    keyRef.current = newOutboxId()
    setAck(false)
    const nothing = !next.usual && next.start === initial.start && next.close === initial.close
    if (nothing || !DAY.test(next.start) || !DAY.test(next.close)) {
      setPhase({ kind: 'idle' })
      return
    }
    setPhase({ kind: 'checking' })
    try {
      const report = await send({
        accountId,
        closeDate,
        data: datesRequest(next, initial, { dryRun: true, acceptHistoryShift: false }),
      }).unwrap()
      if (mine !== attempt.current) return
      setPhase(report.refused ? { kind: 'refused', report } : { kind: 'review', report })
    } catch (error) {
      if (mine !== attempt.current) return
      const refusal = statementDatesRefusal(error)
      setPhase(
        refusal
          ? { kind: 'refused', report: refusal }
          : { kind: 'error', message: apiErrorMessage(error) || 'Could not check these dates. Try again.', retry: 'check', report: null },
      )
    }
  }

  const apply = async (report: StatementDatesReport) => {
    const mine = ++attempt.current
    setPhase({ kind: 'applying', report })
    try {
      await send({
        accountId,
        closeDate,
        data: datesRequest(draft, initial, { dryRun: false, acceptHistoryShift: needsHistoryAck(report) }),
        idempotencyKey: keyRef.current,
      }).unwrap()
      if (mine === attempt.current) onCloseRef.current()
    } catch (error) {
      if (mine !== attempt.current) return
      const refusal = statementDatesRefusal(error)
      setPhase(
        refusal
          ? { kind: 'refused', report: refusal }
          : { kind: 'error', message: apiErrorMessage(error) || 'Could not save these dates. Try again.', retry: 'apply', report },
      )
    }
  }

  const change = (next: DatesDraft) => {
    setDraft(next)
    void check(next)
  }

  const trapTab = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return
    const items = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
    const first = items[0]
    const last = items[items.length - 1]
    if (!first || !last) {
      event.preventDefault()
      dialogRef.current?.focus()
      return
    }
    const active = document.activeElement
    if (!dialogRef.current?.contains(active) || active === dialogRef.current) {
      event.preventDefault()
      ;(event.shiftKey ? last : first).focus()
    } else if (event.shiftKey && active === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && active === last) {
      event.preventDefault()
      first.focus()
    }
  }

  const retry = () => {
    if (phase.kind !== 'error') return
    if (phase.retry === 'apply' && phase.report) void apply(phase.report)
    else void check(draft)
  }

  return createPortal(
    <div className="fixed inset-0 z-[60] overflow-y-auto bg-scrim/60 px-4 py-6" data-testid="statement-dates-overlay">
      <div className="flex min-h-full items-center justify-center">
        <div
          ref={dialogRef}
          tabIndex={-1}
          className="w-full max-w-lg space-y-4 border border-line bg-surface p-5 sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-busy={phase.kind === 'checking' || phase.kind === 'applying' ? 'true' : undefined}
          data-testid="statement-dates-dialog"
          onKeyDown={trapTab}
        >
          <StatementDatesView
            phase={phase}
            draft={draft}
            usualStart={usualStart}
            usualClose={usualClose}
            currency={currency}
            ack={ack}
            titleId={titleId}
            edited={edited}
            onStart={(value) => change({ ...draft, start: value, usual: false })}
            onClose={(value) => change({ ...draft, close: value, usual: false })}
            onUsual={() => change({ start: usualStart, close: usualClose, usual: true })}
            onAck={setAck}
            onSave={() => phase.kind === 'review' && void apply(phase.report)}
            onCancel={onClose}
            onRetry={retry}
          />
        </div>
      </div>
    </div>,
    document.body,
  )
}
