import type { BillingKind, DayRule, EndMode, RecurrenceFrequency, RecurringKind, RepeatScheduleInput, Settlement } from '../types/api'
import { manilaToday } from './cardPay'
import { formatEntryDate, parseEntryDate, toWireWallTime } from './entryDate'
import {
  buildEntryDayFields,
  daySettingOf,
  resolveEntryDayFields,
  type DaySetting,
  type EntryDayFields,
  type StoredDayRow,
} from './entryDayFields'
import { statementCloseDay, statementCloseInMonth, statementCycleClose, statementUsualClose, type StatementCycleSettings } from './markPaid'
import { generateOccurrences, isMonthFamily, lastWeekday, type RecurringSchedule } from './recurrence'
import {
  automaticOffered,
  isCappedEnd,
  kindChoiceFor,
  offeredKindChoices,
  settleKindChoice,
  type BillingKindChoice,
} from './recurringKinds'
import { formatScheduleLabel } from './scheduleLabel'

/**
 * The schedule half of a recurring entry as a form holds it: the recurring entry
 * form (`RecurringEntryFormModal`) and Repeat in the Add Transaction dialog share it,
 * with the controls in `RecurringScheduleFields`.
 */

/** Bank (non-card) expenses: Subscription and Bill (amount varies) store that `billing_kind`; Other stores null. */
export type BankKind = 'subscription' | 'bill' | 'other'

/** The bank-kind pick a stored `billing_kind` reads as. */
export const bankKindOf = (billingKind: BillingKind | null | undefined): BankKind => billingKind ?? 'other'

export interface BankKindChoice {
  id: BankKind
  label: string
}

/** The kind select for a bank expense. One that ends is never a subscription (the server's `plan_kind`), so it isn't offered that. */
export function bankKindChoices(ends: boolean): BankKindChoice[] {
  return [
    ...(ends ? [] : [{ id: 'subscription', label: 'Subscription' } as const]),
    { id: 'bill', label: 'Bill (amount varies)' },
    { id: 'other', label: 'Other' },
  ]
}

export interface ScheduleDraft {
  cadence: RecurrenceFrequency
  /** The first (next) occurrence, as a `datetime-local` value (wall time). */
  next_occurrence: string
  /** Month-family cadences: the Day control. */
  day: DaySetting
  end_mode: EndMode
  /** `datetime-local` value; read only when `end_mode` is `on_date`. */
  end_date?: string
  max_occurrences?: number
  /** Card expenses: the pick in the kind select (what `billingKindChoices` offers). */
  kind_choice: BillingKindChoice['id']
  /** Bank expenses: the pick in their kind select (`bankKindChoices`), or a subscription that an end hides. */
  bank_kind: BankKind
  /** Cash expenses: how it settles. */
  settlement: Settlement
}

/** The stored entry an edit loaded: what the day, kind and installment rules read from it. */
export interface StoredSchedule extends StoredDayRow {
  end_mode: string
  max_occurrences?: number | null
  billing_kind?: BillingKind | null
  kind?: RecurringKind | null
  account_id?: number
  /** A semi-monthly entry's two days (the server's defaults, 1 and 15, when absent). */
  semi_monthly_day_1?: number | null
  semi_monthly_day_2?: number | null
}

export interface ScheduleContext {
  /** The entry being edited, or null when adding one. */
  stored: StoredSchedule | null
  entryType: 'income' | 'expense'
  /** A recurring transfer's destination. */
  transferToAccountId?: number | null
  /** The account picked, with its type and statement cycle (undefined: none picked). */
  account: (StatementCycleSettings & { account_type: string }) | undefined
  accountId: number
  /**
   * The first occurrence is fixed (Repeat in Add Transaction: the transaction's own
   * date). The Day control offers only what that date satisfies, semi-monthly is not
   * offered and the preview counts what a past date leaves missed.
   */
  dateFixed?: boolean
}

