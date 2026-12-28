import type { ReactNode } from 'react'
import { dateForDaySetting, dateForWeekday, isMonthFamily, parseEntryDate, pickBankKind, pickCardKind, settleKindChoice, WEEKDAY_NAMES, weekdayOf } from '@tally-trace/shared'
import type {
  BankKind,
  BillingKindChoice,
  DaySetting,
  ScheduleDraft,
  SchedulePreview,
  ScheduleState,
  SettlementControlState,
} from '@tally-trace/shared'
import { chargedOnCloseLabel, formatCadenceLabel } from '../utils/recurringEntry'
import { SegmentedControl } from './SegmentedControl'
import { Select } from './Select'

/** The schedule controls that carry an inline error. */
export type ScheduleFieldKey = 'day' | 'day_of_month' | 'end_date' | 'max_occurrences'

/** Further controls that carry an inline error only where a caller wires them (Repeat). */
export type ScheduleControlKey = 'cadence' | 'end_mode' | 'kind' | 'settlement'

/** What a wired further control carries: its field name, and its error's state. */
export interface ScheduleControlProps {
  'data-field': ScheduleControlKey
  'aria-invalid': true | undefined
  'aria-describedby': string | undefined
}

const DAY_LABELS: Record<DaySetting['kind'], string> = {
  same_as_date: 'Same as date',
  day: 'Day of month (1–31)',
  last_weekday: 'Last weekday of month',
}

interface RecurringScheduleFieldsProps {
  draft: ScheduleDraft
  /** `scheduleState(draft, ctx)`. */
  state: ScheduleState
  /** `schedulePreview(draft, ctx)`. */
  preview: SchedulePreview | null
  settlementControl: SettlementControlState
  /**
   * Applies an update. Each control reads its event's value before calling this, so an
   * update the caller queues behind other state (not applied at once) still sees it.
   */
  onChange: (update: (prev: ScheduleDraft) => ScheduleDraft) => void
  fieldProps: (key: ScheduleFieldKey) => { 'aria-invalid': true | undefined; 'aria-describedby': string | undefined }
  renderFieldError: (key: ScheduleFieldKey) => ReactNode
  bindField: (key: ScheduleFieldKey) => (el: HTMLElement | null) => void
  /** Wires the further controls (cadence, Ends, Kind, Settlement) for inline errors; unwired when left out. */
  controlProps?: (key: ScheduleControlKey) => ScheduleControlProps
  renderControlError?: (key: ScheduleControlKey) => ReactNode
  /** A choice in the lists of cadence, Day, Kind or Settlement, by the field's `data-field`: it sends a form no change event. */
  onPick?: (field: string) => void
  /** The date control, beside the cadence. */
  dateField?: ReactNode
  /** Rendered between the Day control and Ends. */
  beforeEnds?: ReactNode
  /** The final-month help under the number of runs (a stored active capped entry). */
  showFinalMonthHelp: boolean
  finalMonthHelp: string
  /** The prefix of the Kind and Settlement controls' ids and test ids (default `recurring`). */
  idPrefix?: string
  /** 44px controls and buttons, for a dialog used on a phone (Repeat in Add Transaction). */
  touch?: boolean
  /** The date is fixed (Repeat): the weekday is shown, not changed. */
  dateFixed?: boolean
  /** The end date input's min and max (`datetime-local` values); left off when not given. */
  endDateBounds?: { min: string; max: string }
}

/**
 * The schedule controls of a recurring entry: cadence, Day, Ends, the card Kind, the bank
 * kind and Settlement, with their inline errors (`data-field` on each). The values and
 * their rules are `@tally-trace/shared`'s `scheduleState`, `scheduleRequest` and
 * `schedulePreview`; this renders them.
 */
