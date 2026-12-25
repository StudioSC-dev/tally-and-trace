import { useState } from 'react'
import type { ReactNode } from 'react'
import { datesSourceText, statementPeriodText } from '@tally-trace/shared'
import type { MinimumDue, MinimumDueAssumption } from '@tally-trace/shared'
import { useSaving } from '../../hooks/useSaving'
import { useClearStatementDueMutation, useClearStatementMinimumMutation } from '../../store/api'
import { formatSigned } from '../../utils/amount'
import { apiErrorMessage } from '../../utils/apiError'
import { dayText } from '../../utils/calendarDay'
import type { StatementLineView } from '../../utils/cardStatements'
import { formatCurrency } from '../../utils/currency'
import type { CurrencyCode } from '../../utils/currency'
import { estimateText, estimateTitle, formatCoded } from '../../utils/fx'
import type { EstimateLabels } from '../../utils/fx'
import { Icon } from '../Icon'
import { Menu, MenuAction } from '../Menu'
import { StatusText } from '../StatusText'
import type { StatusTone } from '../StatusText'
import type { StatementFigure } from './StatementFigureDialog'

const STATUS: Record<NonNullable<StatementLineView['status']>, { tone: StatusTone; word: string }> = {
  paid: { tone: 'ok', word: 'Paid' },
  overdue: { tone: 'danger', word: 'Overdue' },
  open: { tone: 'warn', word: 'Open' },
}

/** Said once under every estimate: the fees no rule can see. */
const FEE_HINT =
  "This estimate leaves out finance, late and overlimit fees, so it may be below your statement's minimum; adjust the floor or enter the statement's figure."

/** What else an estimate could not account for (the fee hint is shown on its own). */
const ASSUMPTION_TEXT: Record<Exclude<MinimumDueAssumption, 'fees_not_itemised'>, string> = {
  annual_fee_not_set: "The card's annual fee isn't set, so its twelfth is left out.",
  floor_not_set_for_currency: "The rule has no floor for this card's currency.",
  installments_linked_only: 'Only installments recorded from a recurring entry count as installments.',
  new_transactions_excluded: 'New purchases are left out of the base, as the rule says.',
  unconverted_lines_left_out: 'Foreign charges with no exchange rate are left out.',
}

/** A full line may carry the estimate labels; a limited one never does. */
const lineLabels = (line: object): EstimateLabels => ('original_amount' in line ? (line as EstimateLabels) : {})

/** The statement (or open cycle) Edit dates is open for. */
export interface StatementEdit {
  closeDate: string
  periodStart: string
  usualStart: string
  usualClose: string
}

/** From 768px a line is five columns wide, or four for someone who isn't given the minimums. The last is its menu's. */
const columns = (withMinimum: boolean): string =>
  withMinimum
    ? 'md:grid-cols-[minmax(0,5fr)_minmax(0,4fr)_minmax(0,4fr)_minmax(0,4fr)_minmax(0,3fr)]'
    : 'md:grid-cols-[minmax(0,5fr)_minmax(0,4fr)_minmax(0,4fr)_minmax(0,3fr)]'

/** The columns' names, from 768px. Each line says its own to a screen reader. */
export function StatementHeads({ withMinimum }: { withMinimum: boolean }) {
  return (
    <div className="flex items-center gap-1 border-t border-line px-4 py-2 text-xs font-medium text-muted max-md:hidden sm:px-6" aria-hidden="true">
      <span className="w-5 shrink-0" />
      <div className={`grid flex-1 gap-x-4 pl-1 ${columns(withMinimum)}`}>
        <span>Period</span>
        <span>Due</span>
        <span className="text-right">Owed</span>
        {withMinimum && <span className="text-right">Minimum</span>}
        <span>Status</span>
      </div>
      {withMinimum && <span className="w-11 shrink-0" />}
    </div>
  )
}