/** What the schedule controls show for a draft in its context. */
export interface ScheduleState {
  /** The cadence a save sends: a card installment is always monthly. */
  cadence: RecurrenceFrequency
  cadenceChoices: RecurrenceFrequency[]
  /** A card installment (with or without a statement cycle): always monthly, so there is no cadence choice. */
  cadenceLocked: boolean
  showKindSelect: boolean
  showBankKindSelect: boolean
  kindCapped: boolean
  offerAutomatic: boolean
  kindChoices: BillingKindChoice[]
  /** What the kind select shows and a save sends: always one of `kindChoices`. */
  kindValue: BillingKindChoice['id']
  bankKindChoices: BankKindChoice[]
  /** What the bank kind select shows: always one of `bankKindChoices`. */
  bankKindValue: BankKind
  /** The card's statement close day, for a credit account with a statement cycle. */
  cardCloseDay: number | null
  /** A card installment being added: the server anchors it on the statement close. */
  cardInstallmentCreate: boolean
  /** The cadence and Day controls give way to the "Charged monthly on each statement close" note. */
  chargedOnClose: boolean
  /** The Day select's options, in order. */
  dayChoices: DaySetting['kind'][]
  /** The Day control's value: `draft.day`, or "Same as date" where a fixed date can't keep it. */
  day: DaySetting
}

/** The cadences the recurring form offers. */
const FORM_CADENCES: RecurrenceFrequency[] = ['weekly', 'biweekly', 'monthly', 'quarterly', 'semi_annual', 'annual']

/** The cadence select's options. A fixed date never offers semi-monthly: its two days are not that date. */
export function cadenceChoices(ctx: Pick<ScheduleContext, 'dateFixed'>): RecurrenceFrequency[] {
  return ctx.dateFixed ? FORM_CADENCES.filter((cadence) => cadence !== 'semi_monthly') : [...FORM_CADENCES]
}

/** Whether a `datetime-local` (or wire) value falls on its month's last weekday. */
export function isLastWeekdayOfMonth(value: string): boolean {
  const on = parseEntryDate(value)
  if (Number.isNaN(on.getTime())) return false
  return lastWeekday(on.getUTCFullYear(), on.getUTCMonth() + 1).getUTCDate() === on.getUTCDate()
}

export function scheduleState(draft: ScheduleDraft, ctx: ScheduleContext): ScheduleState {
  const { stored, account } = ctx
  const isCardExpense = ctx.entryType === 'expense' && !ctx.transferToAccountId
  const showKindSelect = isCardExpense && account?.account_type === 'credit'
  const kindCapped = isCappedEnd(draft.end_mode, draft.max_occurrences)
  // An expense on a bank (non-card) account: the user marks whether it is a subscription, or a bill that varies.
  const showBankKindSelect = isCardExpense && account !== undefined && account.account_type !== 'credit'
  const ends = draft.end_mode !== 'indefinite'
  // "Automatic" cannot undo a stored kind, so it is offered only to an entry with none stored.
  const offerAutomatic = automaticOffered(stored?.billing_kind)
  const kindChoices = offeredKindChoices(kindCapped, offerAutomatic)
  const kindValue = settleKindChoice(kindCapped, draft.kind_choice, offerAutomatic)

  // A card installment on a card with a statement cycle is charged monthly on the
  // statement close. On create the server anchors it there and moves the date onto
  // its statement's close, so no day fields are sent and the cadence is monthly. An
  // installment already on the close shows the same note in place of the pickers.
  const cardCloseDay = account?.account_type === 'credit' ? statementCloseDay(account) : null
  // Without a statement cycle there is no close to anchor on, but it is still monthly.
  const cardInstallment = showKindSelect && kindCapped && kindValue !== 'bill'
  const cardInstallmentCreate = !stored && cardCloseDay !== null && cardInstallment
  const onCloseEdit =
    stored != null &&
    cardCloseDay !== null &&
    stored.kind === 'installment' &&
    stored.account_id === ctx.accountId &&
    stored.cadence === 'monthly' &&
    stored.anchor_day === cardCloseDay &&
    !stored.day_rule
  const chargedOnClose = cardInstallmentCreate || onCloseEdit

  let dayChoices: DaySetting['kind'][]
  let day = draft.day
  if (ctx.dateFixed) {
    // The date is the first occurrence: only what it already satisfies.
    dayChoices = isLastWeekdayOfMonth(draft.next_occurrence) ? ['same_as_date', 'last_weekday'] : ['same_as_date']
    if (!dayChoices.includes(day.kind)) day = { kind: 'same_as_date' }
  } else {
    // "Same as date" is offered on create and on a row with no stored day (a legacy row).
    const offersSameAsDate = !stored || daySettingOf(stored).kind === 'same_as_date'
    dayChoices = offersSameAsDate ? ['same_as_date', 'day', 'last_weekday'] : ['day', 'last_weekday']
  }

  return {
    cadence: cardInstallment ? 'monthly' : draft.cadence,
    cadenceChoices: cardInstallment ? ['monthly'] : cadenceChoices(ctx),
    cadenceLocked: cardInstallment,
    showKindSelect,
    showBankKindSelect,
    kindCapped,
    offerAutomatic,
    kindChoices,
    kindValue,
    bankKindChoices: bankKindChoices(ends),
    bankKindValue: ends && draft.bank_kind === 'subscription' ? 'other' : draft.bank_kind,
    cardCloseDay,
    cardInstallmentCreate,
    chargedOnClose,
    dayChoices,
    day,
  }
}