export function RecurringScheduleFields({
  draft,
  state,
  preview,
  settlementControl,
  onChange,
  fieldProps,
  renderFieldError,
  bindField,
  controlProps,
  renderControlError,
  onPick,
  dateField,
  beforeEnds,
  showFinalMonthHelp,
  finalMonthHelp,
  idPrefix = 'recurring',
  touch = false,
  dateFixed = false,
  endDateBounds,
}: RecurringScheduleFieldsProps) {
  const control = touch ? 'mt-1 block w-full min-h-11 border border-line px-3 py-2' : 'tap-target mt-1 block w-full border border-line px-3 py-2'
  // A list is as high as a finger needs, and boxed like the fields around it.
  const listBox = `${touch ? 'min-h-11' : 'tap-target'} select-box focus-ring mt-1 w-full`
  /** What a list takes of a field's wiring, and what a pick in it does: the message of its field goes. */
  const wiring = (wired?: { 'data-field'?: string; 'aria-invalid': true | undefined; 'aria-describedby': string | undefined }) => ({
    'data-field': wired?.['data-field'],
    invalid: wired?.['aria-invalid'],
    'aria-describedby': wired?.['aria-describedby'],
  })
  const { chargedOnClose, cardCloseDay, cadence } = state
  const chooseDay = (day: DaySetting) =>
    onChange((prev) => ({
      ...prev,
      day,
      next_occurrence: dateForDaySetting(prev.next_occurrence, day),
    }))

  const weekly = (cadence === 'weekly' || cadence === 'biweekly') && !chargedOnClose
  const weekday = weekdayOf(draft.next_occurrence) ?? 1

  return (
    <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {chargedOnClose && cardCloseDay !== null ? (
          <div>
                  <label className="block text-sm font-medium text-body">Cadence</label>
                  <p className="mt-1 py-2 text-sm text-body" data-testid="installment-close-note">
                    {chargedOnCloseLabel(cardCloseDay)}
                  </p>
          </div>
          ) : state.cadenceLocked ? (
          <div>
                  <label className="block text-sm font-medium text-body">Cadence</label>
                  <p className="mt-1 py-2 text-sm text-body" data-testid="installment-monthly-note">
                    Monthly
                  </p>
          </div>
          ) : (
          <div>
                  <Select
                    label="Cadence"
                    labelClassName="block text-sm font-medium text-body"
                    value={draft.cadence}
                    choices={state.cadenceChoices.map((value) => ({ value, label: formatCadenceLabel(value) }))}
                    onChange={(picked) => {
                      const cadence = picked as ScheduleDraft['cadence']
                      onPick?.('cadence')
                      onChange((prev) => ({ ...prev, cadence }))
                    }}
                    className={listBox}
                    {...wiring(controlProps?.('cadence'))}
                    data-field="cadence"
                  />
                  {renderControlError?.('cadence')}
          </div>
          )}
                {dateField}
              </div>

              {chargedOnClose && preview && !('error' in preview) && (
                <div className="text-xs text-muted" data-testid="schedule-preview">
                  <p className="font-medium text-body">{preview.label}</p>
                  {preview.dates.length > 0 && <p>Next: {preview.dates.join(', ')}</p>}
                </div>
              )}
              {isMonthFamily(cadence) && !chargedOnClose && (
                <div className="space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <Select
                        label="Day"
                        labelClassName="block text-sm font-medium text-body"
                        value={state.day.kind}
                        choices={state.dayChoices.map((kind) => ({ value: kind, label: DAY_LABELS[kind] }))}
                        onChange={(picked) => {
                          const kind = picked as DaySetting['kind']
                          onPick?.('day')
                          if (kind === 'day') {
                            // Start from the date's own day, so the date stays put.
                            const day = parseEntryDate(draft.next_occurrence).getUTCDate()
                            chooseDay({ kind: 'day', day: Number.isNaN(day) ? 1 : day })
                          } else {
                            chooseDay({ kind })
                          }
                        }}
                        className={listBox}
                        {...wiring(fieldProps('day'))}
                        data-field="day"
                      />
                    </div>
                    {state.day.kind === 'day' && (
                      <div>
                        <label className="block text-sm font-medium text-body">Day of month</label>
                        <input
                          type="number"
                          min={1}
                          max={31}
                          value={state.day.day}
                          onChange={(e) => {
                            const day = parseInt(e.target.value, 10)
                            if (Number.isNaN(day)) return
                            chooseDay({ kind: 'day', day: Math.min(31, Math.max(1, day)) })
                          }}
                          className={control}
                          ref={bindField('day_of_month')}
                          data-field="day_of_month"
                          {...fieldProps('day_of_month')}
                        />
                        {renderFieldError('day_of_month')}
                      </div>
                    )}
                  </div>
                  {renderFieldError('day')}
                  {preview && 'error' in preview ? (
                    <p className="text-xs text-danger" data-testid="schedule-error">
                      {preview.error}
                    </p>
                  ) : preview ? (
                    <div className="text-xs text-muted" data-testid="schedule-preview">
                      <p className="font-medium text-body">{preview.label}</p>
                      {preview.dates.length > 0 && <p>Next: {preview.dates.join(', ')}</p>}
                    </div>
                  ) : null}
                </div>
              )}

              {weekly && (
                <div className="space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <Select
                        label="Day of week"
                        labelClassName="block text-sm font-medium text-body"
                        value={String(weekday)}
                        disabled={dateFixed}
                        choices={(dateFixed ? [weekday] : [1, 2, 3, 4, 5, 6, 0]).map((day) => ({ value: String(day), label: WEEKDAY_NAMES[day] }))}
                        onChange={(picked) => {
                          // Forward to the next such day on or after the date, never earlier.
                          onChange((prev) => ({ ...prev, next_occurrence: dateForWeekday(prev.next_occurrence, Number(picked)) }))
                        }}
                        className={listBox}
                        data-testid="weekday-select"
                      />
                    </div>
                  </div>
                  {preview && !('error' in preview) && (
                    <div className="text-xs text-muted" data-testid="schedule-preview">
                      <p className="font-medium text-body">{preview.label}</p>
                      {preview.dates.length > 0 && <p>Next: {preview.dates.join(', ')}</p>}
                    </div>
                  )}
                </div>
              )}

              {beforeEnds}

              <div className="space-y-3">
                <div>
                  <label className="block text-sm font-medium text-body">Ends</label>
                  <SegmentedControl
                    className="mt-1 flex flex-wrap gap-2"
                    aria-label="Ends"
                    {...controlProps?.('end_mode')}
                    options={[
                      { value: 'indefinite' as const, label: 'Keep running' },
                      { value: 'on_date' as const, label: 'On date' },
                      { value: 'after_occurrences' as const, label: 'After runs' },
                    ]}
                    value={draft.end_mode}
                    onChange={(value) =>
                      onChange((prev) => ({
                        ...prev,
                        end_mode: value,
                        kind_choice: settleKindChoice(value === 'after_occurrences', state.kindValue, state.offerAutomatic),
                        end_date: value === 'on_date' ? prev.end_date : undefined,
                        max_occurrences:
                          value === 'after_occurrences'
                            ? prev.max_occurrences && prev.max_occurrences > 0
                              ? prev.max_occurrences
                              : 6
                            : undefined,
                      }))
                    }
                    segmentClassName={`px-3 py-1${touch ? ' min-h-11' : ''} text-sm`}
                  />
                  {renderControlError?.('end_mode')}
  </div>

                {draft.end_mode === 'on_date' && (
                  <div>
                    <label className="block text-sm font-medium text-body">End after</label>
                    <input
                      type="datetime-local"
                      value={draft.end_date ?? ''}
                      onChange={(e) => {
                        const endDate = e.target.value || undefined
                        onChange((prev) => ({ ...prev, end_date: endDate }))
                      }}
                      className={control}
                      ref={bindField('end_date')}
                      data-field="end_date"
                      min={endDateBounds?.min}
                      max={endDateBounds?.max}
                      {...fieldProps('end_date')}
                    />
                    {renderFieldError('end_date')}
                    <p className="mt-1 text-xs text-muted">
                      No additional transactions will be generated after this date.
                    </p>
                  </div>
                )}

                {draft.end_mode === 'after_occurrences' && (
                  <div>
                    <label className="block text-sm font-medium text-body">Number of runs</label>
                    <input
                      type="number"
                      min={1}
                      value={draft.max_occurrences ?? ''}
                      onChange={(e) => {
                        const count = e.target.value ? Math.max(1, parseInt(e.target.value, 10)) : undefined
                        onChange((prev) => ({ ...prev, max_occurrences: count }))
                      }}
                      className={control}
                      ref={bindField('max_occurrences')}
                      data-field="max_occurrences"
                      {...fieldProps('max_occurrences')}
                    />
                    {renderFieldError('max_occurrences')}
                    <p className="mt-1 text-xs text-muted">
                      Stop once this many transactions have been created.
                    </p>
                    {/* Only a stored active capped entry with payments left has a last payment to keep:
                        an edit to a paused entry keeps the pause behaviour instead. */}
                    {showFinalMonthHelp && (
                      <p className="mt-1 text-xs text-muted" data-testid="final-month-help">
                        {finalMonthHelp}
                      </p>
                    )}
                  </div>
                )}
              </div>

              {state.showKindSelect && (
                <div>
                  <Select
                    label="Kind"
                    labelClassName="block text-sm font-medium text-body"
                    id={`${idPrefix}-kind`}
                    value={state.kindValue}
                    choices={state.kindChoices.map((choice) => ({ value: choice.id, label: choice.label }))}
                    onChange={(picked) => {
                      const kindChoice = picked as BillingKindChoice['id']
                      onPick?.('kind')
                      onChange((prev) => pickCardKind(prev, kindChoice))
                    }}
                    className={listBox}
                    data-testid={`${idPrefix}-kind`}
                    {...wiring(controlProps?.('kind'))}
                  />
                  {renderControlError?.('kind')}
                  <p className="mt-1 text-xs text-muted">
                    {state.kindCapped
                      ? 'An installment has a fixed amount; a bill varies, and you enter the amount charged each time.'
                      : 'A subscription posts a fixed amount; a bill varies, and you enter the amount charged each time.'}
                  </p>
                </div>
              )}

              {state.showBankKindSelect && (
                <div>
                  <Select
                    label="Kind"
                    labelClassName="block text-sm font-medium text-body"
                    id={`${idPrefix}-bank-kind`}
                    value={state.bankKindValue}
                    choices={state.bankKindChoices.map((choice) => ({ value: choice.id, label: choice.label }))}
                    onChange={(picked) => {
                      const bankKind = picked as BankKind
                      onPick?.('kind')
                      onChange((prev) => pickBankKind(prev, bankKind, state))
                    }}
                    className={listBox}
                    data-testid={`${idPrefix}-bank-kind`}
                    {...wiring(controlProps?.('kind'))}
                  />
                  {renderControlError?.('kind')}
                  <p className="mt-1 text-xs text-muted">
                    {draft.end_mode === 'indefinite' && 'A subscription is listed under Subscriptions in Plans; anything else stays in Due and overdue. '}
                    For a bill that varies, such as electricity, you enter the amount each time you mark it paid.
                  </p>
                </div>
              )}

              {settlementControl.shown && (
                <div>
                  <Select
                    label="Settlement"
                    labelClassName="block text-sm font-medium text-body"
                    id={`${idPrefix}-settlement`}
                    value={settlementControl.disabledReason === null ? draft.settlement : 'manual'}
                    choices={[
                      { value: 'manual', label: 'Manual: I record each payment' },
                      { value: 'autopay', label: 'Autopay: post it on its date' },
                    ]}
                    onChange={(picked) => {
                      const settlement = picked === 'autopay' ? 'autopay' : 'manual'
                      onPick?.('settlement')
                      onChange((prev) => ({ ...prev, settlement }))
                    }}
                    disabled={settlementControl.disabledReason !== null}
                    className={listBox}
                    data-testid={`${idPrefix}-settlement`}
                    {...wiring(controlProps?.('settlement'))}
                  />
                  {renderControlError?.('settlement')}
                  <p className="mt-1 text-xs text-muted" data-testid={`${idPrefix}-settlement-help`}>
                    {settlementControl.disabledReason ?? 'Autopay posts each payment by itself on its date. Manual waits for you.'}
                  </p>
                </div>
              )}
    </>
  )
}
