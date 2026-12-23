import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { useAddress } from '../hooks/useAddress'
import { positiveId } from '../utils/search'
import { useGetAccountsQuery, useGetCardCreditsQuery, useGetHouseholdViewsQuery, useGetMinimumDuePresetsQuery, useLazyGetAccountsQuery, useCreateAccountMutation, useUpdateAccountMutation, useDeleteAccountMutation } from '../store/api'
import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { Account } from '../store/api'
import { BANKS, groupAccounts, manilaToday, ordinalDay, hasCreditLimit, joinNames, sharedLimitTargets } from '@tally-trace/shared'
import type { Bank, CardCredit, CardNetwork, MinimumDuePreset, MinimumDueRule, QueryPhase } from '@tally-trace/shared'
import { accountPickerGroups } from '@tally-trace/shared'
import { AccountSelect } from '../components/AccountSelect'
import { OverlayHostContext, useOverlayHostSurface } from '../components/OverlayHost'
import { useLatestRef, useRequestGeneration } from '../hooks/useRequestGeneration'
import { useManilaDay } from '../hooks/useManilaDay'
import { useAuth } from '../contexts/AuthContext'
import { formatCurrency, getCurrencySymbol, CurrencyCode, CURRENCY_CONFIGS } from '../utils/currency'
import { balanceClass, formatBalance } from '../utils/amount'
import { LoanActions, LoanDueDates, LoanFailure, LoanFigures, LoanSettlement, LoanSummary } from '../components/LoanPanel'
import { TagChips } from '../components/TagChips'
import { PageHeader } from '../components/PageHeader'
import { EmptyState } from '../components/EmptyState'
import { TagFilter } from '../components/TagFilter'
import { TagPicker } from '../components/TagPicker'
import { AccountRoleBadge } from '../components/AccountRoleBadge'
import { ShareDialog } from '../components/ShareDialog'
import { SharedWithMe } from '../components/SharedWithMe'
import { LoadFailed, Outline, RefreshNotice } from '../components/Kept'
import { useKept } from '../hooks/useKept'
import { PageReads } from '../hooks/useFirstRead'
import { currentSessionGeneration } from '../store/baseQuery'
import { recall, refuse, remember, viewKey } from '../store/visitCache'
import { HouseholdLinks } from '../components/household/HouseholdLinks'
import { StatementsPanel } from '../components/StatementsPanel'
import { CreditCells, StatCell, StatSection } from '../components/AccountStatCells'
import { statementLine } from '../utils/statementLine'
import { limitEntries } from '../utils/sharedLimitGroups'
import type { CreditFallback } from '../components/AccountStatCells'
import { StatusText } from '../components/StatusText'
import { apiErrorMessage, apiErrorStatus } from '../utils/apiError'
import { closeDayChanged } from '../utils/closeDaySummary'
import { CloseDayDialog } from '../components/CloseDayDialog'
import { useToast } from '../hooks/useToast'
import { useConfirm } from '../hooks/useConfirm'
import { tagIdsIfChanged, tagIdsOf } from '../utils/tags'
import { AccountStatusSwitch } from '../components/AccountStatusSwitch'
import { Button, buttonClass } from '../components/Button'
import { Icon } from '../components/Icon'
import { CARD_NETWORK_NAMES, CARD_NETWORKS } from '../components/cardNetwork/networks'
import { AccountNetworkMark } from '../components/cardNetwork/CardNetworkMark'
import { AccountMark } from '../components/bankLogo/BankMark'

/** The choice the Accounts address carries (STU-971). */
const readAccounts = (raw: Record<string, unknown>): { tag?: number } => ({ tag: positiveId(raw.tag) })

export const Route = createFileRoute('/accounts')({
  component: AccountsPage,
  validateSearch: readAccounts,
})

/** Marks a spending wallet: its balance is shown but not counted in available cash. */
function NotCountedTag() {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full border border-line px-2 py-1 text-xs text-muted"
      title="Spending wallet: shown, but not counted in available cash or projections"
    >
      Not counted
    </span>
  )
}

/**
 * `GET /cards/credit` serves a row: an active card with a limit the caller manages. Mirrors
 * the backend's `card_credit.managed_card_ids`.
 */
const servesCredit = (account: Account): boolean =>
  account.account_type === 'credit' &&
  account.is_active === true &&
  hasCreditLimit(account) &&
  account.permissions.can_edit_settings

/** Each account type as the card's quiet meta names it. */
const TYPE_LABELS: Record<Account['account_type'], string> = {
  checking: 'Checking',
  savings: 'Savings',
  credit: 'Credit card',
  e_wallet: 'E-wallet',
  cash: 'Cash',
  loan: 'Loan',
}

/**
 * The card's name row: the account's bank logo (or the cash mark) left of its name (the slot stays empty without one),
 * the name, and a credit card's network logo at the line's right edge (STU-815); then the type and currency as quiet
 * meta, and the status as a dot and a word.
 */
function CardHeading({ account }: { account: Account }) {
  const active = isAccountActive(account)
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2" data-account-name-line>
          <span className="flex shrink-0 empty:hidden" data-testid="account-logo-slot">
            <AccountMark account={account} />
          </span>
          <p className={`min-w-0 break-words text-base font-semibold ${active ? 'text-ink' : 'text-muted'}`} data-testid="account-name">{account.name}</p>
          <AccountNetworkMark account={account} className="ml-auto shrink-0" />
        </div>
        <p className="flex flex-wrap gap-x-2 text-xs text-muted" data-testid="account-meta">
          <span data-testid="account-type">{TYPE_LABELS[account.account_type]}</span>
          <span data-testid="account-currency">{account.currency}</span>
        </p>
      </div>
      <StatusText tone={active ? 'ok' : 'muted'} className="shrink-0" data-testid="account-status">
        {active ? 'Active' : 'Inactive'}
      </StatusText>
    </div>
  )
}

/** The card's description, then its chips: the spending-wallet mark, the caller's role on a shared account, its tags. */
function CardDetails({ account }: { account: Account }) {
  const hasChips = account.is_spending_wallet === true || account.my_role !== 'owner' || account.tags.length > 0
  return (
    <>
      {account.description && (
        <p className="text-sm text-body" data-testid="account-description">{account.description}</p>
      )}
      {hasChips && (
        <div className="flex flex-wrap gap-2 text-xs text-body">
          {account.is_spending_wallet && <NotCountedTag />}
          <AccountRoleBadge account={account} />
          <TagChips tags={account.tags} />
        </div>
      )}
    </>
  )
}

/** The account's balance as a stat cell: ink, or red when it is below zero. */
function BalanceCell({ account }: { account: Account }) {
  return (
    <StatCell label="Balance" cell="balance" testId="account-balance" figureClass={balanceClass(account.balance)}>
      {formatBalance(account.balance, account.currency as CurrencyCode)}
    </StatCell>
  )
}

/** The part of a card that opens the account's modal: a click, Enter or Space hands the account to `onOpen`. */
function OpenArea({ account, onOpen, children }: { account: Account; onOpen: (account: Account) => void; children: React.ReactNode }) {
  return (
    <div
      className="cursor-pointer focus-ring"
      onClick={() => onOpen(account)}
      role="button"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onOpen(account)
        }
      }}
    >
      {children}
    </div>
  )
}

/** The link to the account's transactions page, under the part that opens the modal. */
function TransactionsLink({ account }: { account: Account }) {
  return (
    <div className="mt-3 flex justify-end">
      <Link
        to="/accounts/$accountId"
        params={{ accountId: String(account.id) }}
        state={{ viaRow: true }}
        aria-label={`View transactions for ${account.name}`}
        className="text-sm font-medium text-ink hover:underline focus-ring"
        data-testid={`account-detail-link-${account.id}`}
      >
        Transactions
      </Link>
    </div>
  )
}

/**
 * One account card, its figures as labelled stat cells in tinted sections. Cash, checking, e-wallet and savings show
 * one Balance section; a credit card a Balance section, a Credit section (Available, Limit, Used) and its statement
 * line; a loan one section (`LoanFigures`). `creditPhase` is the card credits query's phase: a card it serves holds
 * the place of Available and Used while it is pending and says so when it fails. A card that uses another card's limit
 * has no Limit cell of its own; it names the holder (`holderName`, when known) and its Used reads the API's shared
 * limit.
 */
