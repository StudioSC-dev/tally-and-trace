// Bills, cards and loans that can change while a payment form is open (STU-993), and a server that lists them, takes
// their payments and refuses as `backend/app/services/due_confirmation.py` and `due_marker.py` do. The replies and the
// keys are `saveServer`'s. Every figure is made up.
import type { Page, Route } from '@playwright/test'
import type {
  Account,
  CardCreditDetail,
  CardStatementDue,
  CurrencyCode,
  DashboardDue,
  EntryOccurrence,
  EntryOccurrences,
  FullBudgetEntry,
  FullTransaction,
  LimitedTransaction,
  Payable,
  RecurringMissed,
  ScheduledList,
  ScheduledRow,
  SharedFullBudgetEntry,
  UpcomingOccurrence,
} from '@tally-trace/shared'
import { household, householdDialogRoutes, householdSaveRoutes, householdWishlistRoutes, mockHousehold, withNothingDue } from './fixtures/household'
import type { HouseholdData } from './fixtures/household'
import { addRoutes } from './mockApi'
import type { ApiMock } from './mockApi'
import { saveServer } from './saves'
import type { Answer, SaveServer, Try } from './saves'

export const TODAY = household.today
/** The last day the due list and a refusal look at. */
const WINDOW_END = '2026-04-11'
export const DUE_CHANGED = 'What is owed changed since you confirmed; check it and try again'

/** One occurrence of a recurring entry. */
export interface Day {
  /** Its scheduled day, which names it. */
  day: string
  /** The day it is due, if that was moved. */
  due?: string
  /** The held (unposted) transaction that stands for it. */
  held?: number
  /**
   * Another payment is held for it, on an account that the schedule doesn't count, by the reader or by someone else.
   * Only whoever holds it is told, as `held_elsewhere` does.
   */
  elsewhere?: 'mine' | 'theirs'
  /** Paid already, by a transaction the reader can read. */
  paid?: boolean
  /** Paid already, from an account the reader can't see: all they are told is that this isn't owed any more. */
  paidUnseen?: boolean
  /** How many before it the list leaves out. */
  omittedBefore?: number
}

export interface Entry {
  entry: FullBudgetEntry | SharedFullBudgetEntry
  days: Day[]
  /** An installment: only its oldest month is listed. */
  capped?: boolean
  /** How many of the days are listed, but for one asked for: a list that is cut short. */
  listed?: number
  /** A payment moves the schedule on, so the day paid and those before it are off it, as on the server. */
  movesOn?: boolean
  /** The reader may no longer record any of its days. */
  readOnly?: boolean
  /** Its days before today stand in one row, as `missed` lists them. */
  missed?: boolean
  /** Its row in `missed` comes without an amount and a currency, as from an older server. */
  older?: boolean
  /** It has a last payment, of this amount: then each missed day is among the payables too. */
  last?: number
  /** Its dates say how many are due, and how many stand before each, as the server's do. */
  counts?: boolean
  /** The account that a payment without one of its own is on, when the entry was moved to it since it was read; null for one the reader can't see. */
  movedTo?: number | null
}

/** What a card or a loan owes, and the marker its rows carry; null when it has no row on the due list. */
export interface Debt {
  accountId: number
  name: string
  source: 'statement' | 'loan'
  marker: string | null
  items: { due_date: string | null; amount: number }[]
  /** Installment months the card form can post, each adding this much. */
  postable?: number
  /** It is still listed, with nothing left that a payment of the card would clear. */
  cleared?: boolean
  /** What the run posts instead of them: nothing, or another card's. */
  runPosts?: 'nothing' | 'another'
}

/** A payment the server wrote down. */
export interface Recorded {
  what: string
  amount: number
}

export interface Books {
  entries: Entry[]
  debts: Debt[]
  held: FullTransaction[]
  accounts?: Account[]
  /** A server from before STU-1023, which knows nothing of the currency or the account that a payment is held in. */
  older?: boolean
}

export interface PayServer extends SaveServer {
  api: ApiMock
  /** What there is to pay, which a test changes as someone else would. */
  books: Required<Books>
  recorded: Recorded[]
  /** The due list as it is now. */
  due: () => DashboardDue
  /** How often the due list was read. */
  dueReads: () => number
  /** Answers the due list's reads from now on with a 500. */
  dueDown: (down: boolean) => void
  /** How many held payments one page of the due list has from now on (50). */
  heldPerPage: (size: number) => void
}

