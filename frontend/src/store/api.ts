import { createApi } from '@reduxjs/toolkit/query/react'
import { baseQueryWithReauth } from './baseQuery'

// ─── Re-export shared types so existing imports continue to work ──────────────
export type {
  CurrencyCode,
  Account,
  AccountType,
  Category,
  Allocation,
  AllocationType,
  BudgetPeriodFrequency,
  BudgetEntry,
  BudgetEntryType,
  RecurrenceFrequency,
  EndMode,
  Transaction,
  FullTransaction,
  SharedFullTransaction,
  LimitedTransaction,
  TransactionType,
  FullBudgetEntry,
  SharedFullBudgetEntry,
  LimitedBudgetEntry,
  RecordView,
  RecordPermissions,
  AccountRole,
  AccountPermissions,
  AccountRef,
  ShareRole,
  UserMatch,
  AccountShare,
  AccountShares,
  ReceivedShare,
  HouseholdShareCreate,
  HouseholdShare,
  HouseholdShares,
  ReceivedHouseholdShare,
  HouseholdView,
  HouseholdSharer,
  HouseholdMonthCurrency,
  HouseholdMonthKind,
  HouseholdMonthRow,
  HouseholdDashboard,
  HouseholdTransactions,
  HouseholdUpcoming,
  HouseholdMonthly,
  UpcomingItem,
  UpcomingItemOrEvent,
  WishlistItem,
  WishlistItemPriority,
  PaginatedResponse,
  AccountBalance,
  AllocationProgress,
  GoalsSummary,
  TransactionSummary,
  DashboardSnapshot,
  DashboardDue,
  QuickBalances,
  BudgetEntryMaterializeInput,
  ForcedDateInput,
  ForcedDateOptions,
  ForcedDateResult,
  CascadeUndoInput,
  EntryOccurrence,
  EntryOccurrences,
  MaterializeOutcome,
  MaterializeDueResult,
  OccurrenceOutcome,
  CashflowTimeline,
  CashflowTimelineEvent,
  CashflowShortfall,
  AccountShortfall,
  WishlistPlan,
  WishlistOutlook,
  WishlistReadiness,
  WishlistPlanItem,
  LoanKind,
  LoanAmortization,
  LoanPaymentKind,
  LoanPaymentRequest,
  LoanPrepaymentRequest,
  LoanSchedule,
  LoanScheduleRow,
  LimitedLoanSchedule,
  LoanScheduleResponse,
  CardStatementsResponse,
  CardCredit,
  CardCreditDetail,
  CardPaymentInput,
  CreditCheck,
  CreditStatus,
  MinimumDueRule,
  MinimumDuePreset,
  StatementDatesInput,
  StatementDatesReport,
  StatementDue,
  StatementDueInput,
  StatementMinimumInput,
  InstallmentAutoPostToggleInput,
  AutoPostToggleInput,
  AutoPostPreview,
  InstallmentReviewInput,
  InstallmentReviewResult,
  ReviewInstallmentsInput,
  ReviewInstallmentsResult,
  PostDueInstallmentsResult,
  BalanceHistoryEntry,
  LimitedEvent,
  LimitedTimelineEvent,
  Tag,
  TagRef,
  TagCreate,
  TagUpdate,
  TagSummaryReport,
  AccountInput,
  BudgetEntryInput,
  TransactionInput,
  DashboardComparison,
} from '@tally-trace/shared'

import type {
  Account,
  Category,
  DescriptionSuggestion,
  Allocation,
  AllocationCarryOverInput,
  BudgetPeriod,
  BudgetTransactionPage,
  BudgetEntry,
  Transaction,
  PaginatedResponse,
  AccountBalance,
  AllocationProgress,
  GoalsSummary,
  BudgetEntryMaterializeInput,
  ForcedDateInput,
  ForcedDateOptions,
  ForcedDateResult,
  CascadeUndoInput,
  EntryOccurrences,
  MaterializeOutcome,
  MaterializeDueResult,
  HeaderReader,
  UpcomingOccurrenceQuery,
  TransactionListOrder,
  UpcomingOccurrences,
  ScheduledList,
  ScheduledQuery,
  InstallmentPlans,
  TransactionSummary,
  CashflowTimeline,
  EstimateChoice,
  EstimateSettings,
  EstimateSettingsUpdate,
  ForecastHorizon,
  DashboardSnapshot,
  DashboardDue,
  QuickBalances,
  WishlistItem,
  WishlistPlan,
  WishlistOutlook,
  WishlistFreeFlow,
  LoanPaymentRequest,
  LoanPrepaymentRequest,
  LoanScheduleResponse,
  CardStatementsResponse,
  CardCredit,
  CardCreditDetail,
  CardPaymentInput,
  CloseDayChangeInput,
  CloseDayReport,
  MinimumDuePreset,
  StatementDatesInput,
  StatementDatesReport,
  StatementDueInput,
  StatementMinimumInput,
  InstallmentReview,
  InstallmentAutoPostToggleInput,
  AutoPostToggleInput,
  AutoPostPreview,
  InstallmentReviewInput,
  InstallmentReviewResult,
  ReviewInstallmentsInput,
  ReviewInstallmentsResult,
  PostDueInstallmentsResult,
  AccountShares,
  AccountShare,
  ReceivedShare,
  HouseholdShareCreate,
  HouseholdShare,
  HouseholdShares,
  ReceivedHouseholdShare,
  HouseholdView,
  HouseholdDashboard,
  HouseholdTransactions,
  HouseholdUpcoming,
  HouseholdMonthly,
  ShareCreate,
  ShareUpdate,
  UserMatch,
  Tag,
  TagCreate,
  TagUpdate,
  TagSummaryReport,
  AccountInput,
  BudgetEntryInput,
  TransactionInput,
  RepeatingTransactionInput,
  RepeatEditInput,
  RepeatingCreated,
  DashboardComparison,
} from '@tally-trace/shared'
import { readMaterializeHeaders } from '@tally-trace/shared'

/**
 * The response headers of a request, from the `meta` fetchBaseQuery hands to
 * `transformResponse` (passed through untouched by baseQueryWithReauth). No
 * response reads as no headers.
 */
function responseHeaders(meta: unknown): HeaderReader {
  if (typeof meta === 'object' && meta !== null && 'response' in meta && meta.response instanceof Response) {
    return meta.response.headers
  }
  return { get: () => null }
}

/** What recording installment months changes: the entries, their rows, card balances and credit, and envelopes. */
const INSTALLMENTS_POSTED = ['BudgetEntry', 'Transaction', 'Account', 'Allocation', 'Due'] as const

// ─── RTK Query API ────────────────────────────────────────────────────────────

// Creating, revoking or leaving a Household tag share changes which accounts, records,
// recurring entries and projections the holder sees, and which Household views exist.
const HOUSEHOLD_SHARE_CHANGED = [
  'HouseholdShare', 'ReceivedHouseholdShare', 'Household', 'Account', 'Transaction', 'BudgetEntry', 'Allocation', 'Due',
] as const

/** One queued save as sent: `url` relative to the API root, `idempotencyKey` on creates. */
/** The tag id of the ranked list alone, next to the plain `Allocation` tag every allocation query shares. */
const RANKED_TAG_ID = 'RANKED'

/** `GET` and `PUT /allocations/ranked`: the caller's ranked goals in rank order. */
export interface RankedAllocations {
  items: Allocation[]
}

/**
 * A new allocation, POST /allocations/. `carry_over_from` is server-managed, so it cannot be sent: a budget
 * switches carry with `carry_over`. A limit sent as null (or left out) means none.
 */
export type AllocationCreate = Omit<Partial<Allocation>, 'carry_over_from'> & AllocationCarryOverInput & {
  carry_over_from?: never
}

/**
 * An allocation edit: a date sent as null is cleared, one left out is kept; a budget's `target_amount` sent as
 * null clears its limit. `carry_over_from` is server-managed and cannot be sent: send `carry_over`.
 */