/** Where the minimum comes from, what is left of it to pay, and what an estimate leaves out. */
function MinimumNotes({ minimum, currency }: { minimum: MinimumDue; currency: CurrencyCode }) {
  const known = minimum.amount !== null && minimum.source !== 'unavailable'
  const assumptions = minimum.assumptions.filter((a): a is Exclude<MinimumDueAssumption, 'fees_not_itemised'> => a !== 'fees_not_itemised')
  return (
    <>
      <p className={known ? 'text-body' : 'text-muted'} data-testid="card-statement-minimum">
        {known && minimum.amount !== null ? (
          <>
            Minimum {formatCurrency(minimum.amount, currency)}{' '}
            <span className="text-muted" data-testid="card-statement-minimum-source">({minimum.source === 'statement' ? 'from your statement' : 'estimate'})</span>
            {minimum.remaining !== null && minimum.remaining !== minimum.amount && <> · {formatCurrency(minimum.remaining, currency)} left to pay</>}
          </>
        ) : minimum.reason === 'no_rule' ? (
          'No minimum due rule set for this card'
        ) : (
          'Minimum not available'
        )}
      </p>
      {minimum.source === 'estimate' && minimum.assumptions.includes('fees_not_itemised') && (
        <p className="text-muted" data-testid="card-statement-fee-hint">{FEE_HINT}</p>
      )}
      {minimum.source === 'estimate' && assumptions.length > 0 && (
        <ul className="list-disc pl-4 text-muted" data-testid="card-statement-assumptions">
          {assumptions.map((a) => (
            <li key={a}>{ASSUMPTION_TEXT[a]}</li>
          ))}
        </ul>
      )}
    </>
  )
}

function Charge({ day, about, amount, title }: { day: string; about: ReactNode; amount: string; title?: string }) {
  return (
    <li className="flex justify-between gap-3 py-2">
      <span className="min-w-0 wrap-anywhere">{dayText(day)} · {about}</span>
      <span className="tnum shrink-0" title={title}>{amount}</span>
    </li>
  )
}

function Charges({ charges, currency }: { charges: NonNullable<StatementLineView['charges']>; currency: CurrencyCode }) {
  return (
    <>
      {charges.lines.length === 0 ? (
        <p className="text-muted">No charges in this statement.</p>
      ) : (
        <ul className="divide-y divide-line text-body" data-testid="statement-charges">
          {charges.lines.map((line, index) => (
            <Charge
              key={index}
              day={line.date}
              about={
                <>
                  {line.display_description ?? 'Charge'}
                  {'posted_date' in line && line.posted_date && (
                    <span className="text-muted" data-testid="statement-posted"> · posted {dayText(line.posted_date, line.posted_date)}</span>
                  )}
                </>
              }
              amount={estimateText(line.amount, currency, lineLabels(line))}
              title={estimateTitle(lineLabels(line))}
            />
          ))}
        </ul>
      )}
      {'unconverted_lines' in charges && charges.unconverted_lines.length > 0 && (
        <div className="text-warn" data-testid="statement-unconverted">
          <p>Left out of this statement&apos;s total (no exchange rate yet):</p>
          <ul className="divide-y divide-line">
            {charges.unconverted_lines.map((line) => (
              <Charge key={line.transaction_id} day={line.date} about={line.display_description ?? 'Charge'} amount={formatCoded(line.original_amount, line.original_currency)} />
            ))}
          </ul>
        </div>
      )}
    </>
  )
}

interface StatementRowProps {
  accountId: number
  line: StatementLineView
  isCurrent: boolean
  currency: CurrencyCode
  today: string
  withMinimum: boolean
  /** Whether the reply with the charges is there, so that a line without any can say so. */
  chargesLoaded: boolean
  onDates: (edit: StatementEdit) => void
  onFigure: (figure: StatementFigure) => void
}