/**
 * The draft after a pick in the card's kind select. A bill that varies is one on any account: the bank's pick follows it,
 * so that the account can be changed before or after.
 */
export function pickCardKind<T extends ScheduleDraft>(draft: T, kind: BillingKindChoice['id']): T {
  return { ...draft, kind_choice: kind, bank_kind: kind === 'bill' ? 'bill' : draft.bank_kind === 'bill' ? 'other' : draft.bank_kind }
}

/** The same for a pick in the bank's: a card's kind stops being a bill as `settleKindChoice` settles it. */
export function pickBankKind<T extends ScheduleDraft>(draft: T, kind: BankKind, state: Pick<ScheduleState, 'kindCapped' | 'offerAutomatic'>): T {
  const cardKind = kind === 'bill' ? 'bill' : draft.kind_choice === 'bill' ? settleKindChoice(state.kindCapped, 'automatic', state.offerAutomatic) : draft.kind_choice
  return { ...draft, bank_kind: kind, kind_choice: cardKind }
}

/**
 * The kind a save of a bank expense sends; undefined leaves it as it is. An edit sends only a pick that isn't the stored
 * one. An end hides a subscription without unmarking it: Other clears that only when it was picked, and a bill's always.
 */
function pickedBankKind(draft: ScheduleDraft, stored: StoredSchedule | null): BillingKind | null | undefined {
  const opening = stored ? bankKindOf(stored.billing_kind) : null
  const ends = draft.end_mode !== 'indefinite'
  if (draft.bank_kind === 'bill' || (draft.bank_kind === 'subscription' && !ends)) {
    return draft.bank_kind === opening ? undefined : draft.bank_kind
  }
  const clears = opening === null ? !ends : opening === 'bill' || (opening === 'subscription' && draft.bank_kind === 'other')
  return clears ? null : undefined
}

/** The schedule fields a write sends (`POST /budget-entries/`, PUT, or `repeat` of `POST /transactions/repeating`). */
export interface ScheduleFields extends EntryDayFields {
  cadence: RecurrenceFrequency
  /** The wire value (UTC components). Not part of `repeat`, whose first occurrence is the transaction's date. */
  next_occurrence: string
  end_mode: EndMode
  end_date: string | undefined
  max_occurrences: number | undefined
  /** Card or bank kind; absent leaves it as it is (or to the server, on create). */
  billing_kind?: BillingKind | null
}

/** The control a refused schedule names. */
export type ScheduleField = 'next_occurrence' | 'end_date' | 'max_occurrences' | 'day'

export type ScheduleRequest =
  | { ok: true; fields: ScheduleFields }
  | { ok: false; field: ScheduleField; message: string }

/**
 * The schedule fields a save sends, or the field and message it is refused with
 * before any request: the recurring form's own checks, in its order (the date,
 * the ends, then the day).
 */