const cents = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100
const wall = (value: string): string => value.slice(0, 10)

let nextId = 9300
/** A monthly expense from the payroll account, unless `over` says otherwise. */
export const entryOf = (name: string, amount: number, next: string, over: Partial<FullBudgetEntry> = {}): FullBudgetEntry => ({
  view: 'full',
  id: ++nextId,
  entry_type: 'expense',
  name,
  amount,
  currency: 'PHP',
  cadence: 'monthly',
  next_occurrence: `${next}T00:00:00`,
  lead_time_days: 0,
  end_mode: 'indefinite',
  account_id: 11,
  is_active: true,
  kind: 'cash',
  settlement: 'manual',
  tags: [],
  created_at: '2025-06-01T00:00:00',
  permissions: { can_edit: true, can_delete: true, can_post: true, can_revert: true, can_tag: true },
  created_by: 'Mara S.',
  ...over,
})

/** A held transaction out of the payroll account. */
export const heldOf = (id: number, day: string, description: string, amount: number, over: Partial<FullTransaction> = {}): FullTransaction => ({
  view: 'full',
  id,
  account_id: 11,
  amount,
  currency: 'PHP',
  description,
  transaction_type: 'debit',
  transaction_date: `${day}T00:00:00`,
  is_posted: false,
  is_reconciled: false,
  is_recurring: false,
  transfer_fee: 0,
  tags: [],
  category_id: 22,
  created_at: `${day}T09:00:00`,
  updated_at: `${day}T09:00:00`,
  permissions: { can_edit: true, can_delete: true, can_post: true, can_revert: true, can_tag: true },
  created_by: 'Mara S.',
  ...over,
})

/** The held transfer that pays an account. */
export const heldInto = (id: number, day: string, description: string, amount: number, to: number, over: Partial<FullTransaction> = {}): FullTransaction =>
  heldOf(id, day, description, amount, { transaction_type: 'transfer', transfer_from_account_id: 11, transfer_to_account_id: to, category_id: 29, ...over })

const DUE_FIELDS = ['confirmed_due_date', 'confirmed_amount', 'due_marker'] as const