/** One close date of a card: its figures on one line, which opens in place on its charges and on what is behind the figures. */
export function StatementRow({ accountId, line, isCurrent, currency, today, withMinimum, chargesLoaded, onDates, onFigure }: StatementRowProps) {
  const { close, dates, statement, charges, datesOnly, status } = line
  const [clearDue] = useClearStatementDueMutation()
  const [clearMinimum] = useClearStatementMinimumMutation()
  const { saving, save } = useSaving()
  const [error, setError] = useState<string | null>(null)
  const minimum = datesOnly ? null : (statement?.minimum_due ?? null)
  const closing = dayText(close, today)

  const clear = (what: 'due date' | 'minimum') =>
    void save(async () => {
      setError(null)
      try {
        await (what === 'minimum' ? clearMinimum : clearDue)({ accountId, closeDate: close }).unwrap()
      } catch (caught) {
        setError(apiErrorMessage(caught) || `Could not clear the ${what}. Please try again.`)
      }
    })

  return (
    <li className="px-4 sm:px-6" data-testid="card-statement" data-close={close} data-current={isCurrent || undefined}>
      <div className="flex items-start gap-1">
        <details className="group min-w-0 flex-1" data-testid="statement">
          <summary className="tap-target focus-ring flex cursor-pointer list-none items-center gap-2 py-3 text-sm [&::-webkit-details-marker]:hidden">
            <span className="flex shrink-0 text-muted group-open:rotate-180"><Icon name="caret-down" /></span>
            <span className={`grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 ${columns(withMinimum)}`}>
              <span className="min-w-0">
                {isCurrent && <span className="block text-xs text-muted" data-testid="statement-current">Current cycle</span>}
                <span className="block font-medium text-ink" data-testid="card-statement-period">
                  {dates ? statementPeriodText({ period_start: dates.period_start, close_date: close }) : `Closes ${closing}`}
                </span>
              </span>
              <span className="text-body max-md:row-start-2" data-testid="card-due"><span className="md:sr-only">Due </span>{dayText(line.due, today)}</span>
              <span className="tnum text-right font-semibold text-ink max-md:col-start-2 max-md:row-start-1" data-testid="card-statement-owed">
                {datesOnly ? (
                  <span className="font-normal text-muted">No total</span>
                ) : line.owed !== null ? (
                  <><span className="sr-only">Owed </span>{formatSigned(line.owed, currency)}</>
                ) : (
                  chargesLoaded && <span className="font-normal text-muted">No charges yet</span>
                )}
              </span>
              {withMinimum && (
                <span className="tnum text-right text-body max-md:hidden" data-testid="card-statement-minimum-cell">
                  {minimum && minimum.amount !== null && minimum.source !== 'unavailable' && (
                    <><span className="sr-only">Minimum </span>{formatCurrency(minimum.amount, currency)}</>
                  )}
                </span>
              )}
              <span className="max-md:col-start-2 max-md:row-start-2 max-md:text-right" data-testid="card-statement-status">
                {status && <StatusText tone={STATUS[status].tone}>{STATUS[status].word}</StatusText>}
              </span>
            </span>
          </summary>
          <div className="space-y-2 pb-4 text-sm md:pl-7" data-testid="statement-detail">
            {dates && (
              <p className="text-muted" data-testid="card-statement-dates-source">
                {datesSourceText({ ...dates, close_date: close })}
                {dates.due_overridden && (
                  <span data-testid="card-due-source"> · Due date from your statement, usually {dayText(dates.computed_due_date, today)}</span>
                )}
              </p>
            )}
            {minimum && <MinimumNotes minimum={minimum} currency={currency} />}
            {charges ? <Charges charges={charges} currency={currency} /> : chargesLoaded && !datesOnly && <p className="text-muted">No charges in this statement.</p>}
            {!datesOnly && line.incomplete && (
              <p className="text-warn" data-testid="statement-incomplete">Some charges are left out because no exchange rate is stored, so this total is incomplete.</p>
            )}
          </div>
        </details>
        {dates && (
          <Menu
            iconOnly
            aria-label={`Actions for the statement closing ${closing}`}
            trigger={<Icon name="more" />}
            triggerClassName={`tap-target focus-ring flex size-11 shrink-0 items-center justify-center rounded text-body hover:bg-sunken hover:text-ink ${isCurrent ? 'mt-5 md:mt-2' : 'mt-3 md:mt-0.5'}`}
            data-testid="card-statement-actions"
          >
            <MenuAction
              disabled={saving}
              onAction={() => onDates({ closeDate: close, periodStart: dates.period_start, usualStart: dates.usual_start, usualClose: dates.usual_close })}
            >
              Edit dates
            </MenuAction>
            {!datesOnly && <MenuAction disabled={saving} onAction={() => onFigure({ kind: 'due', close, due: line.due })}>Enter the due date</MenuAction>}
            {minimum && <MenuAction disabled={saving} onAction={() => onFigure({ kind: 'minimum', close })}>Enter the minimum</MenuAction>}
            {!datesOnly && dates.due_overridden && <MenuAction disabled={saving} onAction={() => clear('due date')}>Clear the due date</MenuAction>}
            {minimum?.source === 'statement' && <MenuAction disabled={saving} onAction={() => clear('minimum')}>Clear the minimum</MenuAction>}
          </Menu>
        )}
        {!dates && withMinimum && <span className="w-11 shrink-0" />}
      </div>
      <p role="status" className="text-sm text-muted">{saving && <span className="block pb-3">Clearing…</span>}</p>
      {error && <p className="pb-3 text-sm text-danger" role="alert" data-testid="card-statement-error">{error}</p>}
    </li>
  )
}