export function scheduleRequest(draft: ScheduleDraft, ctx: ScheduleContext): ScheduleRequest {
  const state = scheduleState(draft, ctx)
  const { stored } = ctx
  if (!draft.next_occurrence) {
    return { ok: false, field: 'next_occurrence', message: 'Please choose the next occurrence date and time.' }
  }
  // The dates go out as the typed wall time in UTC components.
  let nextOccurrence: string
  try {
    nextOccurrence = toWireWallTime(draft.next_occurrence)
  } catch {
    return { ok: false, field: 'next_occurrence', message: 'Please choose a valid next occurrence date and time.' }
  }

  let endDate: string | undefined
  let maxOccurrences: number | undefined
  if (draft.end_mode === 'on_date') {
    if (!draft.end_date) return { ok: false, field: 'end_date', message: 'Please select the end date.' }
    try {
      endDate = toWireWallTime(draft.end_date)
    } catch {
      return { ok: false, field: 'end_date', message: 'Please choose a valid end date.' }
    }
  } else if (draft.end_mode === 'after_occurrences') {
    if (!draft.max_occurrences || draft.max_occurrences <= 0) {
      return { ok: false, field: 'max_occurrences', message: 'Please specify how many occurrences before the entry stops.' }
    }
    maxOccurrences = Math.floor(draft.max_occurrences)
  }

  const dayFields = buildEntryDayFields({
    cadence: state.cadence,
    day: state.day,
    nextOccurrence,
    stored,
    cardInstallment: state.cardInstallmentCreate,
  })
  const resolvedDay = resolveEntryDayFields({ cadence: state.cadence, nextOccurrence, sent: dayFields, stored })
  if (!resolvedDay.ok) {
    return {
      ok: false,
      field: isMonthFamily(state.cadence) && !state.chargedOnClose ? 'day' : 'next_occurrence',
      message: resolvedDay.error,
    }
  }

  // An edit sends a kind only when the pick moved off the one it opened on.
  const openingKindChoice = stored
    ? kindChoiceFor(isCappedEnd(stored.end_mode, stored.max_occurrences), stored.billing_kind)
    : null
  const pickedBillingKind =
    state.showKindSelect && state.kindValue !== openingKindChoice
      ? state.kindChoices.find((choice) => choice.id === state.kindValue)?.billingKind
      : undefined
  const bankKind = state.showBankKindSelect ? pickedBankKind(draft, stored) : undefined

  return {
    ok: true,
    fields: {
      cadence: state.cadence,
      next_occurrence: nextOccurrence,
      ...dayFields,
      end_mode: draft.end_mode,
      end_date: endDate,
      max_occurrences: maxOccurrences,
      // Card expenses: "Automatic" sends nothing; Installment sends null, which clears an override.
      ...(pickedBillingKind === undefined ? {} : { billing_kind: pickedBillingKind }),
      ...(bankKind === undefined ? {} : { billing_kind: bankKind }),
    },
  }
}

/** Far enough ahead that the schedule preview is bounded by its count alone. */
const PREVIEW_RANGE_END = new Date(Date.UTC(9999, 11, 31))
/** Enough steps for a monthly schedule from the earliest record date to today. */
const MISSED_COUNT_LIMIT = 1000

export type SchedulePreview =
  | { error: string }
  | {
      /** "Monthly · day 15". */
      label: string
      /** The next three dates, from the first. */
      dates: string[]
      /** A fixed past date: the line about the payments between it and today, or null. */
      missed: string | null
    }

/** The schedule a save would store, as `generateOccurrences` reads it, with its resolved day fields. */
interface DraftSchedule {
  schedule: RecurringSchedule & { next_occurrence: string; anchor_day: number | null; day_rule: DayRule | null }
  cadence: RecurrenceFrequency
  /** A card installment on a card with a statement cycle: its dates are statement closes. */
  onStatementClose: boolean
}

/**
 * The schedule a save would store (the date the server keeps, the day fields it resolves
 * them to and the ends), or the detail the API would refuse its day with. Null when the
 * date is not readable.
 */