function AccountCard({ account, credit, creditPhase, holderName, onOpen }: {
  account: Account
  credit?: CardCredit
  creditPhase: QueryPhase
  /** The card whose limit this one uses, by name; null when it uses none, or the name is not known. */
  holderName: string | null
  onOpen: (account: Account) => void
}) {
  const isCredit = account.account_type === 'credit'
  const linked = isCredit && account.shares_limit_with_account_id != null
  const managed = servesCredit(account)
  const fallback: CreditFallback =
    managed && creditPhase === 'error' ? 'error' : credit ? null : managed && creditPhase === 'pending' ? 'pending' : null
  const statement = isCredit ? statementLine(account) : null
  return (
    <article
      className="card p-4 sm:p-5"
      data-testid="account-card"
      data-account-id={account.id}
    >
      <OpenArea account={account} onOpen={onOpen}>
        <div className="space-y-3">
          <CardHeading account={account} />
          {linked && holderName && (
            <p className="text-sm text-body" data-testid={`account-shares-limit-${account.id}`}>
              Uses {holderName}&apos;s limit
            </p>
          )}
          <CardDetails account={account} />
          {/* Four columns from sm up, so the Balance sections of every card line up. */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
            {account.account_type === 'loan' ? (
              <div className="sm:col-span-3">
                <LoanFigures account={account} />
              </div>
            ) : (
              <StatSection testId="balance-section">
                <dl>
                  <BalanceCell account={account} />
                </dl>
              </StatSection>
            )}
            {isCredit && (
              <div className="sm:col-span-3">
                <CreditCells
                  id={account.id}
                  credit={credit}
                  limit={linked ? null : account.credit_limit ?? null}
                  currency={account.currency as CurrencyCode}
                  fallback={fallback}
                />
              </div>
            )}
          </div>
          {statement && (
            <p className="text-xs text-muted" data-testid="account-statement">{statement}</p>
          )}
        </div>
      </OpenArea>
      {account.account_type === 'loan' && <LoanFailure account={account} />}
      <TransactionsLink account={account} />
    </article>
  )
}

/**
 * A compact card inside a shared-limit group: the heading, whether it holds the shared limit or uses the holder's, its
 * details and its own balance. It has no Limit cell; the group's header carries the shared figures.
 */
function LimitMemberCard({ account, holder, onOpen }: { account: Account; holder: Account; onOpen: (account: Account) => void }) {
  const holds = account.id === holder.id
  return (
    <article
      className="card p-3"
      data-testid="account-card"
      data-account-id={account.id}
    >
      <OpenArea account={account} onOpen={onOpen}>
        <div className="space-y-2">
          <CardHeading account={account} />
          {holds ? (
            <p className="text-sm text-body" data-testid={`account-holds-limit-${account.id}`}>
              Holds the limit
            </p>
          ) : (
            <p className="text-sm text-body" data-testid={`account-shares-limit-${account.id}`}>
              Uses {holder.name}&apos;s limit
            </p>
          )}
          <CardDetails account={account} />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
            <StatSection testId="balance-section">
              <dl>
                <BalanceCell account={account} />
              </dl>
            </StatSection>
          </div>
        </div>
      </OpenArea>
      <TransactionsLink account={account} />
    </article>
  )
}

/**
 * The credit cards that share one limit, outlined together under "Shared limit · <holder>": the shared Available,
 * Limit and Used from the holder's credit (the API serves every card in the group the same pooled figures), then the
 * holder and its members as compact cards. While the credit loads, or when it failed, the header says so once, under
 * the holder's id. When the API serves no figures for the group (the caller cannot manage every card in it), the header
 * says "Credit details unavailable". Either way it keeps the holder's limit when the account list shows it.
 */
function SharedLimitGroup({ holder, members, credit, creditPhase, onOpen }: {
  holder: Account
  members: Account[]
  credit?: CardCredit
  creditPhase: QueryPhase
  onOpen: (account: Account) => void
}) {
  const fallback: CreditFallback =
    creditPhase === 'error'
      ? 'error'
      : creditPhase === 'pending'
        ? 'pending'
        : credit
          ? null
          : 'unavailable'
  const limit = fallback === null && credit ? credit.limit : holder.credit_limit ?? null
  const headingId = `shared-limit-heading-${holder.id}`
  return (
    <div
      className="space-y-3 rounded-md border border-line p-3 sm:p-4"
      role="group"
      aria-labelledby={headingId}
      data-testid={`shared-limit-group-${holder.id}`}
    >
      <h4 id={headingId} className="text-sm font-semibold text-ink" data-testid="shared-limit-heading">
        Shared limit · {holder.name}
      </h4>
      <CreditCells
        id={holder.id}
        credit={credit}
        limit={limit}
        currency={holder.currency as CurrencyCode}
        fallback={fallback}
      />
      <div className="grid grid-cols-1 gap-2">
        {[holder, ...members].map((account) => (
          <LimitMemberCard key={account.id} account={account} holder={holder} onOpen={onOpen} />
        ))}
      </div>
    </div>
  )
}

/** A copy of a preset's rule, so editing the form never touches the cached preset. */
const copyRule = (rule: MinimumDueRule): MinimumDueRule => ({
  ...rule,
  base_excludes: [...rule.base_excludes],
  floored_terms: [...rule.floored_terms],
  added_terms: [...rule.added_terms],
  floor: { ...rule.floor },
})

/** Two rules are the same when they serialise the same; the key order never changes. */
const sameRule = (a: MinimumDueRule | null, b: MinimumDueRule | null): boolean =>
  JSON.stringify(a) === JSON.stringify(b)

/**
 * The "Minimum due rule" part of the card form: None or a bank preset, with the floor in
 * the card's currency, the annual fee where the rule reads one, and, on BDO, the switch
 * for the footnote that leaves new purchases out of the base.
 */
function MinimumDueRuleFields({
  rule,
  presets,
  currency,
  onChange,
}: {
  rule: MinimumDueRule | null
  presets: readonly MinimumDuePreset[]
  currency: CurrencyCode
  onChange: (rule: MinimumDueRule | null) => void
}) {
  const preset = presets.find((p) => p.key === rule?.preset)
  const usesAnnualFee = rule !== null && [...rule.floored_terms, ...rule.added_terms].includes('annual_fee_twelfth')
  const isBdo = rule?.preset === 'bdo' || rule?.preset === 'bdo_installment'
  const newPurchasesExcluded = rule?.base_excludes.includes('new_transactions') ?? false

  const pick = (key: string) => {
    const chosen = presets.find((p) => p.key === key)
    onChange(chosen ? copyRule(chosen.rule) : null)
  }

  return (
    <div className="space-y-3 pt-2 border-t border-line" data-testid="minimum-due-rule">
      <div>
        <label className="label" htmlFor="minimum-due-preset">Minimum due rule</label>
        <select
          id="minimum-due-preset"
          value={rule?.preset ?? ''}
          onChange={(e) => pick(e.target.value)}
          className="select-field focus-ring"
          data-testid="minimum-due-preset"
        >
          <option value="">None</option>
          {rule?.preset === 'custom' && <option value="custom">Custom (kept as it is)</option>}
          {presets.map((p) => (
            <option key={p.key} value={p.key}>{p.label}</option>
          ))}
        </select>
        <p className="mt-1 text-xs text-muted">
          How this card's minimum amount due is estimated at each statement.
          {preset && (preset.effective_from
            ? ` Follows the bank's rule from ${preset.effective_from}.`
            : " Follows the bank's statement wording, which gives no effective date.")}
        </p>
      </div>

      {rule && (
        <div>
          <label className="label" htmlFor="minimum-due-floor">Minimum floor ({currency})</label>
          <input
            id="minimum-due-floor"
            type="number"
            step="0.01"
            min={0}
            value={rule.floor[currency] ?? ''}
            onChange={(e) => {
              const rest = Object.fromEntries(Object.entries(rule.floor).filter(([code]) => code !== currency))
              onChange({ ...rule, floor: e.target.value === '' ? rest : { ...rest, [currency]: e.target.value } })
            }}
            className="input-field focus-ring"
            placeholder="0.00"
            data-testid="minimum-due-floor"
          />
          <p className="mt-1 text-xs text-muted">
            The lowest minimum the bank asks for. Left empty, the floor counts as 0.
          </p>
        </div>
      )}

      {rule && usesAnnualFee && (
        <div>
          <label className="label" htmlFor="minimum-due-annual-fee">Annual fee ({currency})</label>
          <input
            id="minimum-due-annual-fee"
            type="number"
            step="0.01"
            min={0}
            value={rule.annual_fee ?? ''}
            onChange={(e) => onChange({ ...rule, annual_fee: e.target.value === '' ? null : e.target.value })}
            className="input-field focus-ring"
            placeholder="0.00"
            data-testid="minimum-due-annual-fee"
          />
          <p className="mt-1 text-xs text-muted">
            One twelfth is added to each minimum. This estimate leaves out finance, late and overlimit fees, so it
            may be below your statement's minimum; adjust the floor or enter the statement's figure.
          </p>
        </div>
      )}

      {rule && isBdo && (
        <label className="flex items-start gap-2 text-sm text-body">
          <input
            type="checkbox"
            checked={newPurchasesExcluded}
            onChange={(e) =>
              onChange({
                ...rule,
                base_excludes: e.target.checked
                  ? [...rule.base_excludes, 'new_transactions']
                  : rule.base_excludes.filter((x) => x !== 'new_transactions'),
              })
            }
            className="mt-1 h-4 w-4"
            data-testid="minimum-due-new-purchases"
          />
          <span>
            Leave this cycle's new purchases out of the base
            <span className="block text-xs text-muted">
              One reading of a BDO footnote. Off gives the higher, safer minimum.
            </span>
          </span>
        </label>
      )}
    </div>
  )
}

type LoanKind = NonNullable<Account['loan_kind']>
type LoanAmortization = NonNullable<Account['loan_amortization']>

/** Home loans shorten their term on extra principal; the others follow the bank's schedule. */
const defaultAmortization = (kind: LoanKind): LoanAmortization => (kind === 'home' ? 'reduce_term' : 'fixed')

/** Today as YYYY-MM-DD in local time, to compare with a date input's value. */
const todayInput = (): string => {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

/**
 * Whether the account is active. An account reached only through someone's Household
 * share (`tag_viewer`) doesn't say, and the Household view lists active accounts only.
 */
const isAccountActive = (account: Pick<Account, 'is_active'>): boolean => account.is_active !== false

const blankForm = (currency: CurrencyCode) => ({
  name: '',
  account_type: 'checking' as Account['account_type'],
  balance: 0,
  description: '',
  credit_limit: undefined as number | undefined,
  shares_limit_with_account_id: undefined as number | undefined,
  // A credit card's network; null is none. Sent for credit cards only (STU-813).
  card_network: null as CardNetwork | null,
  // The account's bank or e-wallet; null is none. Never sent for cash, which has none (STU-815).
  bank: null as Bank | null,
  due_date: undefined as number | undefined,
  billing_cycle_start: undefined as number | undefined,
  currency,
  days_until_due_date: 21,
  payment_account_id: undefined as number | undefined,
  payment_overflow_account_id: undefined as number | undefined,
  is_spending_wallet: false,
  loan_kind: undefined as LoanKind | undefined,
  loan_annual_rate: undefined as number | undefined,
  loan_term_months: undefined as number | undefined,
  loan_payment_amount: undefined as number | undefined,
  loan_first_payment_date: undefined as string | undefined,
  loan_amortization: undefined as LoanAmortization | undefined,
  loan_payments_made_offset: undefined as number | undefined,
  is_active: true,
  // The tags picked in the form; an edit sends them only when they changed.
  tag_ids: [] as number[],
})

const LOAN_FIELDS = [
  'loan_kind',
  'loan_annual_rate',
  'loan_term_months',
  'loan_payment_amount',
  'loan_first_payment_date',
  'loan_amortization',
  'loan_payments_made_offset',
] as const

/** One view of the account list, as it was answered. */
interface AccountList {
  key: string
  items: Account[]
  total: number
  at: number
}

export function AccountsPage() {
  const { user, isAuthenticated, isLoading: authLoading } = useAuth()
  const navigate = useNavigate()
  const defaultCurrency = (user?.default_currency as CurrencyCode) || 'PHP'
  const currencyOptions = useMemo(() => Object.keys(CURRENCY_CONFIGS) as CurrencyCode[], [])

  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false)
  const [editingAccount, setEditingAccount] = useState<Account | null>(null)
  const [isActionModalOpen, setIsActionModalOpen] = useState(false)
  // Each modal's overlay host (STU-818): an account list opens over its modal, inside it.
  const actionOverlayHost = useOverlayHostSurface()
  const formOverlayHost = useOverlayHostSurface()
  const [actionAccount, setActionAccount] = useState<Account | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const statusMoved = useRef<number | null>(null)
  const closedWhileSaving = useRef<number | null>(null)
  // Set when a status change moved the open modal's card: closing the modal then hands focus to the card, or to the
  // drawer toggle when the card is out of sight (STU-895).
  const focusAfterClose = useRef<number | null>(null)
  // The accounts whose status save is in flight: that account's switch shows its old state until the save succeeds and
  // ignores activations meanwhile. Another account's modal is not locked, and a response only reaches the modal that is
  // open for its own account.
  const [savingStatusIds, setSavingStatusIds] = useState<ReadonlySet<number>>(new Set())
  const statusSaving = useRef<Set<number>>(new Set())
  const actionAccountRef = useLatestRef(actionAccount)
  const askConfirm = useConfirm()
  const showToast = useToast()
  const [shareAccount, setShareAccount] = useState<Account | null>(null)
  const [formData, setFormData] = useState(() => blankForm(defaultCurrency))
  // Once the amortization is picked by hand, changing the loan kind no longer resets it.
  const [amortizationTouched, setAmortizationTouched] = useState(false)
  const [showCreditSettings, setShowCreditSettings] = useState(false)
  // The minimum due rule is held beside the form data: it is a nested object, sent only
  // when the card is new or the rule changed (None sends null, which clears it).
  const [ruleDraft, setRuleDraft] = useState<MinimumDueRule | null>(null)
  // Why the last save failed, shown in the form until the next attempt or close.
  const [saveError, setSaveError] = useState<string | null>(null)
  // The card whose closing day is being changed, and the day it is being changed to (STU-747).
  const [closeDayStep, setCloseDayStep] = useState<{ account: Account; day: number } | null>(null)

  // The list is tied to the Manila day (a tag archives itself at midnight), and so are the cards' figures: a new day
  // is a new view of both.
  const today = useManilaDay(() => {
    void loadAccountsRef.current()
  })
  // Each read refreshes on every return, with this visit's last figures on screen meanwhile (STU-970).
  const cardCreditsQuery = useGetCardCreditsQuery({ manilaDay: today }, { skip: !isAuthenticated, refetchOnMountOrArgChange: true })
  const [pageReads] = useState(() => new Set<string>())
  const creditsView = useKept(viewKey('cards/credit', today), cardCreditsQuery)
  const cardCredits = creditsView.data
  const creditPhase = creditsView.phase
  const creditById = useMemo(() => new Map((cardCredits?.items ?? []).map((c) => [c.account_id, c])), [cardCredits])
  const { data: presets } = useGetMinimumDuePresetsQuery(undefined, {
    skip: !isAuthenticated || !isCreateModalOpen || formData.account_type !== 'credit',
  })

  const [triggerAccounts] = useLazyGetAccountsQuery()
  const beginAccountsRequest = useRequestGeneration()
  const [createAccount] = useCreateAccountMutation()
  const [updateAccount] = useUpdateAccountMutation()
  const [deleteAccount] = useDeleteAccountMutation()
  const formCurrencySymbol = getCurrencySymbol(formData.currency as CurrencyCode)
  // All accounts in one request (the API maximum): sections and groups are built from the
  // whole list, so pages arriving later would reshuffle them.
  const limit = 1000
  const [{ tag: selectedTag }, choose] = useAddress('/accounts', readAccounts)
  const setSelectedTag = (tag: number | undefined) => choose({ tag })
  const listKey = viewKey('accounts/page', { limit, tag: selectedTag ?? null, day: today })
  // The last list loaded here, under the key it was asked for; a view not loaded yet reads this visit's memory.
  const [loaded, setLoaded] = useState<AccountList | null>(null)
  const list = loaded?.key === listKey ? loaded : recall<AccountList>(listKey)
  const accounts = useMemo(() => list?.items ?? [], [list])
  const totalAccounts = list?.total ?? 0
  // When the list above last arrived, to tell which of it and the whole list (below) is newer.
  const accountsAt = list?.at ?? 0
  const [isReloading, setIsReloading] = useState(false)
  // The view whose last load failed, cleared by its success: it keeps the rows it had (none on a first load) and
  // shows an alert with Retry.
  const [failedKey, setFailedKey] = useState<string | null>(null)
  const loadError = failedKey === listKey
  // The list above is narrowed by the tag filter, but payment routing can pick any account.
  const householdViewsQuery = useGetHouseholdViewsQuery(undefined, { skip: !isAuthenticated })
  const householdViewsView = useKept(viewKey('household/views'), householdViewsQuery)
  const householdViews = householdViewsView.data
  // The first paint waits for the views, so the Shared section arrives with the list. Only
  // the first settle counts: after a failure, `HouseholdLinks` mounting refetches the
  // errored query, and a loader that came back would unmount it and loop.
  const householdPhase = householdViewsView.phase
  const [householdSettled, setHouseholdSettled] = useState(false)
  if (!householdSettled && householdPhase !== 'pending') setHouseholdSettled(true)
  const hasHouseholdViews = (householdViews?.length ?? 0) > 0
  // The same coverage as the list itself (the API maximum), so a holder's name and a card's permissions are found
  // whatever the tag filter hides.
  const allAccountsQuery = useGetAccountsQuery(
    { limit, manilaDay: today },
    { skip: !isAuthenticated || selectedTag === undefined, refetchOnMountOrArgChange: true },
  )
  const allAccountsData = useKept(viewKey('accounts', { limit }), allAccountsQuery).data
  // Every account either list holds. Where both hold one, the newer response's record wins, so a permission change it
  // has seen is not undone by the other's cached copy.
  const routingAccounts = (() => {
    if (selectedTag === undefined || !allAccountsData) return accounts
    const filteredNewer = accountsAt >= (allAccountsQuery.fulfilledTimeStamp ?? 0)
    const byId = new Map(allAccountsData.items.map((a) => [a.id, a]))
    for (const a of accounts) if (filteredNewer || !byId.has(a.id)) byId.set(a.id, a)
    return [...byId.values()]
  })()
  // The whole list stops short of some accounts (the API serves `limit` at most), so one it lacks may still be visible.
  const routingTruncated =
    selectedTag === undefined ? totalAccounts > accounts.length : allAccountsData !== undefined && allAccountsData.total > allAccountsData.items.length

  // Only non-credit, non-loan, non-wallet accounts can fund a statement or a loan payment
  // (a card or loan holds no cash), and an account can't pay itself. Mirrors the backend
  // validation in routers/accounts.py::_validate_payment_routing.
  // The cards sharing a limit with `account`, by name: the one it points at, or the ones pointing at it.
  const sharedWithNames = (account: Account): string[] =>
    account.shares_limit_with_account_id != null
      ? routingAccounts.filter((a) => a.id === account.shares_limit_with_account_id).map((a) => a.name)
      : routingAccounts.filter((a) => a.shares_limit_with_account_id === account.id).map((a) => a.name)
  // The name of the card whose limit `account` uses: from the account list, else the API's credit data for the
  // card. Null when it uses none (or its link is not shown to the caller) or neither names it.
  const limitHolderName = (account: Account): string | null => {
    const holderId = account.account_type === 'credit' ? account.shares_limit_with_account_id : null
    if (holderId == null) return null
    return (
      routingAccounts.find((a) => a.id === holderId)?.name ??
      creditById.get(account.id)?.shared_with?.find((c) => c.account_id === holderId)?.name ??
      null
    )
  }
  // A card's figures from GET /cards/credit, only while the account list still says the caller manages the card and
  // every card it shares a limit with (`also`, and the credit's own `shared_with`): the API serves no figures
  // otherwise, so cached ones never outlive a permission change. A shared card the list lacks bars the figures, unless
  // the list stops short: it may lie past the API's page, and then only the credit itself says the caller manages it.
  const usableCredit = (account: Account, also: Account[] = []): CardCredit | undefined => {
    const credit = creditById.get(account.id)
    if (!credit) return undefined
    const sharedServed = (credit.shared_with ?? []).every((c) => {
      const listed = routingAccounts.find((a) => a.id === c.account_id)
      return listed ? servesCredit(listed) : routingTruncated
    })
    return sharedServed && [account, ...also].every(servesCredit) ? credit : undefined
  }
  // The cards the form's card may share its limit with, and, on an edit, the cards already
  // sharing its own limit (they carry the link, so it is changed on them).
  const limitTargets = sharedLimitTargets(routingAccounts, {
    id: editingAccount?.id ?? null,
    currency: formData.currency,
    ownerId: editingAccount ? editingAccount.owner_id : null,
  })
  const linkedToEditing = editingAccount
    ? routingAccounts.filter((a) => a.shares_limit_with_account_id === editingAccount.id)
    : []
  const sharedTarget = limitTargets.find((a) => a.id === formData.shares_limit_with_account_id)
  const editingOwnAccount = !editingAccount || editingAccount.my_role === 'owner'
  const fundingAccounts = routingAccounts.filter(
    (a) =>
      a.account_type !== 'credit' &&
      a.account_type !== 'loan' &&
      !a.is_spending_wallet &&
      a.is_active &&
      a.id !== editingAccount?.id &&
      // Routing never points across owners: a target belongs to the edited account's
      // owner, and the caller needs an edit role on it. Your own account routes to your
      // own accounts; an account shared with you (as admin) to accounts of that same
      // owner (matched by id: two owners can share a display name) shared with you as
      // editor or admin.
      (editingOwnAccount
        ? a.my_role === 'owner'
        : a.my_role !== 'owner' &&
          a.permissions.can_add_transactions &&
          a.owner_id != null &&
          a.owner_id === editingAccount?.owner_id),
  )
  // What each routing field offers: Overflow to never repeats Paid from, and a loan is paid in its own currency.
  const overflowAccounts = fundingAccounts.filter((a) => a.id !== formData.payment_account_id)
  const loanFundingAccounts = fundingAccounts.filter((a) => a.currency === formData.currency)
  // A stored route the field can't offer (the owner's account, not shared with you, or one
  // the field's own list leaves out) stays selected as it is, under a neutral name, and is left out of the save.
  const storedRoute = (field: 'payment_account_id' | 'payment_overflow_account_id', offered: readonly Account[]) => {
    const stored = editingAccount?.[field]
    if (stored == null || stored !== formData[field] || offered.some((a) => a.id === stored)) {
      return undefined
    }
    return { label: 'Current account' }
  }

  // Spell out the cycle the backend will derive, so "closes 24th, +21 days" doesn't
  // have to be worked out in your head.
  const statementSummary = (() => {
    const close = formData.billing_cycle_start
    const days = formData.days_until_due_date
    if (!close || !days) return null
    const due = new Date(Date.UTC(2026, 0, close))
    due.setUTCDate(due.getUTCDate() + days)
    return `Closes the ${ordinalDay(close)}, due around the ${ordinalDay(due.getUTCDate())} of the following month (moved to the next banking day when it falls on a weekend or PH holiday).`
  })()

  const loadAccounts = useCallback(
    async () => {
      if (!isAuthenticated) {
        return
      }

      // The day is part of the cache key on every read (never sent), so a new day's read cannot join one from before.
      const day = manilaToday()
      const params = {
        limit,
        ...(selectedTag !== undefined ? { tag: selectedTag } : {}),
        manilaDay: day,
      }

      const isCurrent = beginAccountsRequest(true)
      const key = viewKey('accounts/page', { limit, tag: selectedTag ?? null, day })
      const startedIn = currentSessionGeneration()
      try {
        setIsReloading(true)

        const result = await triggerAccounts(params).unwrap()
        if (!isCurrent()) return
        const next: AccountList = { key, items: result.items, total: result.total, at: Date.now() }
        remember(key, next, startedIn)
        setLoaded(next)
        setFailedKey(null)
      } catch (error) {
        if (!isCurrent()) return
        console.error('Error loading accounts:', error)
        // Refused figures are dropped; any other failure keeps them.
        const status = apiErrorStatus(error)
        if (status === 403 || status === 404) {
          refuse(key)
          setLoaded(null)
        }
        setFailedKey(key)
      } finally {
        if (isCurrent()) setIsReloading(false)
      }
    },
    [triggerAccounts, beginAccountsRequest, isAuthenticated, selectedTag]
  )
  const loadAccountsRef = useLatestRef(loadAccounts)
  useEffect(() => {
    if (authLoading || !isAuthenticated) {
      return
    }
    loadAccounts()
  }, [authLoading, isAuthenticated, loadAccounts])

  useEffect(() => {
    if (!authLoading && !isAuthenticated) {
      navigate({ to: '/login', search: { message: undefined } })
    }
  }, [authLoading, isAuthenticated, navigate])

  useEffect(() => {
    if (!editingAccount) {
      setFormData((prev) => ({
        ...prev,
        currency: defaultCurrency,
      }))
    }
  }, [defaultCurrency, editingAccount])

  const orderedAccounts = useMemo(() => {
    return [...accounts].sort((a, b) => {
      if (isAccountActive(a) === isAccountActive(b)) {
        return a.name.localeCompare(b.name)
      }
      return Number(isAccountActive(b)) - Number(isAccountActive(a))
    })
  }, [accounts])

  // Sections and type groups in fixed order; the sort above holds inside each group.
  // Inactive accounts leave their groups for the closed drawer below the last section (STU-895), so the groups'
  // and sections' counts cover active accounts only. Both lists come from the tag-filtered `accounts`.
  const activeAccounts = useMemo(() => orderedAccounts.filter(isAccountActive), [orderedAccounts])
  const inactiveAccounts = useMemo(
    () => groupAccounts(orderedAccounts.filter((a) => !isAccountActive(a))).flatMap((s) => s.groups.flatMap((g) => g.accounts)),
    [orderedAccounts],
  )
  const [inactiveOpen, setInactiveOpen] = useState(false)
  const sections = useMemo(() => groupAccounts(activeAccounts), [activeAccounts])
  const individualSection = sections.find((section) => section.section === 'individual')
  const sharedSection = sections.find((section) => section.section === 'shared')

  // Runs after the modal has closed and the list has settled: the card's opener when it is on screen, else the toggle.
  useEffect(() => {
    const id = focusAfterClose.current
    if (id === null || isActionModalOpen) return
    focusAfterClose.current = null
    const opener = document.querySelector<HTMLElement>(`[data-testid="account-card"][data-account-id="${id}"] [role="button"]`)
    ;(opener ?? document.querySelector<HTMLElement>('[data-testid="accounts-inactive-toggle"]'))?.focus()
  }, [isActionModalOpen, accounts])

  // The rule is sent on an edit only when it changed. Only a card holds one, so changing
  // the type away from credit clears a stored rule in the same save.
  const changedRule = (account: Account): { minimum_due_rule?: MinimumDueRule | null } => {
    if (!account.permissions.can_edit_settings) return {}
    const stored = account.minimum_due_rule ?? null
    if (formData.account_type !== 'credit') return stored ? { minimum_due_rule: null } : {}
    return sameRule(ruleDraft, stored) ? {} : { minimum_due_rule: ruleDraft }
  }

  // Saves the form. `editing` is the account being edited: after the closing-day step it is the
  // account as it now stands, so the PUT carries the new day as its stored one.
  const saveAccount = async (editing: Account | null, afterCloseDay = false) => {
    try {
      const isLoan = formData.account_type === 'loan'
      // Loan terms are accepted on loans only: drop them from every other type.
      const { tag_ids: selectedTagIds, is_active: isActive, card_network: cardNetwork, bank, ...payload } = formData
      const isCredit = formData.account_type === 'credit'
      const isCash = formData.account_type === 'cash'
      if (!isLoan) {
        for (const field of LOAN_FIELDS) delete payload[field]
      }
      if (editing) {
        // Routing is sent only when it changes: the backend checks every target it is
        // sent, and an admin may not use a stored one (the owner's own account).
        // A cleared selector is undefined, which JSON drops; send null so "None" saves.
        delete payload.payment_account_id
        delete payload.payment_overflow_account_id
        // The link, likewise, goes only when it changes; None sends null to unlink. A linked
        // card has no limit of its own, so a stored one is not sent along with a new link.
        delete payload.shares_limit_with_account_id
        const link = isLoan || formData.account_type !== 'credit' ? null : formData.shares_limit_with_account_id ?? null
        const changedLink = link !== (editing.shares_limit_with_account_id ?? null)
        if (link !== null) delete payload.credit_limit
        const routing = {
          payment_account_id: formData.payment_account_id ?? null,
          payment_overflow_account_id: isLoan ? null : formData.payment_overflow_account_id ?? null,
        }
        const changedRouting = Object.fromEntries(
          Object.entries(routing).filter(
            ([field, value]) => value !== (editing[field as keyof typeof routing] ?? null),
          ),
        )
        await updateAccount({
          id: editing.id,
          data: {
            ...payload,
            // Activating or deactivating is the owner's alone: an admin's save leaves it out.
            ...(editing.permissions.can_delete ? { is_active: isActive } : {}),
            ...tagIdsIfChanged(selectedTagIds, tagIdsOf(editing.tags)),
            ...changedRouting,
            ...(changedLink ? { shares_limit_with_account_id: link } : {}),
            // The network goes only when it changes, and only on a card; None sends null to clear it.
            ...(isCredit && cardNetwork !== (editing.card_network ?? null) ? { card_network: cardNetwork } : {}),
            // The bank goes only when it changes, and never for cash (the API clears it on a change to cash); None
            // sends null to clear it.
            ...(!isCash && bank !== (editing.bank ?? null) ? { bank } : {}),
            ...changedRule(editing),
            ...(isLoan
              ? {
                  loan_annual_rate: formData.loan_annual_rate ?? null,
                  loan_term_months: formData.loan_term_months ?? null,
                  loan_payment_amount: formData.loan_payment_amount ?? null,
                  loan_first_payment_date: formData.loan_first_payment_date || null,
                  loan_payments_made_offset: formData.loan_payments_made_offset ?? null,
                }
              : {}),
          },
        }).unwrap()
        setEditingAccount(null)
      } else {
        if (payload.shares_limit_with_account_id !== undefined) delete payload.credit_limit
        await createAccount({
          ...payload,
          is_active: isActive,
          tag_ids: selectedTagIds,
          ...(isCredit && cardNetwork !== null ? { card_network: cardNetwork } : {}),
          ...(!isCash && bank !== null ? { bank } : {}),
          ...(formData.account_type === 'credit' && ruleDraft ? { minimum_due_rule: ruleDraft } : {}),
        }).unwrap()
      }
      setFormData(blankForm(defaultCurrency))
      setAmortizationTouched(false)
      setRuleDraft(null)
      setIsCreateModalOpen(false)
      await loadAccountsRef.current()
    } catch (error) {
      const reason = apiErrorMessage(error) || 'Please try again.'
      setSaveError(
        afterCloseDay && editing
          ? `The closing day is now the ${ordinalDay(editing.billing_cycle_start ?? 0)}, but the other changes were not saved: ${reason}`
          : apiErrorMessage(error) || 'Could not save the account. Please try again.',
      )
      // The closing day was written before the PUT failed: the list shows it.
      if (afterCloseDay) await loadAccountsRef.current()
    }
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    setSaveError(null)
    // A changed closing day is dry-run first. A card with installments, printed dues or minimum
    // dues to move goes through the confirm step (the PUT refuses it); any other card saves
    // through the PUT exactly as before.
    if (editingAccount && closeDayChanged(editingAccount, formData)) {
      setCloseDayStep({ account: editingAccount, day: formData.billing_cycle_start ?? 0 })
      return
    }
    void saveAccount(editingAccount)
  }

  const closeDayApplied = (step: { account: Account; day: number }) => {
    setCloseDayStep(null)
    showToast(`The closing day is now the ${ordinalDay(step.day)}.`)
    const moved = { ...step.account, billing_cycle_start: step.day }
    setEditingAccount(moved)
    void saveAccount(moved, true)
  }

  const handleEdit = (account: Account) => {
    setSaveError(null)
    setEditingAccount(account)
    setFormData({
      name: account.name,
      account_type: account.account_type,
      balance: account.balance,
      description: account.description || '',
      credit_limit: account.credit_limit ?? undefined,
      shares_limit_with_account_id: account.shares_limit_with_account_id ?? undefined,
      card_network: account.card_network ?? null,
      bank: account.bank ?? null,
      due_date: account.due_date,
      billing_cycle_start: account.billing_cycle_start,
      currency: (account.currency as CurrencyCode) || defaultCurrency,
      days_until_due_date: account.days_until_due_date ?? 21,
      payment_account_id: account.payment_account_id ?? undefined,
      payment_overflow_account_id: account.payment_overflow_account_id ?? undefined,
      is_spending_wallet: account.is_spending_wallet ?? false,
      loan_kind: account.loan_kind ?? undefined,
      loan_annual_rate: account.loan_annual_rate ?? undefined,
      loan_term_months: account.loan_term_months ?? undefined,
      loan_payment_amount: account.loan_payment_amount ?? undefined,
      loan_first_payment_date: account.loan_first_payment_date ?? undefined,
      loan_amortization: account.loan_amortization ?? undefined,
      loan_payments_made_offset: account.loan_payments_made_offset ?? undefined,
      is_active: isAccountActive(account),
      tag_ids: tagIdsOf(account.tags),
    })
    setAmortizationTouched(true)
    setShowCreditSettings(false)
    setRuleDraft(account.minimum_due_rule ?? null)
    setIsCreateModalOpen(true)
  }

  const handleDelete = async (accountId: number) => {
    // The delete runs from the dialog, so a refusal stays there with the server's reason.
    const deleted = await askConfirm({
      title: 'Delete account?',
      message: 'Are you sure you want to delete this account?',
      confirmLabel: 'Delete account',
      action: () => deleteAccount(accountId).unwrap(),
      errorFallback: 'Could not delete the account. Please try again.',
    })
    if (!deleted) return
    if (actionAccount?.id === accountId) {
      closeActionModal()
    }
    await loadAccountsRef.current()
  }

  const openActionModal = (account: Account) => {
    statusMoved.current = null
    setActionError(null)
    setActionAccount(account)
    setIsActionModalOpen(true)
  }

  const dismissActionModal = () => {
    if (actionAccount && statusMoved.current === actionAccount.id) focusAfterClose.current = actionAccount.id
    // Closed before its status save settled: the focus is restored when the save does (a refusal restores none).
    if (actionAccount && statusSaving.current.has(actionAccount.id)) closedWhileSaving.current = actionAccount.id
    statusMoved.current = null
    closeActionModal()
  }
  const closeActionModal = () => {
    setIsActionModalOpen(false)
    setActionAccount(null)
    setActionError(null)
  }

  const handleToggleActive = async (account: Account) => {
    if (statusSaving.current.has(account.id)) return
    statusSaving.current.add(account.id)
    setSavingStatusIds(new Set(statusSaving.current))
    setActionError(null)
    try {
      const nextIsActive = !isAccountActive(account)
      await updateAccount({ id: account.id, data: { is_active: nextIsActive } }).unwrap()
      const updatedAccount: Account = { ...account, is_active: nextIsActive }
      setLoaded((prev) => {
        const held = prev ?? list
        if (!held) return prev
        const next = { ...held, items: held.items.map((item) => (item.id === account.id ? updatedAccount : item)) }
        remember(next.key, next)
        return next
      })
      if (actionAccountRef.current?.id === account.id) {
        statusMoved.current = account.id
        setActionAccount(updatedAccount)
      } else if (closedWhileSaving.current === account.id) {
        focusAfterClose.current = account.id
      }
    } catch (error) {
      console.error('Error updating account status:', error)
      if (actionAccountRef.current?.id === account.id) {
        setActionError(apiErrorMessage(error) || 'Could not update the account. Please try again.')
      }
    } finally {
      statusSaving.current.delete(account.id)
      if (closedWhileSaving.current === account.id) closedWhileSaving.current = null
      setSavingStatusIds(new Set(statusSaving.current))
    }
  }

  const openEditFromModal = (account: Account) => {
    closeActionModal()
    handleEdit(account)
  }

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-ink"></div>
      </div>
    )
  }

  if (!isAuthenticated) {
    return null // Will redirect
  }

  const renderGroups = (section: NonNullable<typeof individualSection>) =>
    section.groups.map(({ group, label, accounts: inGroup }) => (
      <div key={group} className="space-y-3" data-testid={`accounts-group-${section.section}-${group}`}>
        <h3 className="text-sm font-semibold text-muted">
          {label} ({inGroup.length})
        </h3>
        {/* Cards that share a limit sit together where the holder sorts; the count above counts cards. */}
        <div className="grid grid-cols-1 gap-3">
          {limitEntries(inGroup).map((entry) =>
            entry.kind === 'group' ? (
              <SharedLimitGroup
                key={`group-${entry.holder.id}`}
                holder={entry.holder}
                members={entry.members}
                credit={usableCredit(entry.holder, entry.members)}
                creditPhase={creditPhase}
                onOpen={openActionModal}
              />
            ) : (
              <AccountCard
                key={entry.account.id}
                account={entry.account}
                credit={usableCredit(entry.account)}
                creditPhase={creditPhase}
                holderName={limitHolderName(entry.account)}
                onOpen={openActionModal}
              />
            ),
          )}
        </div>
      </div>
    ))

  const showSharedSection = sharedSection !== undefined || (hasHouseholdViews && (activeAccounts.length > 0 || inactiveAccounts.length === 0))

  // Nothing to show yet: the first load of this view, held for the Household views so the Shared section arrives
  // with the list.
  const listPending = !householdSettled || (!list && !loadError)

  const renderSection = (section: NonNullable<typeof individualSection>) => (
    <section className="space-y-4" data-testid={`accounts-section-${section.section}`}>
      <h2 className="text-lg font-semibold text-ink">
        {section.label} ({section.count})
      </h2>
      {renderGroups(section)}
    </section>
  )

  return (
    <PageReads.Provider value={pageReads}>
    <div className="page">
      <PageHeader title="Accounts">
        <Button
          variant="primary"
          onClick={() => setIsCreateModalOpen(true)}
          className="w-full sm:w-auto justify-center"
        >
          Add account
        </Button>
      </PageHeader>

      <TagFilter value={selectedTag} onChange={setSelectedTag} />

      {/* Accounts List: stays mounted while a reload runs. */}
      <div className="space-y-6" data-testid="accounts-region" aria-busy={isReloading || listPending}>
      {listPending ? (
        <Outline label="Loading accounts" rows={5} testId="accounts-outline" />
      ) : (
      <>
      <RefreshNotice of={[creditsView, householdViewsView]} />
      {householdViewsView.failed && householdViews === undefined && (
        <LoadFailed
          message="Could not load your Households."
          onRetry={householdViewsView.retry}
          retrying={householdViewsView.retrying}
          testId="household-views-failed"
        />
      )}
      {creditPhase === 'error' && (
        <LoadFailed message="Could not load card credit." onRetry={creditsView.retry} retrying={creditsView.retrying} />
      )}
      {loadError && (
        <div className="card p-4 space-y-3" role="alert" data-testid="accounts-load-error">
          <p className="text-sm text-danger">Could not load accounts.</p>
          <Button
            variant="secondary"
            onClick={() => void loadAccounts()}
            data-testid="accounts-retry"
          >
            Retry
          </Button>
        </div>
      )}
      {orderedAccounts.length === 0 ? (
        loadError ? null : selectedTag === undefined ? (
          <EmptyState
            message="No accounts yet. Start by adding your first account."
            action={{ label: 'Add your first account', onClick: () => setIsCreateModalOpen(true) }}
          />
        ) : (
          // A filter result, not an empty list: it stays as it was.
          <div className="card p-6 text-center text-muted">No accounts have this tag.</div>
        )
      ) : null}

      {individualSection && renderSection(individualSection)}

      {/* Kept outside the empty state so the Household links stay reachable with no accounts. */}
      {showSharedSection && (
        <section className="space-y-4" data-testid="accounts-section-shared">
          <div className="flex flex-col gap-2">
            <h2 className="text-lg font-semibold text-ink">
              Shared{sharedSection ? ` (${sharedSection.count})` : ''}
            </h2>
            <HouseholdLinks />
          </div>
          {sharedSection && renderGroups(sharedSection)}
          {!sharedSection && activeAccounts.length > 0 && (
            <p className="text-sm text-muted">No shared accounts.</p>
          )}
        </section>
      )}

      {/* Every account inactive: no account section renders, but the Household links stay reachable. */}
      {!showSharedSection && hasHouseholdViews && <HouseholdLinks />}

      {inactiveAccounts.length > 0 && (
        <div className="space-y-3" data-testid="accounts-inactive">
          <button
            type="button"
            className="focus-ring inline-flex items-center gap-1.5 text-sm text-body hover:text-ink"
            aria-expanded={inactiveOpen}
            aria-controls={inactiveOpen ? 'accounts-inactive-list' : undefined}
            data-testid="accounts-inactive-toggle"
            onClick={() => setInactiveOpen((open) => !open)}
          >
            <span aria-hidden="true">{inactiveOpen ? '\u25BE' : '\u25B8'}</span>
            Inactive accounts ({inactiveAccounts.length})
          </button>
          {inactiveOpen && (
            <div id="accounts-inactive-list" className="grid grid-cols-1 gap-3" data-testid="accounts-inactive-list">
              {inactiveAccounts.map((account) => (
                <AccountCard
                  key={account.id}
                  account={account}
                  credit={usableCredit(account)}
                  creditPhase={creditPhase}
                  holderName={limitHolderName(account)}
                  onOpen={openActionModal}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {orderedAccounts.length > 0 && (
        <div className="flex justify-end px-4">
          <p className="text-xs text-muted">
            Showing {orderedAccounts.length} of {totalAccounts} accounts
          </p>
        </div>
      )}
      </>
      )}
      </div>

      <SharedWithMe onLeft={() => void loadAccountsRef.current()} />

      {shareAccount && (
        <ShareDialog
          account={shareAccount}
          onClose={() => {
            setShareAccount(null)
            // The list is a copy of a lazy query: reload it, since a share change can
            // change what the accounts show.
            void loadAccountsRef.current()
          }}
        />
      )}

      {isActionModalOpen && actionAccount && (
        <div
          className="modal-backdrop fixed inset-0 z-50 overflow-y-auto bg-scrim/60"
          onClick={dismissActionModal}
        >
          <div className="min-h-full flex items-center justify-center">
          <div
            className="w-full max-w-2xl bg-surface p-6 border border-line"
            onClick={(event) => event.stopPropagation()}
          >
            <OverlayHostContext.Provider value={actionOverlayHost.value}>
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 flex-1">
                {/* The bank logo (or the cash mark) left of the name, a card's network logo at the line's right edge. */}
                <div className="flex min-w-0 items-center gap-2" data-account-name-line>
                  <AccountMark account={actionAccount} />
                  <h2 className="min-w-0 break-words text-xl font-semibold text-ink">{actionAccount.name}</h2>
                  <AccountNetworkMark account={actionAccount} className="ml-auto shrink-0" />
                </div>
                <p className="text-sm text-muted capitalize">{actionAccount.account_type.replace('_', ' ')}</p>
                {(actionAccount.is_spending_wallet || actionAccount.my_role !== 'owner') && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {actionAccount.is_spending_wallet && <NotCountedTag />}
                    <AccountRoleBadge account={actionAccount} />
                  </div>
                )}
              </div>
                <button
                onClick={dismissActionModal}
                className="text-muted hover:text-body transition-colors duration-200"
                aria-label="Close account actions modal"
              >
                <Icon name="close" />
              </button>
            </div>

            <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="border border-line bg-surface/50 p-4">
                <h3 className="text-sm font-semibold text-body">Balance</h3>
                <p className={`mt-2 text-lg font-bold ${balanceClass(actionAccount.balance)}`}>
                  {formatBalance(actionAccount.balance, actionAccount.currency as CurrencyCode)}
                </p>
                <p className="mt-2 text-sm text-muted">Currency: {actionAccount.currency}</p>
                {actionAccount.account_type === 'credit' && actionAccount.credit_limit != null && (
                  <p className="mt-1 text-sm text-muted">
                    Credit limit {formatCurrency(actionAccount.credit_limit, actionAccount.currency as CurrencyCode)}
                    {sharedWithNames(actionAccount).length > 0 && `, shared with ${joinNames(sharedWithNames(actionAccount))}`}
                  </p>
                )}
                {actionAccount.account_type === 'credit' && actionAccount.shares_limit_with_account_id != null && (
                  <p className="mt-1 text-sm text-muted">
                    Shares limit with {joinNames(sharedWithNames(actionAccount))}
                  </p>
                )}
              </div>

              {/* The state itself is the status row below; this box keeps a card's statement line. */}
              {actionAccount.account_type === 'credit' && statementLine(actionAccount) !== null && (
                <div className="border border-line bg-surface/50 p-4">
                  <h3 className="text-sm font-semibold text-body">Status</h3>
                  <p className="mt-2 text-sm text-muted" data-testid="account-statement-line">{statementLine(actionAccount)}</p>
                </div>
              )}
            </div>

            {actionAccount.my_role === 'tag_viewer' && (
              <p className="mt-6 border border-line bg-sunken p-3 text-sm text-body" data-testid="tag-viewer-note">
                {actionAccount.owner_name ?? 'Its owner'} shares this account through their Household. You can see its
                balance and the Household-tagged records on it, read-only.
              </p>
            )}

            {/* Loan terms, schedule and statements only where the API grants the details (never a Household share). */}
            {actionAccount.account_type === 'loan' && actionAccount.permissions.can_view_details && (
              <div className="mt-6 space-y-4" data-testid="account-loan-details">
                <LoanSummary account={actionAccount} />
                <LoanSettlement account={actionAccount} />
                <LoanDueDates account={actionAccount} />
                {actionAccount.permissions.can_add_transactions && (
                <LoanActions
                  key={actionAccount.id}
                  account={actionAccount}
                  fundingAccounts={routingAccounts.filter(
                    (a) =>
                      a.account_type !== 'credit' &&
                      a.account_type !== 'loan' &&
                      !a.is_spending_wallet &&
                      a.is_active &&
                      a.permissions.can_add_transactions,
                  )}
                  onRecorded={() => {
                    closeActionModal()
                    void loadAccountsRef.current()
                  }}
                />
                )}
              </div>
            )}

            {actionAccount.account_type === 'credit' && actionAccount.permissions.can_view_details && (
              <div className="mt-6" data-testid="account-statements">
                <StatementsPanel account={actionAccount} />
              </div>
            )}

            <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Link
                to="/accounts/$accountId"
                params={{ accountId: String(actionAccount.id) }}
                state={{ viaRow: true }}
                className={buttonClass('secondary', 'flex py-3 sm:col-span-2')}
                data-variant="secondary"
                data-testid="view-account-transactions"
              >
                View transactions
              </Link>
              <div className="sm:col-span-2">
                <AccountStatusSwitch
                  active={isAccountActive(actionAccount)}
                  pending={savingStatusIds.has(actionAccount.id)}
                  onToggle={actionAccount.permissions.can_delete ? () => void handleToggleActive(actionAccount) : undefined}
                  data-testid="account-status-row"
                />
              </div>
              {actionAccount.permissions.can_edit_settings && (
              <Button
                variant="primary"
                onClick={() => openEditFromModal(actionAccount)}
                className="flex min-h-12 py-2.5"
              >
                <Icon name="edit" />
                Edit account
              </Button>
              )}
              {actionAccount.permissions.can_manage_shares && (
              <Button
                variant="secondary"
                onClick={() => setShareAccount(actionAccount)}
                className="flex py-3"
                data-testid="share-account"
              >
                Share account
              </Button>
              )}
              {actionAccount.permissions.can_delete && (
              <Button
                variant="danger"
                onClick={() => handleDelete(actionAccount.id)}
                className="flex min-h-11 py-2.5 sm:col-span-2"
              >
                <Icon name="delete" />
                Delete account
              </Button>
              )}
            </div>
            {actionError && (
              <p className="mt-3 text-sm text-danger" role="alert" data-testid="account-action-error">
                {actionError}
              </p>
            )}
            <div ref={actionOverlayHost.hostRef} className="contents" data-overlay-host="" />
            </OverlayHostContext.Provider>
          </div>
          </div>
        </div>
      )}

      {/* Create/Edit Modal */}
      {isCreateModalOpen && (
        <div className="modal-backdrop fixed inset-0 z-50 overflow-y-auto bg-scrim/60">
          <div className="min-h-full flex items-center justify-center">
          <div className="bg-surface p-6 w-full max-w-md border border-line">
            <OverlayHostContext.Provider value={formOverlayHost.value}>
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-xl font-semibold text-ink">
                {editingAccount ? 'Edit account' : 'Create account'}
              </h2>
              <button
                onClick={() => {
                  setIsCreateModalOpen(false)
                  setEditingAccount(null)
                  setFormData(blankForm(defaultCurrency))
                  setAmortizationTouched(false)
                  setRuleDraft(null)
                  setShowCreditSettings(false)
                  setSaveError(null)
                }}
                className="text-muted hover:text-body transition-colors duration-200 w-full sm:w-auto"
                aria-label="Close account modal"
              >
                <Icon name="close" />
              </button>
            </div>
            
            <form onSubmit={handleSubmit} className="space-y-5">
              <div>
                <label className="label">Account name</label>
                <input
                  type="text"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  className="input-field focus-ring"
                  placeholder="Enter account name"
                  required
                />
              </div>
              
              <div>
                <label className="label" htmlFor="account-form-type">Account type</label>
                <select
                  id="account-form-type"
                  value={formData.account_type}
                  onChange={(e) => {
                    const nextType = e.target.value as Account['account_type']
                    // New cash / e-wallet accounts start as spending wallets; a card never is one.
                    const isSpendingWallet =
                      nextType === 'credit' || nextType === 'loan'
                        ? false
                        : editingAccount
                        ? formData.is_spending_wallet
                        : nextType === 'cash' || nextType === 'e_wallet'
                    const loanKind = nextType === 'loan' ? formData.loan_kind ?? 'personal' : formData.loan_kind
                    setFormData({
                      ...formData,
                      account_type: nextType,
                      is_spending_wallet: isSpendingWallet,
                      loan_kind: loanKind,
                      loan_amortization:
                        nextType === 'loan'
                          ? formData.loan_amortization ?? defaultAmortization(loanKind ?? 'personal')
                          : formData.loan_amortization,
                    })
                    setShowCreditSettings(false)
                  }}
                  className="select-field focus-ring"
                  disabled={editingAccount?.account_type === 'loan'}
                >
                  <option value="checking">Checking</option>
                  <option value="savings">Savings</option>
                  <option value="credit">Credit Card</option>
                  <option value="cash">Cash</option>
                  <option value="e_wallet">E-Wallet</option>
                  <option value="loan">Loan</option>
                </select>
                {editingAccount?.account_type === 'loan' && (
                  <p className="mt-1 text-xs text-muted">A loan account keeps its type.</p>
                )}
              </div>

              {/* Any account but cash may name its bank or e-wallet (STU-815); its logo shows beside the name. */}
              {formData.account_type !== 'cash' && (
                <div>
                  <label className="label" htmlFor="account-form-bank">Bank</label>
                  <select
                    id="account-form-bank"
                    value={formData.bank ?? ''}
                    onChange={(e) => setFormData({ ...formData, bank: BANKS.find((b) => b.key === e.target.value)?.key ?? null })}
                    className="select-field focus-ring"
                  >
                    <option value="">None</option>
                    {BANKS.map((b) => (
                      <option key={b.key} value={b.key}>{b.name}</option>
                    ))}
                  </select>
                </div>
              )}
              
              {formData.account_type !== 'credit' && formData.account_type !== 'loan' && (
                <div>
                  <label className="inline-flex items-center gap-2 text-sm text-body cursor-pointer">
                    <input
                      type="checkbox"
                      className="border-line text-ink"
                      checked={formData.is_spending_wallet}
                      onChange={(e) => setFormData({ ...formData, is_spending_wallet: e.target.checked })}
                    />
                    <span>Spending wallet</span>
                  </label>
                  <p className="mt-1 text-xs text-muted">
                    Cash on hand or an e-wallet: its balance is shown but not counted in available cash or
                    projections. Topping it up counts as the expense.
                  </p>
                </div>
              )}

              <div>
                <label className="label" htmlFor="account-form-currency">Account currency</label>
                <select
                  id="account-form-currency"
                  value={formData.currency}
                  onChange={(e) => {
                    const currency = e.target.value as CurrencyCode
                    const payer = routingAccounts.find((a) => a.id === formData.payment_account_id)
                    // A loan's paying account must be in the loan's currency.
                    const clearPayer = formData.account_type === 'loan' && !!payer && payer.currency !== currency
                    setFormData({
                      ...formData,
                      currency,
                      payment_account_id: clearPayer ? undefined : formData.payment_account_id,
                    })
                  }}
                  className="select-field focus-ring"
                >
                  {currencyOptions.map((currency) => (
                    <option key={currency} value={currency}>
                      {currency} ({getCurrencySymbol(currency)})
                    </option>
                  ))}
                </select>
              </div>
              
              <div>
                <label className="label">Initial balance</label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                    <span className="text-muted sm:text-sm">{formCurrencySymbol}</span>
                  </div>
                  <input
                    type="number"
                    step="0.01"
                    value={formData.balance}
                    onChange={(e) => setFormData({ ...formData, balance: parseFloat(e.target.value) || 0 })}
                    className="input-field pl-7 focus-ring"
                    placeholder="0.00"
                    required
                  />
                </div>
                {formData.account_type === 'loan' && (
                  <p className="mt-1 text-xs text-muted">
                    A loan's balance is negative while money is owed (for example -90000).
                  </p>
                )}
                {formData.account_type === 'credit' && (
                  <p className="mt-1 text-xs text-muted">
                    A credit card's balance is negative while money is owed (for example -500).
                  </p>
                )}
              </div>
              
              <TagPicker
                value={formData.tag_ids}
                linkedIds={tagIdsOf(editingAccount?.tags)}
                onChange={(tag_ids) => setFormData((prev) => ({ ...prev, tag_ids }))}
                warnHousehold
              />

              <div>
                <label className="label">Description (optional)</label>
                <textarea
                  value={formData.description}
                  onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                  className="input-field focus-ring resize-none"
                  rows={3}
                  placeholder="Add a description for this account"
                />
              </div>
              
              {formData.account_type === 'credit' && (
                <div className="space-y-3 p-4 border border-line">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-medium text-ink">Credit card settings</h3>
                    <button
                      type="button"
                      onClick={() => setShowCreditSettings((prev) => !prev)}
                      className="inline-flex h-4 items-center gap-1 text-xs font-semibold text-ink hover:text-ink"
                    >
                      <Icon name={showCreditSettings ? 'caret-up' : 'caret-down'} />
                      {showCreditSettings ? 'Hide details' : 'Show details'}
                    </button>
                  </div>

                  {showCreditSettings && (
                    <div className="space-y-4">
                      <div>
                        <label className="label" htmlFor="account-card-network">Card network</label>
                        <select
                          id="account-card-network"
                          value={formData.card_network ?? ''}
                          onChange={(e) => setFormData({ ...formData, card_network: CARD_NETWORKS.find((network) => network === e.target.value) ?? null })}
                          className="select-field focus-ring"
                        >
                          <option value="">None</option>
                          {CARD_NETWORKS.map((network) => (
                            <option key={network} value={network}>{CARD_NETWORK_NAMES[network]}</option>
                          ))}
                        </select>
                      </div>

                      {sharedTarget ? (
                        <p className="text-sm text-body" data-testid="account-form-uses-limit">
                          Uses {sharedTarget.name}'s limit of {formatCurrency(sharedTarget.credit_limit ?? 0, sharedTarget.currency as CurrencyCode)}
                        </p>
                      ) : (
                      <div>
                        <label className="label">Credit limit</label>
                        <div className="relative">
                          <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                            <span className="text-muted sm:text-sm">{formCurrencySymbol}</span>
                          </div>
                          <input
                            type="number"
                            step="0.01"
                            value={formData.credit_limit || ''}
                            onChange={(e) => setFormData({ ...formData, credit_limit: parseFloat(e.target.value) || undefined })}
                            className="input-field pl-7 focus-ring"
                            placeholder="0.00"
                          />
                        </div>
                      </div>
                      )}

                      <div>
                        <label className="label" id="account-shares-limit-with-label" htmlFor="account-shares-limit-with">Shares credit limit with</label>
                        <AccountSelect
                          id="account-shares-limit-with"
                          groups={accountPickerGroups(limitTargets)}
                          value={formData.shares_limit_with_account_id}
                          disabled={linkedToEditing.length > 0}
                          onChange={(id) => {
                            const target = typeof id === 'number' ? id : undefined
                            setFormData({ ...formData, shares_limit_with_account_id: target, ...(target !== undefined ? { credit_limit: undefined } : {}) })
                          }}
                          label="Shares credit limit with"
                          labelledBy="account-shares-limit-with-label"
                          dataField="shares_limit_with_account_id"
                          leading={{ label: 'None' }}
                        />
                        {linkedToEditing.length > 0 && (
                          <p className="mt-1 text-xs text-muted" data-testid="account-form-shared-with">
                            Shared with {joinNames(linkedToEditing.map((a) => a.name))}. Change it on that card.
                          </p>
                        )}
                      </div>

                      <div>
                        <label className="label" htmlFor="account-form-due-day">Due date (day of month)</label>
                        <select
                          id="account-form-due-day"
                          value={formData.due_date || ''}
                          onChange={(e) => setFormData({ ...formData, due_date: parseInt(e.target.value) || undefined })}
                          className="select-field focus-ring"
                        >
                          <option value="">Select day</option>
                          {Array.from({ length: 31 }, (_, i) => (
                            <option key={i + 1} value={i + 1}>{i + 1}</option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="label" htmlFor="account-form-close-day">Statement closes (day of month)</label>
                        <select
                          id="account-form-close-day"
                          value={formData.billing_cycle_start || ''}
                          onChange={(e) => setFormData({ ...formData, billing_cycle_start: parseInt(e.target.value) || undefined })}
                          className="select-field focus-ring"
                        >
                          <option value="">Select day</option>
                          {Array.from({ length: 31 }, (_, i) => (
                            <option key={i + 1} value={i + 1}>{i + 1}</option>
                          ))}
                        </select>
                        <p className="mt-1 text-xs text-muted">
                          Charges up to this day form that month's statement.
                        </p>
                      </div>

                      <div>
                        <label className="label">Days until due date</label>
                        <input
                          type="number"
                          min={1}
                          max={90}
                          value={formData.days_until_due_date}
                          onChange={(e) => {
                            const value = parseInt(e.target.value, 10)
                            setFormData({
                              ...formData,
                              days_until_due_date: Number.isNaN(value) ? 21 : value,
                            })
                          }}
                          className="input-field focus-ring"
                          placeholder="21"
                        />
                        <p className="mt-1 text-xs text-muted">
                          {statementSummary ?? 'Default is 21 days after the statement date.'}
                        </p>
                      </div>

                      <div className="pt-2 border-t border-line">
                        <p className="text-sm font-medium text-body">Statement payment</p>
                        <p className="mt-1 text-xs text-muted">
                          Where the forecast expects this card's statement to be paid from.
                        </p>
                      </div>

                      <div>
                        <label className="label" id="account-form-paid-from-label" htmlFor="account-form-paid-from">Paid from</label>
                        <AccountSelect
                          id="account-form-paid-from"
                          groups={accountPickerGroups(fundingAccounts)}
                          value={formData.payment_account_id}
                          onChange={(id) => setFormData({ ...formData, payment_account_id: typeof id === 'number' ? id : undefined })}
                          label="Paid from"
                          labelledBy="account-form-paid-from-label"
                          dataField="payment_account_id"
                          leading={{ label: 'Not set' }}
                          stored={storedRoute('payment_account_id', fundingAccounts)}
                        />
                      </div>

                      <div>
                        <label className="label" id="account-form-overflow-to-label" htmlFor="account-form-overflow-to">Overflow to</label>
                        <AccountSelect
                          id="account-form-overflow-to"
                          groups={accountPickerGroups(overflowAccounts)}
                          value={formData.payment_overflow_account_id}
                          onChange={(id) => setFormData({ ...formData, payment_overflow_account_id: typeof id === 'number' ? id : undefined })}
                          disabled={!formData.payment_account_id}
                          label="Overflow to"
                          labelledBy="account-form-overflow-to-label"
                          dataField="payment_overflow_account_id"
                          leading={{ label: 'Not set' }}
                          stored={storedRoute('payment_overflow_account_id', overflowAccounts)}
                        />
                        <p className="mt-1 text-xs text-muted">
                          Used when "Paid from" can't cover the statement on its own.
                        </p>
                      </div>

                      {(!editingAccount || editingAccount.permissions.can_edit_settings) && (
                        <MinimumDueRuleFields
                          rule={ruleDraft}
                          presets={presets ?? []}
                          currency={formData.currency as CurrencyCode}
                          onChange={setRuleDraft}
                        />
                      )}
                    </div>
                  )}
                </div>
              )}

              {formData.account_type === 'loan' && (
                <fieldset className="space-y-4 p-4 border border-line">
                  <legend className="px-1 text-sm font-medium text-ink">Loan terms</legend>

                  <div>
                    <label className="label">Kind</label>
                    <select
                      value={formData.loan_kind ?? 'personal'}
                      onChange={(e) => {
                        const kind = e.target.value as LoanKind
                        setFormData({
                          ...formData,
                          loan_kind: kind,
                          loan_amortization: amortizationTouched
                            ? formData.loan_amortization
                            : defaultAmortization(kind),
                        })
                      }}
                      className="select-field focus-ring"
                    >
                      <option value="personal">Personal</option>
                      <option value="auto">Auto</option>
                      <option value="home">Home</option>
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="label">Annual rate (%)</label>
                      <input
                        type="number"
                        step="0.0001"
                        min={0}
                        max={100}
                        value={formData.loan_annual_rate ?? ''}
                        onChange={(e) => setFormData({ ...formData, loan_annual_rate: e.target.value === '' ? undefined : parseFloat(e.target.value) })}
                        className="input-field focus-ring"
                        placeholder="6.5"
                      />
                    </div>
                    <div>
                      <label className="label">Term (months)</label>
                      <input
                        type="number"
                        min={1}
                        max={600}
                        value={formData.loan_term_months ?? ''}
                        onChange={(e) => setFormData({ ...formData, loan_term_months: parseInt(e.target.value) || undefined })}
                        className="input-field focus-ring"
                        placeholder="60"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="label">Payment amount</label>
                    <div className="relative">
                      <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                        <span className="text-muted sm:text-sm">{formCurrencySymbol}</span>
                      </div>
                      <input
                        type="number"
                        step="0.01"
                        min={0}
                        value={formData.loan_payment_amount ?? ''}
                        onChange={(e) => setFormData({ ...formData, loan_payment_amount: parseFloat(e.target.value) || undefined })}
                        className="input-field pl-7 focus-ring"
                        placeholder="0.00"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="label">First payment date</label>
                    <input
                      type="date"
                      value={formData.loan_first_payment_date ?? ''}
                      onChange={(e) => setFormData({ ...formData, loan_first_payment_date: e.target.value || undefined })}
                      className="input-field focus-ring"
                    />
                  </div>

                  <div>
                    <label className="label">Amortization</label>
                    <select
                      value={formData.loan_amortization ?? defaultAmortization(formData.loan_kind ?? 'personal')}
                      onChange={(e) => {
                        setAmortizationTouched(true)
                        setFormData({ ...formData, loan_amortization: e.target.value as LoanAmortization })
                      }}
                      className="select-field focus-ring"
                    >
                      <option value="fixed">Fixed (the bank's schedule)</option>
                      <option value="reduce_term">Reduce term (extra principal shortens the loan)</option>
                    </select>
                  </div>

                  <div>
                    <label className="label">Payments already made</label>
                    <input
                      type="number"
                      min={0}
                      value={formData.loan_payments_made_offset ?? ''}
                      onChange={(e) => setFormData({ ...formData, loan_payments_made_offset: e.target.value === '' ? undefined : parseInt(e.target.value) })}
                      className="input-field focus-ring"
                      placeholder="0"
                    />
                    <p className="mt-1 text-xs text-muted">
                      Scheduled payments made before this loan was tracked here. Payments recorded here are counted on top.
                    </p>
                    {formData.loan_payments_made_offset === undefined &&
                      !!formData.loan_first_payment_date &&
                      formData.loan_first_payment_date < todayInput() && (
                        <p className="mt-1 text-xs text-warn">
                          The first payment date is in the past: with no payments already made, every due date
                          from then until today will show as overdue.
                        </p>
                      )}
                  </div>

                  <div>
                    <label className="label" id="account-loan-paid-from-label">Paid from</label>
                    <AccountSelect
                      groups={accountPickerGroups(loanFundingAccounts)}
                      value={formData.payment_account_id}
                      onChange={(id) => setFormData({ ...formData, payment_account_id: typeof id === 'number' ? id : undefined })}
                      label="Paid from"
                      labelledBy="account-loan-paid-from-label"
                      dataField="payment_account_id"
                      leading={{ label: 'Not set' }}
                      stored={storedRoute('payment_account_id', loanFundingAccounts)}
                    />
                    <p className="mt-1 text-xs text-muted">
                      The account each payment is expected to leave in the forecast, in the loan's currency.
                      Without it (or a payment amount) the loan adds no payable.
                    </p>
                  </div>
                </fieldset>
              )}

              {(!editingAccount || editingAccount.permissions.can_delete) && (
              <AccountStatusSwitch
                active={formData.is_active}
                onToggle={() => setFormData((prev) => ({ ...prev, is_active: !prev.is_active }))}
              />
              )}

              {saveError && (
                <p className="text-sm text-danger" role="alert" data-testid="account-save-error">
                  {saveError}
                </p>
              )}
              
              <div className="flex space-x-3 pt-6 border-t border-line">
                <Button
                  variant="primary"
                  type="submit"
                  className="flex-1 w-full sm:w-auto py-3 px-4 text-base"
                >
                  {editingAccount ? 'Update account' : 'Create account'}
                </Button>
                <Button
                  variant="quiet"
                  onClick={() => {
                    setIsCreateModalOpen(false)
                    setEditingAccount(null)
                    setFormData(blankForm(defaultCurrency))
                    setAmortizationTouched(false)
                    setRuleDraft(null)
                    setSaveError(null)
                  }}
                  className="flex-1 w-full sm:w-auto py-3 px-4 text-base"
                >
                  Cancel
                </Button>
              </div>
            </form>
            <div ref={formOverlayHost.hostRef} className="contents" data-overlay-host="" />
            </OverlayHostContext.Provider>
          </div>
          </div>
        </div>
      )}

      {closeDayStep && (
        <CloseDayDialog
          accountId={closeDayStep.account.id}
          newDay={closeDayStep.day}
          onApplied={() => closeDayApplied(closeDayStep)}
          onPlain={() => {
            setCloseDayStep(null)
            void saveAccount(closeDayStep.account)
          }}
          onCancel={() => setCloseDayStep(null)}
        />
      )}
    </div>
    </PageReads.Provider>
  )
}