export type AllocationUpdate = Omit<Partial<Allocation>, 'target_date' | 'period_start' | 'period_end' | 'target_amount' | 'monthly_target' | 'carry_over_from'> & AllocationCarryOverInput & {
  target_amount?: number | null
  monthly_target?: number | null
  target_date?: string | null
  period_start?: string | null
  period_end?: string | null
  carry_over_from?: never
}

/** GET /allocations/{id}/transactions: one window's rows (`period_start` from `getBudgetPeriods`; the current window when left out). */
export interface BudgetTransactionsArgs {
  id: number
  period_start?: string
  limit?: number
  offset?: number
}

export interface OutboxSendArgs {
  method: 'POST' | 'PUT' | 'DELETE'
  url: string
  body?: unknown
  idempotencyKey?: string
}

/** The save's answer, and for a recorded occurrence what the server did with it (null for any other save). */
export interface OutboxAnswer {
  data: unknown
  outcome: MaterializeOutcome['outcome']
}

/** Long enough for a cold start on the free tier; after it the save is "not confirmed" and Retry is offered. */
export const OUTBOX_SEND_TIMEOUT_MS = 90_000

export const accountingApi = createApi({
  reducerPath: 'accountingApi',
  baseQuery: baseQueryWithReauth,
  // A save's invalidation runs inside its own settle, so its reload is already pending
  // when the save resolves. A read that was already out then is made again when it ends (`readAgain.ts`).
  invalidationBehavior: 'immediately',
  tagTypes: ['Account', 'Category', 'Transaction', 'Allocation', 'BudgetEntry', 'Wishlist', 'Tag', 'Share', 'ReceivedShare', 'HouseholdShare', 'ReceivedHouseholdShare', 'Household', 'QuickBalances', 'Due', 'Balance', 'FreeFlow', 'UsualSpending'],
  endpoints: (builder) => ({
    // ── Accounts ──────────────────────────────────────────────────────────────
    // `Balance` marks the figures a transaction save moves (balances, loan schedules). A list read only
    // to pick an account (`forSelector`, the Transactions page's) does not carry it, so a save does not
    // refetch it; it still changes with `Account`.
    getAccounts: builder.query<PaginatedResponse<Account>, { account_type?: string; is_active?: boolean; tag?: number; limit?: number; offset?: number; forSelector?: boolean; manilaDay?: string; afterSave?: number }>({
      // `forSelector` only shapes the cache entry and its tags; it is not sent. `manilaDay` is not sent either: it gives
      // the reload after Manila midnight its own cache entry, so it cannot join a request that started the day before.
      // `afterSave` does the same for a reload after a background save (`usePageReads`).
      query: (arg) => ({ url: 'accounts/', params: { ...arg, forSelector: undefined, manilaDay: undefined, afterSave: undefined } }),
      providesTags: (_result, _error, arg) => (arg.forSelector ? ['Account'] : ['Account', 'Balance']),
    }),
    getAccount: builder.query<Account, number>({
      query: (id) => `accounts/${id}`,
      providesTags: ['Account', 'Balance'],
    }),
    createAccount: builder.mutation<Account, AccountInput>({
      query: (account) => ({ url: 'accounts/', method: 'POST', body: account }),
      // An account's tags are effective tags on its transactions and entries.
      invalidatesTags: (_result, _error, account) =>
        account.tag_ids && account.tag_ids.length > 0 ? ['Account', 'Transaction', 'BudgetEntry', 'Due'] : ['Account'],
    }),
    updateAccount: builder.mutation<Account, { id: number; data: AccountInput }>({
      query: ({ id, data }) => ({ url: `accounts/${id}`, method: 'PUT', body: data }),
      invalidatesTags: (_result, _error, { data }) =>
        data.tag_ids !== undefined ? ['Account', 'Transaction', 'BudgetEntry', 'Due'] : ['Account', 'Due'],
    }),
    deleteAccount: builder.mutation<void, number>({
      query: (id) => ({ url: `accounts/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Account', 'Due'],
    }),
    // An owner, admin or editor gets the full schedule; a viewer gets the limited one.
    getLoanSchedule: builder.query<LoanScheduleResponse, number>({
      query: (id) => `accounts/${id}/loan-schedule`,
      providesTags: ['Account', 'Balance'],
    }),
    // Credit accounts only (anything else is a 400).
    getAccountStatements: builder.query<CardStatementsResponse, number>({
      query: (id) => `accounts/${id}/statements`,
      providesTags: ['Account', 'Transaction'],
    }),
    recordLoanPayment: builder.mutation<Transaction, { id: number; data: LoanPaymentRequest }>({
      query: ({ id, data }) => ({ url: `accounts/${id}/loan-payment`, method: 'POST', body: data }),
      invalidatesTags: ['Account', 'Transaction', 'Allocation', 'Due'],
    }),
    recordLoanPrepayment: builder.mutation<Transaction, { id: number; data: LoanPrepaymentRequest }>({
      query: ({ id, data }) => ({ url: `accounts/${id}/loan-prepayment`, method: 'POST', body: data }),
      invalidatesTags: ['Account', 'Transaction', 'Allocation', 'Due'],
    }),
    getAccountBalance: builder.query<AccountBalance, number>({
      query: (id) => `accounts/${id}/balance`,
      providesTags: ['Account', 'Balance'],
    }),
    // The bank presets for a card's minimum due rule. Static, so it carries no tag.
    getMinimumDuePresets: builder.query<MinimumDuePreset[], void>({
      query: () => 'accounts/minimum-due-presets',
    }),

    // ── Card credit, minimum due and payments (owner and admin only) ──────────
    // Available credit reads posted and pending transactions, recurring entries and
    // the card itself, so both credit queries provide all three tags: any transaction,
    // Mark paid or entry edit refreshes the figure.
    // `manilaDay` is not sent: the figures are worked out for a day, so each day is its own cache entry.
    getCardCredits: builder.query<{ items: CardCredit[] }, { manilaDay: string }>({
      query: () => 'cards/credit',
      providesTags: ['Account', 'Transaction', 'BudgetEntry'],
    }),
    // 404 for anyone who does not own or administer the card.
    getCardCredit: builder.query<CardCreditDetail, { accountId: number; manilaDay: string }>({
      query: ({ accountId }) => `cards/${accountId}/credit`,
      providesTags: ['Account', 'Transaction', 'BudgetEntry'],
    }),
    // One transfer into the card. A day after today is a planned payment.
    payCard: builder.mutation<Transaction, { accountId: number; data: CardPaymentInput }>({
      query: ({ accountId, data }) => ({ url: `cards/${accountId}/payments`, method: 'POST', body: data }),
      invalidatesTags: ['Account', 'Transaction', 'BudgetEntry', 'Allocation', 'Due'],
    }),
    // A card's closing day, with its installments and dues (STU-747). A dry run (`dry_run` not
    // false) writes nothing, so it invalidates nothing. A refusal is a 409 whose body is the
    // report (`refused` true), not `{detail}`; `closeDayRefusal` reads it. An apply sends
    // `idempotencyKey` as `Idempotency-Key`. Owner or admin only (404 otherwise).
    changeCloseDay: builder.mutation<CloseDayReport, { accountId: number; data: CloseDayChangeInput; idempotencyKey?: string }>({
      query: ({ accountId, data, idempotencyKey }) => ({
        url: `cards/${accountId}/closing-day`,
        method: 'POST',
        body: data,
        ...(idempotencyKey ? { headers: { 'Idempotency-Key': idempotencyKey } } : {}),
      }),
      // Installments and their rows move (Transaction, BudgetEntry, Allocation), printed dues move
      // (Due, Household, as setStatementDue), and the card's day changes (Account).
      invalidatesTags: (_result, _error, { data }) =>
        data.dry_run === false ? ['Account', 'Transaction', 'BudgetEntry', 'Allocation', 'Due', 'Household'] : [],
    }),
    // Set or clear the start and close printed on one statement (STU-827). A preview (`dry_run` true)
    // writes nothing, so it invalidates nothing. A 409 refusal is a report (`refused` true) or `{detail}`;
    // a 422 is `{detail}`. Rows move between statements and printed dues follow, so a save
    // invalidates what changeCloseDay does. A save sends `idempotencyKey` as `Idempotency-Key`, so a
    // retry after a lost response replays the stored result. Owner or admin only (404 otherwise).
    statementDates: builder.mutation<StatementDatesReport, { accountId: number; closeDate: string; data: StatementDatesInput; idempotencyKey?: string }>({
      query: ({ accountId, closeDate, data, idempotencyKey }) => ({
        url: `cards/${accountId}/statements/${closeDate}/dates`,
        method: 'POST',
        body: data,
        ...(idempotencyKey ? { headers: { 'Idempotency-Key': idempotencyKey } } : {}),
      }),
      invalidatesTags: (_result, _error, { data }) =>
        data.dry_run === false ? ['Account', 'Transaction', 'BudgetEntry', 'Allocation', 'Due', 'Household'] : [],
    }),
    // Enter the minimum a closed statement actually shows, replacing the estimate.
    setStatementMinimum: builder.mutation<{ close_date: string; amount: number }, { accountId: number; closeDate: string; data: StatementMinimumInput }>({
      query: ({ accountId, closeDate, data }) => ({
        url: `cards/${accountId}/statements/${closeDate}/minimum-due`,
        method: 'PUT',
        body: data,
      }),
      invalidatesTags: ['Account', 'Transaction', 'BudgetEntry', 'Due'],
    }),
    clearStatementMinimum: builder.mutation<void, { accountId: number; closeDate: string }>({
      query: ({ accountId, closeDate }) => ({
        url: `cards/${accountId}/statements/${closeDate}/minimum-due`,
        method: 'DELETE',
      }),
      invalidatesTags: ['Account', 'Transaction', 'BudgetEntry', 'Due'],
    }),
    // Enter the due date a statement shows, replacing its rolled due everywhere: the
    // forecast, the dashboard and the statements read these tags, and Household too.
    setStatementDue: builder.mutation<
      { close_date: string; due_date: string; computed_due: string },
      { accountId: number; closeDate: string; data: StatementDueInput }
    >({
      query: ({ accountId, closeDate, data }) => ({
        url: `cards/${accountId}/statements/${closeDate}/due-date`,
        method: 'PUT',
        body: data,
      }),
      invalidatesTags: ['Account', 'Transaction', 'BudgetEntry', 'Household', 'Due'],
    }),
    clearStatementDue: builder.mutation<void, { accountId: number; closeDate: string }>({
      query: ({ accountId, closeDate }) => ({
        url: `cards/${accountId}/statements/${closeDate}/due-date`,
        method: 'DELETE',
      }),
      invalidatesTags: ['Account', 'Transaction', 'BudgetEntry', 'Household', 'Due'],
    }),

    // ── Categories ────────────────────────────────────────────────────────────
    getCategories: builder.query<Category[], { is_expense?: boolean; is_active?: boolean }>({
      query: (params) => ({ url: 'categories/', params }),
      providesTags: ['Category'],
    }),
    getCategory: builder.query<Category, number>({
      query: (id) => `categories/${id}`,
      providesTags: ['Category'],
    }),
    createCategory: builder.mutation<Category, Partial<Category>>({
      query: (category) => ({ url: 'categories/', method: 'POST', body: category }),
      invalidatesTags: ['Category'],
    }),
    updateCategory: builder.mutation<Category, { id: number; data: Partial<Category> }>({
      query: ({ id, data }) => ({ url: `categories/${id}`, method: 'PUT', body: data }),
      invalidatesTags: ['Category'],
    }),
    deleteCategory: builder.mutation<void, number>({
      query: (id) => ({ url: `categories/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Category'],
    }),

    // ── Allocations ───────────────────────────────────────────────────────────
    getAllocations: builder.query<PaginatedResponse<Allocation>, { account_id?: number; allocation_type?: string; is_active?: boolean; ranked?: boolean; limit?: number; offset?: number; afterSave?: number }>({
      // `afterSave` is not sent (see `getAccounts`).
      query: (params) => ({ url: 'allocations/', params: { ...params, afterSave: undefined } }),
      providesTags: ['Allocation'],
    }),
    // The caller's ranked goals, top first, never paged (STU-786). It carries its own tag as well, so a reorder can
    // refresh this list without refreshing every other allocation query.
    getRankedAllocations: builder.query<RankedAllocations, void>({
      query: () => 'allocations/ranked',
      providesTags: [{ type: 'Allocation', id: RANKED_TAG_ID }],
    }),
    // Sends the complete order. The list on screen changes at once. When the answer comes, success or refusal, the
    // answer's own list is never written (it may be older than what the list now holds); a refusal puts the old
    // order back only if the list still holds the order this save put there, and the ranked list is read again so
    // the screen settles on what the server holds. The caller shows a refusal's reason.
    reorderRankedAllocations: builder.mutation<RankedAllocations, number[]>({
      query: (ids) => ({ url: 'allocations/ranked', method: 'PUT', body: { ids } }),
      // The order decides which goal gives way, so each goal's pace and flag are read again (STU-790).
      invalidatesTags: ['FreeFlow'],
      async onQueryStarted(ids, { dispatch, queryFulfilled }) {
        let before: number[] = []
        dispatch(
          accountingApi.util.updateQueryData('getRankedAllocations', undefined, (draft) => {
            before = draft.items.map((item) => item.id)
            const byId = new Map(draft.items.map((item) => [item.id, item]))
            const ordered = ids.map((id) => byId.get(id)).filter((item): item is Allocation => item !== undefined)
            if (ordered.length === draft.items.length) draft.items = ordered
          }),
        )
        try {
          await queryFulfilled
        } catch {
          dispatch(
            accountingApi.util.updateQueryData('getRankedAllocations', undefined, (draft) => {
              const now = draft.items.map((item) => item.id)
              if (now.length !== ids.length || now.some((id, index) => id !== ids[index])) return
              const byId = new Map(draft.items.map((item) => [item.id, item]))
              draft.items = before.flatMap((id) => byId.get(id) ?? [])
            }),
          )
        }
        dispatch(accountingApi.util.invalidateTags([{ type: 'Allocation', id: RANKED_TAG_ID }]))
      },
    }),
    getAllocation: builder.query<Allocation, number>({
      query: (id) => `allocations/${id}`,
      providesTags: ['Allocation'],
    }),
    createAllocation: builder.mutation<Allocation, AllocationCreate>({
      query: (allocation) => ({ url: 'allocations/', method: 'POST', body: allocation }),
      invalidatesTags: ['Allocation'],
    }),
    updateAllocation: builder.mutation<Allocation, { id: number; data: AllocationUpdate }>({
      query: ({ id, data }) => ({ url: `allocations/${id}`, method: 'PUT', body: data }),
      invalidatesTags: ['Allocation'],
    }),
    deleteAllocation: builder.mutation<void, number>({
      query: (id) => ({ url: `allocations/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Allocation'],
    }),
    getAllocationProgress: builder.query<AllocationProgress, number>({
      query: (id) => `allocations/${id}/progress`,
      providesTags: ['Allocation'],
    }),
    // A budget's last 12 windows, newest first (STU-795). A transaction save moves their figures.
    getBudgetPeriods: builder.query<BudgetPeriod[], number>({
      query: (id) => `allocations/${id}/periods`,
      providesTags: ['Allocation', 'Transaction'],
    }),
    // The rows one budget window counts, paged like `getTransactions` (STU-795).
    getBudgetTransactions: builder.query<BudgetTransactionPage, BudgetTransactionsArgs>({
      query: ({ id, ...params }) => ({ url: `allocations/${id}/transactions`, params }),
      providesTags: ['Allocation', 'Transaction'],
    }),
    getGoalsSummary: builder.query<GoalsSummary, void>({
      query: () => 'allocations/summary/goals',
      providesTags: ['Allocation'],
    }),

    // ── Budget Entries ────────────────────────────────────────────────────────
    getBudgetEntries: builder.query<PaginatedResponse<BudgetEntry>, {
      entry_type?: 'income' | 'expense'
      is_active?: boolean
      tag?: number
      before?: string
      after?: string
      limit?: number
      offset?: number
      /** Cursor: entries with a higher id, in id order (the page's last id). Sent without `offset`. */
      after_id?: number
      /** Not sent: it gives the reload after Manila midnight its own cache entry (see `getAccounts`). */
      manilaDay?: string
      /** Not sent either: the same, for the reload after a background save. */
      afterSave?: number
    }>({
      query: (params) => ({ url: 'budget-entries/', params: { ...params, manilaDay: undefined, afterSave: undefined } }),
      providesTags: ['BudgetEntry'],
    }),
    getBudgetEntry: builder.query<BudgetEntry, number>({
      query: (id) => `budget-entries/${id}`,
      providesTags: ['BudgetEntry'],
    }),
    createBudgetEntry: builder.mutation<BudgetEntry, BudgetEntryInput>({
      query: (entry) => ({ url: 'budget-entries/', method: 'POST', body: entry }),
      invalidatesTags: ['BudgetEntry', 'Transaction', 'Allocation', 'Due'],
    }),
    updateBudgetEntry: builder.mutation<BudgetEntry, { id: number; data: BudgetEntryInput }>({
      query: ({ id, data }) => ({ url: `budget-entries/${id}`, method: 'PUT', body: data }),
      invalidatesTags: ['BudgetEntry', 'Transaction', 'Allocation', 'Due'],
    }),
    deleteBudgetEntry: builder.mutation<void, number>({
      query: (id) => ({ url: `budget-entries/${id}`, method: 'DELETE' }),
      invalidatesTags: ['BudgetEntry', 'Transaction', 'Allocation', 'Due'],
    }),
    // Mark paid. The body is the transaction; the X-Occurrence* headers say what was recorded.
    materializeBudgetEntry: builder.mutation<MaterializeOutcome, { id: number; data: BudgetEntryMaterializeInput }>({
      query: ({ id, data }) => ({ url: `budget-entries/${id}/materialize`, method: 'POST', body: data }),
      transformResponse: (transaction: Transaction, meta) => ({ transaction, ...readMaterializeHeaders(responseHeaders(meta)) }),
      invalidatesTags: ['BudgetEntry', 'Transaction', 'Account', 'Allocation', 'Due'],
    }),
    // Force an occurrence onto another date (its scheduled day stays its identity), or put it back.
    setOccurrenceDate: builder.mutation<ForcedDateResult, { id: number; day: string; data: ForcedDateInput }>({
      query: ({ id, day, data }) => ({ url: `budget-entries/${id}/occurrences/${day}/date`, method: 'PUT', body: data }),
      invalidatesTags: ['BudgetEntry', 'Transaction', 'Account', 'Allocation', 'Due'],
    }),
    clearOccurrenceDate: builder.mutation<void, { id: number; day: string }>({
      query: ({ id, day }) => ({ url: `budget-entries/${id}/occurrences/${day}/date`, method: 'DELETE' }),
      invalidatesTags: ['BudgetEntry', 'Transaction', 'Account', 'Allocation', 'Due'],
    }),
    // What a refused date can become (Pay together, Delay all). Always fresh: the preview is only valid for the date asked.
    getForcedDateOptions: builder.query<ForcedDateOptions, { id: number; day: string; effectiveDate: string }>({
      query: ({ id, day, effectiveDate }) => ({
        url: `budget-entries/${id}/occurrences/${day}/date-options`,
        params: { effective_date: effectiveDate },
      }),
      keepUnusedDataFor: 0,
    }),
    // Undo a Delay all with the token it replied with (not the entry PUT, which would drop auto-post and forced dates).
    undoCascade: builder.mutation<BudgetEntry, { id: number; data: CascadeUndoInput }>({
      query: ({ id, data }) => ({ url: `budget-entries/${id}/cascade-undo`, method: 'POST', body: data }),
      invalidatesTags: ['BudgetEntry', 'Transaction', 'Account', 'Allocation', 'Due'],
    }),
    setLoanDueDate: builder.mutation<ForcedDateResult, { id: number; day: string; data: ForcedDateInput }>({
      query: ({ id, day, data }) => ({ url: `accounts/${id}/loan-due-dates/${day}/date`, method: 'PUT', body: data }),
      invalidatesTags: ['BudgetEntry', 'Transaction', 'Account', 'Allocation', 'Due'],
    }),
    clearLoanDueDate: builder.mutation<void, { id: number; day: string }>({
      query: ({ id, day }) => ({ url: `accounts/${id}/loan-due-dates/${day}/date`, method: 'DELETE' }),
      invalidatesTags: ['BudgetEntry', 'Transaction', 'Account', 'Allocation', 'Due'],
    }),
    // Post N due: every due occurrence of a non-capped subscription or cash expense at once.
    materializeDueBudgetEntry: builder.mutation<MaterializeDueResult, number>({
      query: (id) => ({ url: `budget-entries/${id}/materialize-due`, method: 'POST' }),
      invalidatesTags: ['BudgetEntry', 'Transaction', 'Account', 'Allocation', 'Due'],
    }),
    // Card installment review (STU-343 Plan B): what turning auto-post on would record, and its binding.
    getInstallmentReview: builder.query<InstallmentReview, number>({
      query: (id) => `budget-entries/${id}/auto-post-review`,
      providesTags: ['BudgetEntry', 'Transaction'],
    }),
    // Link the chosen duplicates, turn auto-post on and record every due month, in one commit.
    reviewInstallment: builder.mutation<InstallmentReviewResult, { id: number; data: InstallmentReviewInput }>({
      query: ({ id, data }) => ({ url: `budget-entries/${id}/auto-post-review`, method: 'POST', body: data }),
      invalidatesTags: [...INSTALLMENTS_POSTED],
    }),
    // Turn auto-post on for several clean installments at once; each entry commits on its own.
    reviewInstallments: builder.mutation<ReviewInstallmentsResult, ReviewInstallmentsInput>({
      query: (data) => ({ url: 'budget-entries/review-installments', method: 'POST', body: data }),
      invalidatesTags: [...INSTALLMENTS_POSTED],
    }),
    // Turn a reviewed installment's auto-post off; it stays reviewed.
    setInstallmentAutoPost: builder.mutation<BudgetEntry, { id: number; data: InstallmentAutoPostToggleInput }>({
      query: ({ id, data }) => ({ url: `budget-entries/${id}/auto-post`, method: 'POST', body: data }),
      invalidatesTags: ['BudgetEntry', 'Transaction', 'Account', 'Due'],
    }),
    // Archive a finished installment (STU-826); Unarchive brings it back and keeps it from auto-archiving.
    archiveBudgetEntry: builder.mutation<BudgetEntry, number>({
      query: (id) => ({ url: `budget-entries/${id}/archive`, method: 'POST' }),
      invalidatesTags: ['BudgetEntry'],
    }),
    unarchiveBudgetEntry: builder.mutation<BudgetEntry, number>({
      query: (id) => ({ url: `budget-entries/${id}/unarchive`, method: 'POST' }),
      invalidatesTags: ['BudgetEntry'],
    }),
    // Settlement of a cash entry (autopay or manual): what turning it on would post, and the toggle. On posts
    // each missed occurrence on its own day, so it invalidates what a posting does.
    getEntryAutoPostPreview: builder.query<AutoPostPreview, number>({
      query: (id) => `budget-entries/${id}/auto-post-preview`,
      providesTags: ['BudgetEntry', 'Transaction'],
    }),
    setEntryAutoPost: builder.mutation<BudgetEntry, { id: number; data: AutoPostToggleInput }>({
      query: ({ id, data }) => ({ url: `budget-entries/${id}/auto-post`, method: 'POST', body: data }),
      invalidatesTags: [...INSTALLMENTS_POSTED],
    }),
    // The same for a loan; an owner's or admin's (anyone else gets 404).
    getLoanAutoPostPreview: builder.query<AutoPostPreview, number>({
      query: (id) => `accounts/${id}/auto-post-preview`,
      providesTags: ['Account', 'Transaction'],
    }),
    setLoanAutoPost: builder.mutation<Account, { id: number; data: AutoPostToggleInput }>({
      query: ({ id, data }) => ({ url: `accounts/${id}/auto-post`, method: 'POST', body: data }),
      invalidatesTags: [...INSTALLMENTS_POSTED],
    }),
    // "Post due installments now": every postable month of the auto-post-on installments the caller can edit.
    postDueInstallments: builder.mutation<PostDueInstallmentsResult, void>({
      query: () => ({ url: 'budget-entries/post-due-installments', method: 'POST', body: { trigger: 'button' } }),
      invalidatesTags: [...INSTALLMENTS_POSTED],
    }),
    // The page-open run (Due and overdue, on mount): the same route as the button, with its own endpoint
    // name, so its trigger stays 'page_open'. A throttled or empty
    // run (posted 0) starts no refetch.
    postDueInstallmentsOnOpen: builder.mutation<PostDueInstallmentsResult, void>({
      query: () => ({ url: 'budget-entries/post-due-installments', method: 'POST', body: { trigger: 'page_open' } }),
      invalidatesTags: (result) => (result && result.posted > 0 ? [...INSTALLMENTS_POSTED] : []),
    }),
    // The occurrences Mark paid can record; `include` (YYYY-MM-DD) is always listed (422 when off the schedule).
    getEntryOccurrences: builder.query<EntryOccurrences, { id: number; include?: string }>({
      query: ({ id, include }) => ({ url: `budget-entries/${id}/occurrences`, params: include ? { include } : {} }),
      providesTags: ['BudgetEntry', 'Transaction'],
    }),
    // Future occurrences of recurring entries with no row yet, for Transactions Upcoming.
    // The filters are the transaction list's own names.
    getUpcomingOccurrences: builder.query<UpcomingOccurrences, UpcomingOccurrenceQuery>({
      query: (params) => {
        const searchParams = new URLSearchParams()
        params.account_ids?.forEach((id) => searchParams.append('account_ids', String(id)))
        params.transaction_types?.forEach((v) => searchParams.append('transaction_types', v))
        params.category_names?.forEach((name) => searchParams.append('category_names', name))
        if (params.uncategorized) searchParams.set('uncategorized', 'true')
        if (params.entered_by) searchParams.set('entered_by', params.entered_by)
        if (typeof params.tag === 'number') searchParams.set('tag', String(params.tag))
        if (params.search) searchParams.set('search', params.search)
        if (params.start_date) searchParams.set('start_date', params.start_date)
        if (params.end_date) searchParams.set('end_date', params.end_date)
        if (typeof params.limit === 'number') searchParams.set('limit', String(params.limit))
        if (params.plan) searchParams.set('plan', params.plan)
        return { url: 'budget-entries/upcoming-occurrences', params: searchParams }
      },
      providesTags: ['BudgetEntry', 'Transaction'],
    }),

    // Every active card installment plan the caller sees, with its next unrecorded charge.
    // `day` (the Manila day) is only the cache key: a new day is a new request.
    getInstallmentPlans: builder.query<InstallmentPlans, { day: string }>({
      query: () => 'budget-entries/installment-plans',
      providesTags: ['BudgetEntry', 'Transaction'],
    }),

    // ── Transactions ──────────────────────────────────────────────────────────
    getTransactions: builder.query<PaginatedResponse<Transaction>, {
      account_ids?: number[]
      category_ids?: number[]
      category_names?: string[]
      uncategorized?: boolean
      entered_by?: 'me'
      allocation_id?: number
      transaction_types?: string[]
      start_date?: string
      end_date?: string
      is_reconciled?: boolean
      /** true: posted only; false: pending only. */
      is_posted?: boolean
      /** Only these transaction ids. */
      ids?: number[]
      tag?: number
      search?: string
      limit?: number
      offset?: number
      /** By date then id: `desc` (the server default) or `asc`, soonest first. */
      order?: TransactionListOrder
      /** Not sent (see `getAccounts`). */
      afterSave?: number
    }>({
      query: (params) => {
        const searchParams = new URLSearchParams()
        params?.account_ids?.forEach((id) => searchParams.append('account_ids', String(id)))
        params?.category_ids?.forEach((id) => searchParams.append('category_ids', String(id)))
        params?.category_names?.forEach((name) => searchParams.append('category_names', name))
        if (params?.uncategorized) searchParams.set('uncategorized', 'true')
        if (params?.entered_by) searchParams.set('entered_by', params.entered_by)
        params?.transaction_types?.forEach((v) => searchParams.append('transaction_types', v))
        if (typeof params?.allocation_id === 'number') searchParams.set('allocation_id', String(params.allocation_id))
        if (params?.start_date) searchParams.set('start_date', params.start_date)
        if (params?.end_date) searchParams.set('end_date', params.end_date)
        if (typeof params?.is_reconciled === 'boolean') searchParams.set('is_reconciled', String(params.is_reconciled))
        if (typeof params?.is_posted === 'boolean') searchParams.set('is_posted', String(params.is_posted))
        params?.ids?.forEach((id) => searchParams.append('ids', String(id)))
        if (typeof params?.tag === 'number') searchParams.set('tag', String(params.tag))
        if (params?.search) searchParams.set('search', params.search)
        if (typeof params?.limit === 'number') searchParams.set('limit', String(params.limit))
        if (typeof params?.offset === 'number') searchParams.set('offset', String(params.offset))
        if (params?.order) searchParams.set('order', params.order)
        return { url: 'transactions/', params: searchParams }
      },
      providesTags: ['Transaction'],
    }),
    // The Transactions page's Scheduled view: future transactions and unrecorded occurrences merged by
    // day on the server, paged by cursor. The filters are the transaction list's own names.
    getScheduled: builder.query<ScheduledList, ScheduledQuery>({
      query: (params) => {
        const searchParams = new URLSearchParams()
        params.account_ids?.forEach((id) => searchParams.append('account_ids', String(id)))
        params.transaction_types?.forEach((v) => searchParams.append('transaction_types', v))
        params.category_names?.forEach((name) => searchParams.append('category_names', name))
        if (params.uncategorized) searchParams.set('uncategorized', 'true')
        if (params.entered_by) searchParams.set('entered_by', params.entered_by)
        if (typeof params.tag === 'number') searchParams.set('tag', String(params.tag))
        if (params.search) searchParams.set('search', params.search)
        if (params.start_date) searchParams.set('start_date', params.start_date)
        if (params.end_date) searchParams.set('end_date', params.end_date)
        if (typeof params.limit === 'number') searchParams.set('limit', String(params.limit))
        if (params.cursor) searchParams.set('cursor', params.cursor)
        return { url: 'transactions/scheduled', params: searchParams }
      },
      providesTags: ['Transaction', 'BudgetEntry', 'Account'],
    }),
    // The save outbox's one request (store/outbox.ts): any queued save, sent as the dialog left it.
    // No tags: the outbox invalidates once, when its queue drains.
    outboxSend: builder.mutation<OutboxAnswer, OutboxSendArgs>({
      query: ({ method, url, body, idempotencyKey }) => ({
        url,
        method,
        ...(body !== undefined ? { body } : {}),
        ...(idempotencyKey ? { headers: { 'Idempotency-Key': idempotencyKey } } : {}),
        timeout: OUTBOX_SEND_TIMEOUT_MS,
      }),
      transformResponse: (data: unknown, meta) => ({ data, outcome: readMaterializeHeaders(responseHeaders(meta)).outcome }),
    }),
    // Add Transaction's Description suggestions (STU-626): the caller's earlier descriptions
    // starting with `q`, each with the latest such row's values. Always asked afresh (the lazy
    // trigger), so a save just made is suggested on the next keystroke.
    getDescriptionSuggestions: builder.query<{ items: DescriptionSuggestion[] }, string>({
      query: (q) => ({ url: 'transactions/description-suggestions', params: { q } }),
      keepUnusedDataFor: 0,
    }),
    getTransaction: builder.query<Transaction, number>({
      query: (id) => `transactions/${id}`,
      providesTags: ['Transaction'],
    }),
    // The row as it is now, for a change made from an outdated copy (STU-973). A mutation, as the receipt below: a
    // query would join a read of the same row already on its way, which may hold an older copy.
    readTransactionNow: builder.mutation<Transaction, number>({
      query: (id) => ({ url: `transactions/${id}`, cache: 'no-store' }),
    }),
    createTransaction: builder.mutation<Transaction, TransactionInput>({
      query: (transaction) => ({ url: 'transactions/', method: 'POST', body: transaction }),
      invalidatesTags: ['Transaction', 'Balance', 'Allocation', 'Due'],
    }),
    // Repeat in Add Transaction: the transaction and the recurring entry it is the first occurrence of,
    // in one request that commits both or neither (POST /transactions/repeating).
    createRepeatingTransaction: builder.mutation<RepeatingCreated, RepeatingTransactionInput>({
      query: (body) => ({ url: 'transactions/repeating', method: 'POST', body }),
      invalidatesTags: ['Transaction', 'BudgetEntry', 'Balance', 'Allocation', 'Due'],
    }),
    // Edit's "Make this repeat": the edits and the entry the saved row starts, in one commit.
    makeTransactionRepeat: builder.mutation<RepeatingCreated, { id: number; body: RepeatEditInput }>({
      query: ({ id, body }) => ({ url: `transactions/${id}/repeat`, method: 'POST', body }),
      invalidatesTags: ['Transaction', 'BudgetEntry', 'Balance', 'Allocation', 'Due'],
    }),
    updateTransaction: builder.mutation<Transaction, { id: number; data: TransactionInput }>({
      query: ({ id, data }) => ({ url: `transactions/${id}`, method: 'PUT', body: data }),
      invalidatesTags: ['Transaction', 'Balance', 'Allocation', 'Due'],
    }),
    deleteTransaction: builder.mutation<void, number>({
      query: (id) => ({ url: `transactions/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Transaction', 'Balance', 'Allocation', 'Due'],
    }),
    uploadReceipt: builder.mutation<{ message: string; file_url: string }, { transaction_id: number; file: File }>({
      query: ({ transaction_id, file }) => {
        const formData = new FormData()
        formData.append('file', file)
        return { url: `transactions/${transaction_id}/upload-receipt`, method: 'POST', body: formData }
      },
      invalidatesTags: ['Transaction', 'Due'],
    }),
    // A receipt is served only behind auth (GET /transactions/{id}/receipt), so it is
    // fetched as a blob and shown through an object URL; the caller revokes the URL.
    fetchReceipt: builder.mutation<{ url: string; type: string }, number>({
      query: (transactionId) => ({
        url: `transactions/${transactionId}/receipt`,
        cache: 'no-store',
        responseHandler: (response: Response) =>
          response.ok ? response.blob() : response.json().catch(() => null),
      }),
      transformResponse: (blob: Blob) => ({ url: URL.createObjectURL(blob), type: blob.type }),
    }),
    getTransactionSummary: builder.query<TransactionSummary, { start_date?: string; end_date?: string; account_id?: number; tag?: number }>({
      query: (params) => {
        // An omitted bound is open on that side, so each is sent only when set.
        const searchParams = new URLSearchParams()
        if (params.start_date) searchParams.set('start_date', params.start_date)
        if (params.end_date) searchParams.set('end_date', params.end_date)
        if (typeof params.account_id === 'number') searchParams.set('account_id', String(params.account_id))
        if (typeof params.tag === 'number') searchParams.set('tag', String(params.tag))
        return { url: 'transactions/summary/period', params: searchParams }
      },
      providesTags: ['Transaction', 'Account', 'Category'],
    }),

    // ── Dashboard ─────────────────────────────────────────────────────────────
    // The backend's projection in one call (available cash, payables, closings).
    getDashboardSnapshot: builder.query<DashboardSnapshot, { tag?: number } | void>({
      query: (params) => ({ url: 'dashboard/snapshot', params: params ?? {} }),
      // `wishlist_next_up` dates the top three wishlist items from free flow, so a wishlist write or a reorder refreshes it (STU-791).
      providesTags: ['Account', 'BudgetEntry', 'Transaction', 'Allocation', 'Wishlist', 'FreeFlow'],
    }),

    // Liquidity and net worth against one past day, for Home's lead. Read again whenever balances change.
    getDashboardComparison: builder.query<DashboardComparison, void>({
      query: () => 'dashboard/comparison',
      providesTags: ['Account', 'Transaction'],
    }),

    // The due list, in Plans, in one request (docs/dashboard-due.md): the snapshot's due
    // lists, the pending rows they link, both upcoming-occurrence lists and the unposted rows.
    // Its own `Due` tag: every mutation that can change a due list invalidates it, and a
    // transaction save leaves `Account` and `Allocation` alone. An API without the route answers 404;
    // the card then reads the older queries.
    getDashboardDue: builder.query<DashboardDue, { unposted_page?: number } | void>({
      query: (params) => ({ url: 'dashboard/due', params: params ?? {} }),
      providesTags: ['Due'],
    }),

    // The tiles under "Quick balances". A payment or any balance change refreshes them.
    getQuickBalances: builder.query<QuickBalances, void>({
      query: () => 'dashboard/quick-balances',
      providesTags: ['Account', 'Transaction', 'BudgetEntry', 'QuickBalances'],
    }),
    // Stores the pinned accounts, in order; `[]` goes back to the defaults. Returns the same
    // body as the GET, so it is written straight into the tiles' cache. Nothing is invalidated:
    // a refetch would show the old tiles for a moment, and the snapshot never refetches.
    putQuickBalances: builder.mutation<QuickBalances, number[]>({
      query: (accountIds) => ({ url: 'dashboard/quick-balances', method: 'PUT', body: { account_ids: accountIds } }),
      async onQueryStarted(_ids, { dispatch, queryFulfilled }) {
        try {
          const { data } = await queryFulfilled
          dispatch(accountingApi.util.updateQueryData('getQuickBalances', undefined, () => data))
        } catch {
          // A refused save leaves the tiles as they were; the caller shows the reason.
        }
      },
    }),

    // ── Forecast ──────────────────────────────────────────────────────────────
    getForecastTimeline: builder.query<CashflowTimeline, { days?: number; horizon?: ForecastHorizon; estimate?: true; tag?: number; account_id?: number } | void>({
      query: (params) => ({ url: 'forecast/timeline', params: params ?? {} }),
      // `UsualSpending` is what the window's choices change. Home's read has no estimate, so they leave it alone.
      providesTags: (_result, _error, params) => ['Account', 'BudgetEntry', 'Transaction', ...(params?.estimate ? (['UsualSpending'] as const) : [])],
    }),
    // Read each time its window opens, never from before.
    getEstimateSettings: builder.query<EstimateSettings, void>({
      query: () => 'forecast/estimate-settings',
      keepUnusedDataFor: 0,
    }),
    // Nothing is read again: the timeline has the same figures whether usual spending counts or not. The window saves
    // several one after another, and then has the timeline read once (`useUsualDraft.ts`).
    updateEstimateSettings: builder.mutation<EstimateSettings, EstimateSettingsUpdate>({
      query: (body) => ({ url: 'forecast/estimate-settings', method: 'PATCH', body }),
    }),
    // One transaction's choice. Null clears it.
    chooseEstimateEntry: builder.mutation<EstimateSettings, { id: number; choice: EstimateChoice | null }>({
      query: ({ id, choice }) => ({ url: `forecast/estimate-settings/entries/${id}`, ...(choice === null ? { method: 'DELETE' } : { method: 'PUT', body: { choice } }) }),
    }),
    leaveOutEstimateCategory: builder.mutation<EstimateSettings, { id: number; leftOut: boolean }>({
      query: ({ id, leftOut }) => ({ url: `forecast/estimate-settings/categories/${id}`, method: leftOut ? 'PUT' : 'DELETE' }),
    }),

    // ── Tags ──────────────────────────────────────────────────────────────────
    // A rename, recolour or delete changes the tags embedded in every record, so those
    // lists refresh too.
    getTags: builder.query<Tag[], void>({
      query: () => 'tags/',
      providesTags: ['Tag'],
    }),
    createTag: builder.mutation<Tag, TagCreate>({
      query: (body) => ({ url: 'tags/', method: 'POST', body }),
      invalidatesTags: ['Tag'],
    }),
    updateTag: builder.mutation<Tag, { id: number; data: TagUpdate }>({
      query: ({ id, data }) => ({ url: `tags/${id}`, method: 'PUT', body: data }),
      invalidatesTags: ['Tag', 'Account', 'Transaction', 'BudgetEntry', 'Due'],
    }),
    deleteTag: builder.mutation<void, number>({
      query: (id) => ({ url: `tags/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Tag', 'Account', 'Transaction', 'BudgetEntry', 'Due'],
    }),
    // STU-904: one tag's report. Every mutation that changes a figure, a name or a row invalidates one of these tags.
    getTagSummary: builder.query<TagSummaryReport, number>({
      query: (id) => `tags/${id}/summary`,
      providesTags: ['Tag', 'Transaction', 'Account', 'Category'],
    }),
    // Archiving changes which tags the pickers offer and how the records show them, so those refresh too. A refused
    // click (a stale "Tag is already archived" after midnight) invalidates nothing: the row stays where it is.
    archiveTag: builder.mutation<Tag, number>({
      query: (id) => ({ url: `tags/${id}/archive`, method: 'POST' }),
      invalidatesTags: (_result, error) => (error ? [] : ['Tag', 'Account', 'Transaction', 'BudgetEntry', 'Due']),
    }),
    unarchiveTag: builder.mutation<Tag, number>({
      query: (id) => ({ url: `tags/${id}/unarchive`, method: 'POST' }),
      invalidatesTags: (_result, error) => (error ? [] : ['Tag', 'Account', 'Transaction', 'BudgetEntry', 'Due']),
    }),

    // ── Shares ────────────────────────────────────────────────────────────────
    // Owner or admin only (and never a demo user: those get 403). Any share change
    // refreshes the shares and the accounts, which carry the role and owner name.
    getAccountShares: builder.query<AccountShares, number>({
      query: (accountId) => `accounts/${accountId}/shares`,
      providesTags: ['Share'],
    }),
    // An account's first share changes which rows count as paid installments of its
    // recurring entries, and any share changes how its records read, so every share
    // change refreshes like leaveShare. Demoting or removing a share also deactivates
    // the recurring entries that person kept on the account.
    createAccountShare: builder.mutation<AccountShare, { accountId: number; data: ShareCreate }>({
      query: ({ accountId, data }) => ({ url: `accounts/${accountId}/shares`, method: 'POST', body: data }),
      invalidatesTags: ['Share', 'Account', 'Transaction', 'BudgetEntry', 'Allocation', 'Due'],
    }),
    updateAccountShare: builder.mutation<AccountShare, { accountId: number; shareId: number; data: ShareUpdate }>({
      query: ({ accountId, shareId, data }) => ({
        url: `accounts/${accountId}/shares/${shareId}`,
        method: 'PATCH',
        body: data,
      }),
      invalidatesTags: ['Share', 'Account', 'Transaction', 'BudgetEntry', 'Allocation', 'Due'],
    }),
    deleteAccountShare: builder.mutation<void, { accountId: number; shareId: number }>({
      query: ({ accountId, shareId }) => ({ url: `accounts/${accountId}/shares/${shareId}`, method: 'DELETE' }),
      invalidatesTags: ['Share', 'Account', 'Transaction', 'BudgetEntry', 'Allocation', 'Due'],
    }),
    // Shares other people made to the caller.
    getReceivedShares: builder.query<ReceivedShare[], void>({
      query: () => 'shares/received',
      providesTags: ['ReceivedShare'],
    }),
    // Leaving drops the account and every record, entry and projection that came through it.
    leaveShare: builder.mutation<void, number>({
      query: (shareId) => ({ url: `shares/received/${shareId}`, method: 'DELETE' }),
      invalidatesTags: ['ReceivedShare', 'Share', 'Account', 'Transaction', 'BudgetEntry', 'Allocation', 'Due'],
    }),
    // ── Household tag shares ──────────────────────────────────────────────────
    // The sharer's side (the Household tag's owner only; demo users get 403). A holder
    // sees Household-tagged accounts and records read-only, so any change here
    // refreshes every list a Household record can appear in, and the Household views.
    getHouseholdShares: builder.query<HouseholdShares, void>({
      query: () => 'tags/household/shares',
      providesTags: ['HouseholdShare'],
    }),
    // By exact email, through the same rate-limited lookup as lookupUser: 404 "No
    // matching user", 409 for yourself or a duplicate, 429 when over the limit.
    createHouseholdShare: builder.mutation<HouseholdShare, HouseholdShareCreate>({
      query: (body) => ({ url: 'tags/household/shares', method: 'POST', body }),
      invalidatesTags: HOUSEHOLD_SHARE_CHANGED,
    }),
    deleteHouseholdShare: builder.mutation<void, number>({
      query: (shareId) => ({ url: `tags/household/shares/${shareId}`, method: 'DELETE' }),
      invalidatesTags: HOUSEHOLD_SHARE_CHANGED,
    }),
    // The holder's side: Household tags other people shared with the caller.
    getReceivedHouseholdShares: builder.query<ReceivedHouseholdShare[], void>({
      query: () => 'shares/received/household',
      providesTags: ['ReceivedHouseholdShare'],
    }),
    // Leaving drops that person's Household accounts and records from every list.
    leaveHouseholdShare: builder.mutation<void, number>({
      query: (shareId) => ({ url: `shares/received/household/${shareId}`, method: 'DELETE' }),
      invalidatesTags: HOUSEHOLD_SHARE_CHANGED,
    }),

    // ── Household views ───────────────────────────────────────────────────────
    // One sharer's Household at a time; read-only. The caller's own view is first.
    getHouseholdViews: builder.query<HouseholdView[], void>({
      query: () => 'household/',
      providesTags: ['Household'],
    }),
    getHouseholdDashboard: builder.query<HouseholdDashboard, number>({
      query: (sharerId) => `household/${sharerId}/dashboard`,
      providesTags: ['Household', 'Account', 'Transaction', 'BudgetEntry'],
    }),
    getHouseholdTransactions: builder.query<HouseholdTransactions, {
      sharerId: number
      start_date?: string
      end_date?: string
      limit?: number
      offset?: number
    }>({
      query: ({ sharerId, ...params }) => ({ url: `household/${sharerId}/transactions`, params }),
      providesTags: ['Household', 'Transaction'],
    }),
    getHouseholdUpcoming: builder.query<HouseholdUpcoming, { sharerId: number; days?: number }>({
      query: ({ sharerId, days }) => ({ url: `household/${sharerId}/upcoming`, params: days ? { days } : {} }),
      providesTags: ['Household', 'Account', 'Transaction', 'BudgetEntry'],
    }),
    // from/to are YYYY-MM (both default to this month; at most 36 months, else 422).
    getHouseholdMonthly: builder.query<HouseholdMonthly, { sharerId: number; from?: string; to?: string }>({
      query: ({ sharerId, from, to }) => ({
        url: `household/${sharerId}/monthly`,
        params: { ...(from ? { from } : {}), ...(to ? { to } : {}) },
      }),
      providesTags: ['Household', 'Account', 'Transaction', 'BudgetEntry'],
    }),

    // Exact, case-insensitive email match; 404 "No matching user" otherwise; 429 when
    // the caller looks up too often (10 per 60 seconds).
    lookupUser: builder.query<UserMatch, string>({
      query: (email) => ({ url: 'users/lookup', params: { email } }),
      keepUnusedDataFor: 0,
    }),

    // ── Wishlist ──────────────────────────────────────────────────────────────
    getWishlist: builder.query<WishlistItem[], { is_purchased?: boolean } | void>({
      query: (params) => ({ url: 'wishlist/', params: params ?? {} }),
      providesTags: ['Wishlist'],
    }),
    getWishlistPlan: builder.query<WishlistPlan, void>({
      query: () => 'wishlist/plan',
      // Dated from free flow, which reads accounts, transactions and savings goals (STU-791).
      providesTags: ['Wishlist', 'BudgetEntry', 'Allocation', 'Account', 'Transaction', 'FreeFlow'],
    }),
    // Each goal's monthly pace and underfunded flag, and the notes. Allocation writes and reorders refresh it (STU-790).
    getWishlistFreeFlow: builder.query<WishlistFreeFlow, void>({
      query: () => 'wishlist/free-flow',
      providesTags: ['Allocation', 'FreeFlow', 'Account', 'Transaction', 'Wishlist'],
    }),
    // The outlook reads the recurring entries, the forecast and the card's credit, so those writes refresh it.
    // `updatedAt` isn't sent: each edit changes it, so an edited item is asked about anew and never shows its earlier outlook.
    getWishlistOutlook: builder.query<WishlistOutlook, { id: number; updatedAt: string | null }>({
      query: ({ id }) => `wishlist/${id}/outlook`,
      providesTags: ['Wishlist', 'BudgetEntry', 'Account', 'Allocation', 'Transaction', 'FreeFlow'],
    }),
    createWishlistItem: builder.mutation<WishlistItem, Partial<WishlistItem>>({
      query: (body) => ({ url: 'wishlist/', method: 'POST', body }),
      invalidatesTags: ['Wishlist'],
    }),
    updateWishlistItem: builder.mutation<WishlistItem, { id: number; data: Partial<WishlistItem> }>({
      query: ({ id, data }) => ({ url: `wishlist/${id}`, method: 'PUT', body: data }),
      // Marking an installment item purchased, or changing the plan, card or months of a purchased one, creates or
      // changes a card installment (a recurring entry) that shows in Due and the card's credit.
      invalidatesTags: (_result, _error, { data }) =>
        data.is_purchased !== undefined || data.payment_plan !== undefined || data.account_id !== undefined || data.installment_months !== undefined
          ? ['Wishlist', 'BudgetEntry', 'Due', 'Account']
          : ['Wishlist'],
    }),
    deleteWishlistItem: builder.mutation<void, number>({
      query: (id) => ({ url: `wishlist/${id}`, method: 'DELETE' }),
      invalidatesTags: ['Wishlist'],
    }),
  }),
})

export const {
  // Account hooks
  useGetAccountsQuery,
  useLazyGetAccountsQuery,
  useGetAccountQuery,
  useLazyGetAccountQuery,
  useCreateAccountMutation,
  useUpdateAccountMutation,
  useDeleteAccountMutation,
  useGetAccountBalanceQuery,
  useGetLoanScheduleQuery,
  useGetAccountStatementsQuery,
  useGetMinimumDuePresetsQuery,
  useGetCardCreditsQuery,
  useGetCardCreditQuery,
  usePayCardMutation,
  useChangeCloseDayMutation,
  useStatementDatesMutation,
  useSetStatementMinimumMutation,
  useClearStatementMinimumMutation,
  useSetStatementDueMutation,
  useClearStatementDueMutation,
  useRecordLoanPaymentMutation,
  useRecordLoanPrepaymentMutation,

  // Category hooks
  useGetCategoriesQuery,
  useGetCategoryQuery,
  useCreateCategoryMutation,
  useUpdateCategoryMutation,
  useDeleteCategoryMutation,

  // Allocation hooks
  useGetAllocationsQuery,
  useLazyGetAllocationsQuery,
  useLazyGetAllocationQuery,
  useGetRankedAllocationsQuery,
  useReorderRankedAllocationsMutation,
  useGetAllocationQuery,
  useCreateAllocationMutation,
  useUpdateAllocationMutation,
  useDeleteAllocationMutation,
  useGetAllocationProgressQuery,
  useGetBudgetPeriodsQuery,
  useGetBudgetTransactionsQuery,
  useGetGoalsSummaryQuery,

  // Budget entry hooks
  useGetBudgetEntriesQuery,
  useGetBudgetEntryQuery,
  useLazyGetBudgetEntriesQuery,
  useCreateBudgetEntryMutation,
  useUpdateBudgetEntryMutation,
  useDeleteBudgetEntryMutation,
  useMaterializeBudgetEntryMutation,
  useMaterializeDueBudgetEntryMutation,
  useSetOccurrenceDateMutation,
  useClearOccurrenceDateMutation,
  useLazyGetForcedDateOptionsQuery,
  useUndoCascadeMutation,
  useSetLoanDueDateMutation,
  useClearLoanDueDateMutation,
  useGetEntryOccurrencesQuery,
  useGetUpcomingOccurrencesQuery,
  useGetScheduledQuery,
  useGetInstallmentPlansQuery,
  useGetInstallmentReviewQuery,
  useReviewInstallmentMutation,
  useReviewInstallmentsMutation,
  useSetInstallmentAutoPostMutation,
  useArchiveBudgetEntryMutation,
  useUnarchiveBudgetEntryMutation,
  useGetEntryAutoPostPreviewQuery,
  useLazyGetEntryAutoPostPreviewQuery,
  useSetEntryAutoPostMutation,
  useGetLoanAutoPostPreviewQuery,
  useLazyGetLoanAutoPostPreviewQuery,
  useSetLoanAutoPostMutation,
  usePostDueInstallmentsMutation,
  usePostDueInstallmentsOnOpenMutation,

  // Transaction hooks
  useGetTransactionsQuery,
  useLazyGetTransactionsQuery,
  useLazyGetDescriptionSuggestionsQuery,
  useGetTransactionQuery,
  useCreateTransactionMutation,
  useCreateRepeatingTransactionMutation,
  useMakeTransactionRepeatMutation,
  useUpdateTransactionMutation,
  useDeleteTransactionMutation,
  useUploadReceiptMutation,
  useFetchReceiptMutation,
  useGetTransactionSummaryQuery,

  // Tag hooks
  useGetTagsQuery,
  useCreateTagMutation,
  useUpdateTagMutation,
  useDeleteTagMutation,
  useGetTagSummaryQuery,
  useArchiveTagMutation,
  useUnarchiveTagMutation,

  // Share hooks
  useGetAccountSharesQuery,
  useCreateAccountShareMutation,
  useUpdateAccountShareMutation,
  useDeleteAccountShareMutation,
  useGetReceivedSharesQuery,
  useLeaveShareMutation,
  useLazyLookupUserQuery,

  // Household tag share hooks
  useGetHouseholdSharesQuery,
  useCreateHouseholdShareMutation,
  useDeleteHouseholdShareMutation,
  useGetReceivedHouseholdSharesQuery,
  useLeaveHouseholdShareMutation,

  // Household view hooks
  useGetHouseholdViewsQuery,
  useGetHouseholdDashboardQuery,
  useGetHouseholdTransactionsQuery,
  useGetHouseholdUpcomingQuery,
  useGetHouseholdMonthlyQuery,

  // Dashboard hooks
  useGetDashboardSnapshotQuery,
  useGetDashboardComparisonQuery,
  useGetDashboardDueQuery,
  useGetQuickBalancesQuery,
  usePutQuickBalancesMutation,
  // Forecast hooks
  useGetForecastTimelineQuery,
  useGetEstimateSettingsQuery,
  useUpdateEstimateSettingsMutation,
  useChooseEstimateEntryMutation,
  useLeaveOutEstimateCategoryMutation,

  // Wishlist hooks
  useGetWishlistQuery,
  useGetWishlistPlanQuery,
  useGetWishlistOutlookQuery,
  useGetWishlistFreeFlowQuery,
  useCreateWishlistItemMutation,
  useUpdateWishlistItemMutation,
  useDeleteWishlistItemMutation,
} = accountingApi