function draftSchedule(draft: ScheduleDraft, ctx: ScheduleContext): DraftSchedule | { error: string } | null {
  const state = scheduleState(draft, ctx)
  const { cadence } = state
  let nextOccurrence: string
  try {
    nextOccurrence = toWireWallTime(draft.next_occurrence)
  } catch {
    return null
  }
  if (state.cardInstallmentCreate && ctx.account) {
    // What the server stores: the usual close of the statement the date is on. A printed close
    // (`statement_closes`) is shown, never stored: the schedule stays on the close day.
    // The statement is the one whose actual window holds the day (as the server places it); the
    // stored date is that statement's month's usual close.
    const actual = statementCycleClose(ctx.account, nextOccurrence)
    const close = actual === null ? null : statementUsualClose(ctx.account, `${actual.slice(0, 7)}-01`)
    if (close !== null) nextOccurrence = `${close}${nextOccurrence.slice(10)}`
  }
  const resolved =
    state.cardInstallmentCreate && state.cardCloseDay !== null
      ? ({ ok: true, anchor_day: state.cardCloseDay, day_rule: null } as const)
      : resolveEntryDayFields({
          cadence,
          nextOccurrence,
          sent: buildEntryDayFields({ cadence, day: state.day, nextOccurrence, stored: ctx.stored }),
          stored: ctx.stored,
        })
  if (!resolved.ok) return { error: resolved.error }
  let endDate: string | null = null
  if (draft.end_mode === 'on_date' && draft.end_date) {
    try {
      endDate = toWireWallTime(draft.end_date)
    } catch {
      endDate = null
    }
  }
  return {
    cadence,
    onStatementClose: state.cardInstallmentCreate && ctx.account !== undefined,
    schedule: {
      cadence,
      next_occurrence: nextOccurrence,
      anchor_day: resolved.anchor_day,
      day_rule: resolved.day_rule,
      end_mode: draft.end_mode,
      end_date: endDate,
      max_occurrences: draft.end_mode === 'after_occurrences' ? draft.max_occurrences ?? null : null,
    },
  }
}

/**
 * The day a stored occurrence is shown on: for a card installment, the actual close of its
 * month (a printed close replaces the usual one); any other day as it is.
 */
function shownDay(built: DraftSchedule, ctx: ScheduleContext, day: string): string {
  if (!built.onStatementClose || !ctx.account) return day
  return statementCloseInMonth(ctx.account, day.slice(0, 7)) ?? day
}

/**
 * The first occurrence date (`YYYY-MM-DD`) a save would store, or null when the date is not
 * readable or the day is refused. A card installment stores the usual close, not a printed one.
 */
export function storedFirstOccurrence(draft: ScheduleDraft, ctx: ScheduleContext): string | null {
  const built = draftSchedule(draft, ctx)
  if (built === null || 'error' in built) return null
  return built.schedule.next_occurrence.slice(0, 10)
}

/**
 * The schedule a save would store: its label and next three dates, or the detail the
 * API would refuse its day with. Null when there is nothing to show (no readable date). With a fixed date before `today`
 * (Manila's), the occurrences after the first and before today are counted: they
 * will show as missed.
 */
export function schedulePreview(
  draft: ScheduleDraft,
  ctx: ScheduleContext,
  today: string = manilaToday(),
): SchedulePreview | null {
  const built = draftSchedule(draft, ctx)
  if (built === null || 'error' in built) return built
  const { cadence, schedule } = built
  const nextOccurrence = schedule.next_occurrence
  const first = parseEntryDate(nextOccurrence)
  const dates = generateOccurrences(schedule, first, PREVIEW_RANGE_END, 3)
  let missed: string | null = null
  if (ctx.dateFixed) {
    // Every step after the first that lands on a day before today is left unrecorded.
    const beforeToday = new Date(Date.parse(`${today}T00:00:00Z`) - 1)
    const passed = beforeToday >= first ? generateOccurrences(schedule, first, beforeToday, MISSED_COUNT_LIMIT).length - 1 : 0
    if (passed > 0) {
      missed = `${passed} ${passed === 1 ? 'payment' : 'payments'} between then and today will show as missed`
    }
  }
  return {
    label: formatScheduleLabel(cadence, { anchor_day: schedule.anchor_day, day_rule: schedule.day_rule, next_occurrence: nextOccurrence }),
    dates: dates.map((date) => formatEntryDate(shownDay(built, ctx, date.toISOString().slice(0, 10)))),
    missed,
  }
}