export async function payServer(page: Page, books: Books, base: HouseholdData = household): Promise<PayServer> {
  const own: Required<Books> = { accounts: [], older: false, ...books }
  const nothing = withNothingDue({ ...base, accounts: [...base.accounts, ...own.accounts] })
  const data: HouseholdData = {
    ...nothing,
    entries: [...own.entries.map((e) => e.entry), ...nothing.entries],
    transactions: [...own.held, ...nothing.transactions],
  }
  const recorded: Recorded[] = []
  /** The payments that a key can undo. */
  const undoable = new Map<string, { e: Entry; day: Day; made: Recorded; id: number; undone: boolean }>()
  let down = false
  let perPage = 50

  const accountName = (id: number | null | undefined): string => data.accounts.find((a) => a.id === id)?.name ?? ''
  const debtOf = (accountId: number | null | undefined): Debt | undefined => own.debts.find((d) => d.accountId === accountId)
  const takesMarker = (accountId: number | null | undefined): boolean =>
    ['credit', 'loan'].includes(data.accounts.find((a) => a.id === accountId)?.account_type ?? '')
  const marked = (accountId: number | null | undefined): { due_marker?: string } => {
    const marker = debtOf(accountId)?.marker
    return marker ? { due_marker: marker } : {}
  }
  const heldById = (id: number | undefined): FullTransaction | undefined => own.held.find((t) => t.id === id && !t.is_posted)
  /** The currency a payment's amount is in: its account's, whatever its own label says. */
  const currencyOn = (accountId: number | null | undefined): CurrencyCode | undefined => data.accounts.find((a) => a.id === accountId)?.currency
  /** The held transaction that pays the day (`can_stand_for`): money received is no payment of an expense. */
  const payingOf = (e: Entry, day: Day): FullTransaction | undefined => {
    const held = heldById(day.held)
    return held && e.entry.entry_type === 'expense' && held.transaction_type === 'credit' ? undefined : held
  }
  const heldCurrency = (e: Entry, day: Day): CurrencyCode | null => {
    const held = day.paid ? undefined : payingOf(e, day)
    return held?.permissions.can_edit ? (currencyOn(held.account_id) ?? null) : null
  }
  const heldElsewhere = (e: Entry, day: Day): boolean => day.elsewhere === 'mine' && !day.paid && !day.paidUnseen && payingOf(e, day) === undefined
  /** As `refuse_held_elsewhere`. */
  const refuseElsewhere = (e: Entry, days: readonly Day[], advice: string): Answer | null => {
    const day = own.older ? undefined : days.find((d) => heldElsewhere(e, d))
    if (!day) return null
    const when = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${dueOf(day)}T00:00:00Z`))
    return refuse(409, `You already have a payment for ${when} on another account. ${advice}`)
  }
  const face = (t: FullTransaction): number => (t.loan_payment_kind ? cents(t.amount + (t.transfer_fee ?? 0)) : (t.projected_amount ?? t.amount))
  const amountOf = (e: Entry, day: Day): number => {
    const held = heldById(day.held)
    // In the entry's currency, so a payment held in another one says nothing.
    return held && (held.projected_currency ?? held.currency) === e.entry.currency ? face(held) : e.last !== undefined && day === e.days[e.days.length - 1] ? e.last : e.entry.amount
  }
  const dueOf = (day: Day): string => day.due ?? day.day
  const scheduled = (e: Entry): Day[] => (e.movesOn ? e.days.slice(e.days.map((d) => d.paid === true).lastIndexOf(true) + 1) : e.days)
  const unpaid = (e: Entry): Day[] => (e.entry.is_active ? scheduled(e).filter((d) => !d.paid && !d.paidUnseen) : [])

  // ─── What it lists ────────────────────────────────────────────────────────

  const due = (page = 1): DashboardDue => {
    const payables: Payable[] = []
    const later: UpcomingOccurrence[] = []
    for (const e of own.entries) {
      const { entry } = e
      for (const day of unpaid(e)) {
        if (heldById(day.held) && dueOf(day) <= TODAY) continue
        if (dueOf(day) > WINDOW_END) continue
        if (e.missed && e.last === undefined && dueOf(day) < TODAY) continue
        if (dueOf(day) <= TODAY) {
          payables.push({
            account_id: entry.account_id ?? 11,
            account_name: accountName(entry.account_id),
            overflow_account_id: null,
            overflow_account_name: null,
            currency: entry.currency,
            due_date: TODAY,
            original_date: dueOf(day),
            overdue: dueOf(day) < TODAY,
            name: entry.name,
            amount: amountOf(e, day),
            source: 'budget_entry',
            source_id: entry.id,
            occurrence_date: day.day,
            settlement: 'manual',
            can_mark_paid: !e.readOnly,
            ...(entry.kind ? { kind: entry.kind } : {}),
            ...marked(entry.transfer_to_account_id),
          })
        } else {
          later.push({
            view: 'full',
            entry_id: entry.id,
            name: entry.name,
            occurrence_date: day.day,
            effective_date: dueOf(day),
            entry_type: entry.entry_type,
            is_transfer: entry.transfer_to_account_id != null,
            kind: entry.kind ?? null,
            plan_kind: entry.kind === 'subscription' ? 'subscription' : null,
            amount: amountOf(e, day),
            currency: entry.currency,
            account_name: accountName(entry.account_id),
            transfer_to_account_name: entry.transfer_to_account_id != null ? accountName(entry.transfer_to_account_id) : null,
            capped: false,
            can_mark_paid: !e.readOnly,
            recordable: true,
            auto_post: null,
            block_reason: null,
            can_review: false,
            ...marked(entry.transfer_to_account_id),
          })
        }
      }
    }
    const statements: CardStatementDue[] = own.debts
      .filter((d) => d.source === 'statement' && d.marker !== null && d.items.length > 0)
      .map((d) => ({
        account_id: d.accountId,
        name: d.name,
        currency: 'PHP',
        close_date: '2026-02-20',
        due_date: d.items[0]?.due_date ?? '2026-03-13',
        clear_through: d.cleared ? 0 : total(d),
        statement_count: 1,
        oldest_due: d.items[0]?.due_date ?? '2026-03-13',
        overdue: false,
        incomplete: false,
        unposted_installments: d.postable ? 1 : 0,
        unposted_postable: d.postable ? 1 : 0,
        ...marked(d.accountId),
      }))
    // A statement is among the payables too, which "To pay by" adds up.
    for (const d of own.debts) {
      if (d.source !== 'statement' || d.marker === null) continue
      for (const item of d.items) {
        const day = item.due_date ?? '2026-03-13'
        payables.push({
          account_id: 11, account_name: accountName(11), overflow_account_id: null, overflow_account_name: null, currency: 'PHP',
          due_date: day < TODAY ? TODAY : day, original_date: day, overdue: day < TODAY, name: d.name, amount: item.amount,
          source: 'statement', source_id: d.accountId, can_mark_paid: false,
        })
      }
    }
    const missed = own.entries.flatMap((e): RecurringMissed[] => {
      const { entry } = e
      const days = e.missed ? unpaid(e).filter((d) => dueOf(d) < TODAY && !heldById(d.held)) : []
      if (days.length === 0) return []
      // As the server has it: only for a bill with one date, in the bill's own currency.
      const bill = entry.entry_type === 'expense' && entry.transfer_to_account_id == null && entry.kind === 'cash'
      const costs = bill && days.length === 1
      return [
        {
          view: 'full',
          entry_id: entry.id,
          name: entry.name,
          entry_type: entry.entry_type,
          kind: entry.kind ?? null,
          plan_kind: null,
          is_transfer: entry.transfer_to_account_id != null,
          capped: e.last !== undefined,
          account_name: accountName(entry.account_id),
          count: days.length,
          oldest: days[0].day,
          oldest_effective: dueOf(days[0]),
          unlinked_count: days.length,
          oldest_unlinked: days[0].day,
          pending_transaction_ids: [],
          ...(e.older ? {} : { amount: costs ? amountOf(e, days[0]) : null, currency: costs ? entry.currency : null }),
          can_mark_paid: !e.readOnly,
          auto_post: null,
          block_reason: null,
          can_review: false,
          ...marked(entry.transfer_to_account_id),
        },
      ]
    })
    const rows = own.held.filter((t) => !t.is_posted && wall(t.transaction_date) <= TODAY).map((t) => ({ ...t, ...marked(t.transfer_to_account_id) }))
    const listOf = (items: UpcomingOccurrence[]) => ({ items, total: items.length, auto_post_scheduled: true })
    return {
      ...nothing.due,
      payables,
      card_statements_due: statements,
      missed,
      unposted: { items: rows.slice((page - 1) * perPage, page * perPage), total: rows.length, page, page_size: perPage, has_more: rows.length > page * perPage },
      upcoming_occurrences: listOf(later.filter((o) => o.plan_kind !== 'subscription')),
      subscription_occurrences: listOf(later.filter((o) => o.plan_kind === 'subscription')),
    }
  }
  const total = (d: Debt): number => cents(d.items.reduce((sum, item) => sum + item.amount, 0))

  /** What `due_unposted` counts. */
  const dueNow = (e: Entry): Day[] => (e.counts !== false ? unpaid(e).filter((d) => dueOf(d) <= TODAY) : [])
  const occurrences = (e: Entry, include: string | null): EntryOccurrences => ({
    entry_id: e.entry.id,
    today: TODAY,
    capped: e.capped === true,
    kind: e.entry.kind ?? null,
    due_unposted: dueNow(e).length,
    oldest_due: dueNow(e)[0]?.day ?? null,
    latest_due: dueNow(e).at(-1)?.day ?? null,
    oldest_unrecorded: unpaid(e)[0]?.day ?? null,
    omitted: 0,
    occurrences: (e.capped ? unpaid(e).slice(0, 1) : e.entry.is_active ? scheduled(e).filter((d, i) => i < (e.listed ?? Infinity) || d.day === include) : []).map((d): EntryOccurrence => ({
      occurrence_date: d.day,
      effective_date: dueOf(d),
      due: dueOf(d) <= TODAY,
      linked: d.paid ? 'posted' : heldById(d.held) ? 'pending' : null,
      ...(own.older ? {} : { held_currency: heldCurrency(e, d), held_elsewhere: heldElsewhere(e, d) }),
      skipped_before: e.counts !== false ? unpaid(e).filter((x) => x.day < d.day).length : 0,
      omitted_before: d.omittedBefore ?? 0,
    })),
  })

  const credit = (accountId: number): CardCreditDetail => {
    const debt = debtOf(accountId)
    const full = debt ? total(debt) : 0
    return {
      account_id: accountId,
      name: accountName(accountId),
      currency: 'PHP',
      credit: null,
      rule: null,
      statements: [
        {
          close_date: '2026-02-20',
          due_date: debt?.items[0]?.due_date ?? '2026-03-13',
          due_overridden: false,
          computed_due_date: '2026-03-13',
          period_start: '2026-01-21',
          usual_start: '2026-01-21',
          usual_close: '2026-02-20',
          close_overridden: false,
          start_overridden: false,
          status: full > 0 ? 'open' : 'paid',
          owed: full,
          clear_through: full,
          outstanding: full,
          incomplete: false,
          minimum_due: { amount: Math.min(full, 850), remaining: Math.min(full, 850), source: 'statement', reason: null, complete: true, assumptions: [], inputs: null },
          unposted_installments: debt?.postable ? 1 : 0,
          unposted_postable: debt?.postable ? 1 : 0,
        },
      ],
      open_cycle: null,
      unposted: debt?.postable ? { count: 1, postable: 1, oldest_close: '2026-02-20', oldest_due: '2026-03-13' } : null,
    }
  }

  // ─── What it takes ────────────────────────────────────────────────────────

  const refuse = (status: number, detail: unknown): Answer => ({ status, json: { detail } })
  const dueChanged = (source: string, id: number, name: string, items: readonly { due_date: string | null; amount: number }[]): Answer =>
    refuse(409, { code: 'due_changed', message: DUE_CHANGED, source, source_id: id, name, currency: 'PHP', items, total: cents(items.reduce((sum, i) => sum + i.amount, 0)) })

  /** The marker of the card or loan a payment goes into, against what is owed now. */
  const checkMarker = (accountId: number, sent: unknown): Answer | null => {
    const debt = debtOf(accountId)
    if (!debt || sent === debt.marker) return null
    return dueChanged(debt.source, debt.accountId, debt.name, debt.items)
  }
  /** Takes a payment off what is owed, oldest first, and gives it another marker. */
  const paidInto = (accountId: number | null | undefined, amount: number): void => {
    const debt = debtOf(accountId)
    if (!debt) return
    let left = amount
    debt.items = debt.items.flatMap((item) => {
      const taken = Math.min(left, item.amount)
      left = cents(left - taken)
      return taken >= item.amount ? [] : [{ ...item, amount: cents(item.amount - taken) }]
    })
    if (debt.marker !== null) debt.marker = debt.items.length > 0 ? `${debt.marker}+` : null
  }
  const post = (t: FullTransaction, amount = t.amount): FullTransaction => {
    t.is_posted = true
    t.amount = amount
    t.updated_at = `${TODAY}T10:00:00`
    for (const e of own.entries) for (const day of e.days) if (day.held === t.id) day.paid = true
    paidInto(t.transfer_to_account_id, cents(amount + (t.loan_payment_kind ? (t.transfer_fee ?? 0) : 0)))
    recorded.push({ what: t.description ?? '', amount })
    return t
  }

  /** A payment moves the schedule on, or its Undo back, to the oldest day that isn't paid. */
  const follow = (e: Entry): void => {
    const next = e.movesOn && unpaid(e)[0]
    if (next) e.entry.next_occurrence = `${next.day}T00:00:00`
  }

  /** What was recorded, as the reader may see it. */
  const paymentOf = (e: Entry, body: Record<string, unknown>, id: number, day: string, amount: number): FullTransaction | LimitedTransaction => {
    const { entry } = e
    const accountId = typeof body.account_id === 'number' ? body.account_id : e.movedTo === undefined ? entry.account_id : e.movedTo
    const date = `${wall(String(body.transaction_date ?? day))}T00:00:00`
    const currency = data.accounts.find((a) => a.id === accountId)?.currency ?? entry.currency
    const full = heldOf(id, day, entry.name, amount, { is_posted: body.is_posted !== false, currency, transaction_date: date, budget_entry_id: entry.id, ...(accountId == null ? {} : { account_id: accountId }) })
    if (accountId !== null) return full
    return {
      view: 'limited', id, permissions: full.permissions, created_by: null, date, display_description: entry.name, amount, transfer_fee: null, currency, transaction_type: 'debit',
      is_posted: true, category_name: null, account: { id: null, name: "Someone's account" }, counterpart: null, tags: [],
    }
  }

  /** Undo of a payment that one press recorded, as `payment_undo.py` does it: only while nothing has changed since. */
  const undo = (e: Entry, body: Record<string, unknown>): Answer => {
    const paid = undoable.get(String(body.payment_key))
    if (!paid || paid.e !== e) return refuse(404, 'There is nothing to undo')
    if (paid.undone || !recorded.includes(paid.made)) return refuse(409, "This payment or its bill changed, so it can't be undone")
    paid.undone = true
    paid.day.paid = false
    recorded.splice(recorded.indexOf(paid.made), 1)
    follow(e)
    return { status: 200, json: { entry_id: e.entry.id, transaction_id: paid.id } }
  }

  /** Records every day that is due. */
  const materializeDue = (e: Entry): Answer => {
    const refused = refuseElsewhere(e, unpaid(e).filter((d) => dueOf(d) <= TODAY), 'Mark these dates paid one at a time.')
    if (refused) return refused
    const results = unpaid(e).filter((d) => dueOf(d) <= TODAY).map((day) => {
      const amount = amountOf(e, day)
      day.paid = true
      recorded.push({ what: e.entry.name, amount })
      return { occurrence_date: day.day, outcome: 'created', transaction: paymentOf(e, {}, 9900 + recorded.length, day.day, amount) }
    })
    follow(e)
    return { status: 200, json: { entry_id: e.entry.id, results, next_occurrence: e.entry.next_occurrence, is_active: e.entry.is_active } }
  }

  /** The amount against the currency of the payment it goes on, as `refuse_other_currency` and `_refuse_held_currency` do. */
  const checkCurrency = (e: Entry, body: Record<string, unknown>, held?: FullTransaction): Answer | null => {
    if (own.older || body.amount === undefined) return null
    const account = typeof body.account_id === 'number' ? body.account_id : e.movedTo === undefined ? e.entry.account_id : e.movedTo
    const is = currencyOn(held ? held.account_id : account)
    if (is === undefined) return null
    if (body.amount_currency !== undefined) return body.amount_currency === is ? null : refuse(400, `This payment is in ${is}. Enter the amount in ${is}.`)
    return held && is !== (currencyOn(e.entry.account_id) ?? e.entry.currency) ? refuse(400, `This payment is held in ${is}. Leave the amount out to keep the held one, or change it in Activity.`) : null
  }

  const materialize = (e: Entry, body: Record<string, unknown>, key: string | undefined): Answer => {
    const { entry } = e
    const day = e.days.find((d) => d.day === wall(String(body.occurrence_date)))
    const checked = DUE_FIELDS.some((field) => body[field] !== undefined)
    const into = entry.transfer_to_account_id
    const done = (outcome: string, status: number, t: Partial<FullTransaction>): Answer => ({
      status,
      json: paymentOf(e, body, t.id ?? 9900 + recorded.length, day?.day ?? TODAY, t.amount ?? entry.amount),
      headers: { 'X-Occurrence-Outcome': outcome, 'X-Occurrence-Recorded': day?.day ?? '' },
    })
    if (checked && (body.confirmed_due_date === undefined || body.confirmed_amount === undefined)) return refuse(422, 'Send confirmed_due_date and confirmed_amount together')
    const second = (): Answer | null =>
      day && body.second_payment !== true ? refuseElsewhere(e, [day], "It isn't posted yet, so nothing was recorded. To add a second one, use Mark paid in the app.") : null
    if (body.is_posted === false) {
      const refused = second()
      if (refused) return refused
      const wrong = checkCurrency(e, body)
      if (wrong) return wrong
      const amount = typeof body.amount === 'number' ? body.amount : entry.amount
      recorded.push({ what: `${entry.name}, charged`, amount })
      return done('created', 201, { amount })
    }
    if (day?.paid) return done('already_posted', 200, {})
    if (checked) {
      if (!day || day.paidUnseen || !entry.is_active || dueOf(day) !== body.confirmed_due_date || cents(amountOf(e, day)) !== body.confirmed_amount) {
        const items = unpaid(e)
          .filter((d) => dueOf(d) <= WINDOW_END || d === day)
          .map((d) => ({ due_date: dueOf(d), amount: amountOf(e, d) }))
          .sort((a, b) => a.due_date.localeCompare(b.due_date) || a.amount - b.amount)
        return dueChanged('budget_entry', entry.id, entry.name, items)
      }
      if (takesMarker(into)) {
        if (body.due_marker === undefined) return refuse(422, 'Send due_marker too: this entry pays a card or loan')
        const changed = checkMarker(Number(into), body.due_marker)
        if (changed) return changed
      } else if (body.due_marker !== undefined) return refuse(422, 'due_marker is only for a payment into a card or loan')
    }
    if (!day) return refuse(422, 'Not an occurrence of this entry')
    const held = payingOf(e, day)
    if (held && !held.permissions.can_edit) return refuse(409, "This occurrence is recorded on a transaction you can't edit")
    const refused = second()
    if (refused) return refused
    const wrong = checkCurrency(e, body, held)
    if (wrong) return wrong
    if (held) {
      // As `_foreign_post_on_update`: one labelled in another currency than its account's needs the figure in that.
      const is = currencyOn(held.account_id)
      if (typeof body.amount !== 'number' && held.transaction_type !== 'transfer' && is !== undefined && (held.projected_currency ?? held.currency) !== is)
        return refuse(400, `Enter the amount in ${is} to post this foreign purchase`)
      post(held, typeof body.amount === 'number' ? body.amount : held.amount)
      follow(e)
      return done('posted_pending', 200, held)
    }
    const amount = typeof body.amount === 'number' ? body.amount : amountOf(e, day)
    day.paid = true
    paidInto(into, amount)
    const made: Recorded = { what: entry.name, amount }
    recorded.push(made)
    if (key !== undefined && body.account_id === undefined && entry.entry_type === 'expense' && into == null) undoable.set(key, { e, day, made, id: 9900 + recorded.length, undone: false })
    follow(e)
    return done('created', 201, { amount })
  }

  /** Saves the recurring form. The kind is worked out as `entry_kind` in `backend/app/services/recurring_kinds.py` does. */
  const editEntry = ({ entry }: Entry, body: Record<string, unknown>): Answer => {
    Object.assign(entry, body)
    const card = data.accounts.find((a) => a.id === entry.account_id)?.account_type === 'credit'
    const capped = entry.end_mode === 'after_occurrences' && entry.max_occurrences != null
    entry.kind = entry.entry_type !== 'expense' || entry.transfer_to_account_id != null ? null : !card ? 'cash' : entry.billing_kind === 'bill' ? 'bill' : capped ? 'installment' : (entry.billing_kind ?? 'subscription')
    return { status: 200, json: entry }
  }

  const payCard = (accountId: number, body: Record<string, unknown>): Answer => {
    const changed = body.due_marker === undefined ? null : checkMarker(accountId, body.due_marker)
    if (changed) return changed
    const amount = Number(body.received_amount ?? body.amount)
    recorded.push({ what: accountName(accountId), amount })
    paidInto(accountId, amount)
    return { status: 201, json: heldInto(9900 + recorded.length, TODAY, `Payment to ${accountName(accountId)}`, amount, accountId, { is_posted: true }) }
  }

  const saveTransaction = (t: FullTransaction, body: Record<string, unknown>): Answer => {
    if (body.expected_updated_at !== undefined && body.expected_updated_at !== t.updated_at) return refuse(409, { code: 'stale_copy', message: 'This entry was changed since you opened it.' })
    if (body.is_posted !== true) {
      if (body.due_marker !== undefined) return refuse(422, 'due_marker is only for posting a payment')
      Object.assign(t, body, { updated_at: `${TODAY}T11:00:00` })
      return { status: 200, json: t }
    }
    if (body.due_marker !== undefined) {
      if (!takesMarker(t.transfer_to_account_id)) return refuse(422, 'due_marker is only for a payment into a card or loan')
      const changed = checkMarker(Number(t.transfer_to_account_id), body.due_marker)
      if (changed) return changed
    }
    return { status: 200, json: post(t, typeof body.amount === 'number' ? body.amount : t.amount) }
  }

  const answer = (sent: Try): Answer => {
    const body = (sent.body ?? {}) as Record<string, unknown>
    const [, kind, id, action, more] = sent.path.split('/')
    if (kind === 'cards') return payCard(Number(id), body)
    if (kind === 'budget-entries') {
      if (id === 'post-due-installments') {
        const debt = own.debts.find((d) => d.postable)
        if (debt?.runPosts) return { status: 200, json: { trigger: 'button', throttled: false, posted: debt.runPosts === 'another' ? 1 : 0, skipped: {}, entries: [] } }
        if (debt?.postable) {
          debt.items = debt.items.map((item, i) => (i === 0 ? { ...item, amount: cents(item.amount + (debt.postable ?? 0)) } : item))
          delete debt.postable
          debt.marker = `${debt.marker ?? ''}p`
        }
        return { status: 200, json: { trigger: 'button', throttled: false, posted: debt ? 1 : 0, skipped: {}, entries: [] } }
      }
      const e = own.entries.find((x) => x.entry.id === Number(id))
      if (e && sent.method === 'PUT') return editEntry(e, body)
      if (e && action === 'materialize' && more === 'undo') return undo(e, body)
      if (e && action === 'materialize-due') return materializeDue(e)
      if (!e || action !== 'materialize') return refuse(404, 'Budget entry not found')
      return materialize(e, body, sent.key)
    }
    const t = own.held.find((x) => x.id === Number(id))
    return t ? saveTransaction(t, body) : refuse(404, 'Transaction not found')
  }

  // ─── The page's reads ─────────────────────────────────────────────────────

  const api = await mockHousehold(page, data)
  await addRoutes(page, [...householdDialogRoutes(data), ...householdSaveRoutes(data), ...householdWishlistRoutes()])
  let dueReads = 0
  await page.route('**/api/v1/**', async (route: Route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace('/api/v1', '')
    if (request.method() !== 'GET') return route.fallback()
    const json = (body: unknown) => route.fulfill({ status: 200, json: body })
    if (path === '/dashboard/due') {
      dueReads += 1
      return down ? route.fulfill({ status: 500, json: { detail: 'Internal Server Error' } }) : json(due(Number(new URL(request.url()).searchParams.get('unposted_page') ?? 1)))
    }
    if (path === '/transactions/scheduled') {
      const list = due()
      const items = [...list.upcoming_occurrences.items, ...list.subscription_occurrences.items]
        // The rows here carry no marker.
        .map((o): ScheduledRow => {
          const occurrence = { ...o }
          delete occurrence.due_marker
          return { kind: 'occurrence', day: o.effective_date ?? o.occurrence_date, occurrence }
        })
      return json({ items, total: items.length, transactions_total: 0, occurrences_total: items.length, occurrences_through: WINDOW_END, auto_post_scheduled: true, next_cursor: null } satisfies ScheduledList)
    }
    const entry = /^\/budget-entries\/(\d+)(\/occurrences)?$/.exec(path)
    const e = entry && own.entries.find((x) => x.entry.id === Number(entry[1]))
    if (entry?.[2] && e) {
      const include = new URL(request.url()).searchParams.get('include')
      if (include !== null && !scheduled(e).some((d) => d.day === include)) return route.fulfill({ status: 422, json: { detail: 'Not an occurrence of this schedule' } })
      return json(occurrences(e, include))
    }
    if (entry && e) return json(e.entry)
    const card = /^\/cards\/(\d+)\/credit$/.exec(path)
    if (card && debtOf(Number(card[1]))) return json(credit(Number(card[1])))
    const row = /^\/transactions\/(\d+)$/.exec(path)
    const t = row && own.held.find((x) => x.id === Number(row[1]))
    if (t) return json(t)
    return route.fallback()
  })
  const server = await saveServer(page, answer)
  return Object.assign(server, {
    api,
    books: own,
    recorded,
    due: () => due(),
    dueReads: () => dueReads,
    dueDown: (value: boolean) => {
      down = value
    },
    heldPerPage: (size: number) => {
      perPage = size
    },
  })
}