/**
 * The schedule of a card purchase recorded as an installment from its total (STU-631): the
 * same draft Repeat sends for a card installment (monthly, ending after `months` payments,
 * Installment), with the transaction's date (`datetime-local`) as its first payment.
 */
export function installmentScheduleDraft(nextOccurrence: string, months: number): ScheduleDraft {
  return {
    cadence: 'monthly',
    next_occurrence: nextOccurrence,
    day: { kind: 'same_as_date' },
    end_mode: 'after_occurrences',
    end_date: undefined,
    max_occurrences: months,
    kind_choice: 'installment',
    bank_kind: 'other',
    settlement: 'manual',
  }
}

/**
 * Every payment day (`YYYY-MM-DD`) of the capped schedule a save would store, first to
 * last: on a card with a statement cycle, the statement closes. Null when the date is not
 * readable, the day is refused or the schedule is not capped.
 */
export function cappedPaymentDays(draft: ScheduleDraft, ctx: ScheduleContext): string[] | null {
  const built = draftSchedule(draft, ctx)
  if (built === null || 'error' in built) return null
  const count = built.schedule.max_occurrences
  if (built.schedule.end_mode !== 'after_occurrences' || !count || count <= 0) return null
  const first = parseEntryDate(built.schedule.next_occurrence)
  return generateOccurrences(built.schedule, first, PREVIEW_RANGE_END, count).map((date) => shownDay(built, ctx, date.toISOString().slice(0, 10)))
}

/**
 * The forecast's walk guard (the backend `iter_occurrences` default): at most this many
 * steps from the next occurrence, or months for a semi-monthly schedule. The warning
 * walks no further, so it names no date the forecast would not reach.
 */
const FORECAST_STEP_LIMIT = 2000
const FORECAST_MONTH_LIMIT = 600
/** Past the longest step of any cadence (a year, or a year and a day from Feb 29). */
const FIRST_FROM_TODAY_REACH_MS = 400 * 86_400_000

/** A next occurrence before today, in the recurring entry form (STU-630). */
export interface PastStartWarning {
  message: string
  /**
   * The day (`YYYY-MM-DD`) of the first occurrence the schedule will use: the first step on
   * or after today, as the forecast and the Due card walk an open-ended entry; the first
   * from the date on a capped entry, which owes it (overdue). Null when none is left (the
   * schedule ends before today) or the day fields cannot be worked out.
   */
  firstDay: string | null
}

/**
 * The warning for a next occurrence before `today` (Manila's), or null for today or later,
 * an unreadable date and a fixed date (Repeat, whose preview counts the missed payments).
 * The first date it names comes from the shared schedule walk (`generateOccurrences`), from
 * the date a save would store, so it is the forecast's and the Due card's.
 */
export function pastStartWarning(
  draft: ScheduleDraft,
  ctx: ScheduleContext,
  today: string = manilaToday(),
): PastStartWarning | null {
  if (ctx.dateFixed) return null
  const built = draftSchedule(draft, ctx)
  if (built === null) return null
  let day: string
  try {
    day = toWireWallTime(draft.next_occurrence).slice(0, 10)
  } catch {
    return null
  }
  if ('error' in built) {
    return day < today ? { message: 'This date is in the past.', firstDay: null } : null
  }
  const schedule = {
    ...built.schedule,
    // An edit keeps the stored twice-a-month days, which the form never sends.
    semi_monthly_day_1: ctx.stored?.semi_monthly_day_1 ?? undefined,
    semi_monthly_day_2: ctx.stored?.semi_monthly_day_2 ?? undefined,
  }
  if (schedule.next_occurrence.slice(0, 10) >= today) return null
  const capped = schedule.end_mode === 'after_occurrences' && schedule.max_occurrences != null
  // An open-ended entry drops the occurrences before today: the walk starts there. A capped
  // one owes every occurrence from its date, so it walks from the date and shows those
  // before today as overdue.
  const start = parseEntryDate(capped ? schedule.next_occurrence : `${today}T00:00:00`)
  const limit = schedule.cadence === 'semi_monthly' ? FORECAST_MONTH_LIMIT : FORECAST_STEP_LIMIT
  const first = generateOccurrences(schedule, start, new Date(start.getTime() + FIRST_FROM_TODAY_REACH_MS), limit)[0]
  if (first) {
    const firstDay = first.toISOString().slice(0, 10)
    return {
      message: `This date is in the past. The first occurrence will be ${formatEntryDate(first)}${firstDay < today ? ', shown as overdue' : ''}.`,
      firstDay,
    }
  }
  return { message: 'This date is in the past, and the schedule has no occurrence left from today.', firstDay: null }
}

/**
 * "Use next year": the `datetime-local` value with its year set to the year after
 * `today`'s (Manila's), keeping its month, day and time; Feb 29 becomes Feb 28 when that
 * year is not a leap year. An unreadable value is returned as it is.
 */
export function moveToNextYear(value: string, today: string = manilaToday()): string {
  const match = /^\d{4}-(\d{2})-(\d{2})(.*)$/.exec(value)
  if (!match) return value
  const year = Number(today.slice(0, 4)) + 1
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  const day = match[1] === '02' && match[2] === '29' && !leap ? '28' : match[2]
  return `${String(year).padStart(4, '0')}-${match[1]}-${day}${match[3]}`
}

/**
 * `repeat` of `POST /transactions/repeating`: the schedule fields without the date (the
 * first occurrence is the transaction's own date) and with the settlement picked.
 */
export function repeatScheduleOf(fields: ScheduleFields, settlement: Settlement): RepeatScheduleInput {
  const { next_occurrence: _firstOccurrence, ...repeat } = fields
  return { ...repeat, settlement }
}

/** Where a refused `POST /transactions/repeating` points: the first error's request location. */
export interface RepeatingRefusal {
  /** `transaction` or `repeat` for a 422 with a request location, else null. */
  part: 'transaction' | 'repeat' | null
  /** The field inside that part (`description`, `max_occurrences`), or null (the part as a whole). */
  field: string | null
  message: string
}

/**
 * The first error of a refused repeating save. A validation list (422) carries
 * `loc` = `["body", "transaction" | "repeat", field, ...]`; a string detail (a
 * refusal by a rule) names no field.
 */
export function repeatingRefusal(detail: unknown): RepeatingRefusal | null {
  if (typeof detail === 'string') return { part: null, field: null, message: detail }
  if (!Array.isArray(detail) || detail.length === 0) return null
  const first = detail[0] as { loc?: unknown; msg?: unknown }
  const message = typeof first?.msg === 'string' ? first.msg : ''
  const loc = Array.isArray(first?.loc) ? first.loc : []
  const part = loc[0] === 'body' && (loc[1] === 'transaction' || loc[1] === 'repeat') ? loc[1] : null
  const field = part !== null && typeof loc[2] === 'string' ? loc[2] : null
  return { part, field, message }
}

/** A Repeat schedule control that can carry a refused field's error. */
export type RepeatControl = 'cadence' | 'day' | 'end_mode' | 'end_date' | 'max_occurrences' | 'kind' | 'settlement'

/**
 * The schedule control a refused `repeat` field is shown on, for every field of the API's
 * `RepeatSchedule`, or null (an unknown field, or the schedule as a whole: the Repeat
 * section's own line).
 */
export function repeatFieldControl(field: string | null): RepeatControl | null {
  switch (field) {
    case 'anchor_day':
    case 'day_rule':
      return 'day'
    case 'billing_kind':
      return 'kind'
    case 'cadence':
    case 'end_mode':
    case 'end_date':
    case 'max_occurrences':
    case 'settlement':
      return field
    default:
      return null
  }
}
