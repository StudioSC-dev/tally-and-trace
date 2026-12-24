import { Link, useNavigate } from '@tanstack/react-router'
import { useAddress } from '../hooks/useAddress'
import { useAfterSaves, usePageReads } from '../hooks/useAfterSaves'
import { useGetAccountsQuery, useGetCardCreditsQuery, useGetHouseholdViewsQuery, useLazyGetAccountsQuery, useUpdateAccountMutation, useDeleteAccountMutation } from '../store/api'
import { useState, useEffect, useId, useMemo, useCallback, useRef } from 'react'
import { Account } from '../store/api'
import { groupAccounts, manilaToday, hasCreditLimit, joinNames } from '@tally-trace/shared'
import type { CardCredit, QueryPhase } from '@tally-trace/shared'
import { AccountForm } from '../components/accountForm/AccountForm'
import { Dialog } from '../components/Dialog'
import { useLatestRef, useRequestGeneration } from '../hooks/useRequestGeneration'
import { useManilaDay } from '../hooks/useManilaDay'
import { useAuth } from '../contexts/AuthContext'
import { formatCurrency, CurrencyCode } from '../utils/currency'
import { balanceClass, formatBalance } from '../utils/amount'
import { LoanActions, LoanDueDates, LoanFailure, LoanFigures, LoanSettlement, LoanSummary } from '../components/LoanPanel'
import { TagChips } from '../components/TagChips'
import { PageHeader } from '../components/PageHeader'
import { EmptyState } from '../components/EmptyState'
import { TagFilter } from '../components/TagFilter'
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
import { isAccountActive } from '../utils/accountActive'
import { apiErrorMessage, apiErrorStatus } from '../utils/apiError'
import { useConfirm } from '../hooks/useConfirm'
import { AccountStatusSwitch } from '../components/AccountStatusSwitch'
import { Button, buttonClass } from '../components/Button'
import { Icon } from '../components/Icon'
import { AccountNetworkMark } from '../components/cardNetwork/CardNetworkMark'
import { AccountMark } from '../components/bankLogo/BankMark'
import { readAccounts } from '../addresses/accounts'

/** Marks a spending wallet: its balance is shown but not counted in available cash. */
function NotCountedTag() {
  return (
    <span
      className="inline-flex items-center gap-1 rounded border border-line px-2 py-1 text-xs text-muted"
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
      className="space-y-3 rounded border border-line p-3 sm:p-4"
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

/** One view of the account list, as it was answered. */
interface AccountList {
  key: string
  items: Account[]
  total: number
  at: number
}

export function AccountsPage() {
  const { isAuthenticated, isLoading: authLoading } = useAuth()
  const navigate = useNavigate()
  /** The open form: the account it edits, or `new`. */
  const [form, setForm] = useState<Account | 'new' | null>(null)
  const [isActionModalOpen, setIsActionModalOpen] = useState(false)
  const actionsTitleId = useId()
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
  const [shareAccount, setShareAccount] = useState<Account | null>(null)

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

  const [triggerAccounts] = useLazyGetAccountsQuery()
  const beginAccountsRequest = useRequestGeneration()
  const readPage = usePageReads()
  const [updateAccount] = useUpdateAccountMutation()
  const [deleteAccount] = useDeleteAccountMutation()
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
  const loadAccounts = useCallback(
    async (save?: number) => {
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

        const result = await readPage((afterSave) => triggerAccounts({ ...params, afterSave }).unwrap(), save)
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
    [triggerAccounts, readPage, beginAccountsRequest, isAuthenticated, selectedTag]
  )
  const loadAccountsRef = useLatestRef(loadAccounts)
  useAfterSaves((save) => void loadAccounts(save))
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
    setForm(account)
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
          onClick={() => setForm('new')}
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
            action={{ label: 'Add your first account', onClick: () => setForm('new') }}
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
            className="tap-target focus-ring inline-flex items-center gap-1.5 text-sm text-body hover:text-ink"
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
        <Dialog onClose={dismissActionModal} closesOutside aria-labelledby={actionsTitleId} width="max-w-2xl" className="p-6">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 flex-1">
                {/* The bank logo (or the cash mark) left of the name, a card's network logo at the line's right edge. */}
                <div className="flex min-w-0 items-center gap-2" data-account-name-line>
                  <AccountMark account={actionAccount} />
                  <h2 id={actionsTitleId} className="min-w-0 break-words text-xl font-semibold text-ink">{actionAccount.name}</h2>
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
                className="tap-target text-muted hover:text-body transition-colors duration-200"
                aria-label="Close account actions modal"
              >
                <Icon name="close" />
              </button>
            </div>

            <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="rounded border border-line bg-surface/50 p-4">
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
                <div className="rounded border border-line bg-surface/50 p-4">
                  <h3 className="text-sm font-semibold text-body">Status</h3>
                  <p className="mt-2 text-sm text-muted" data-testid="account-statement-line">{statementLine(actionAccount)}</p>
                </div>
              )}
            </div>

            {actionAccount.my_role === 'tag_viewer' && (
              <p className="mt-6 rounded border border-line bg-sunken p-3 text-sm text-body" data-testid="tag-viewer-note">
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
        </Dialog>
      )}

      {form && (
        <AccountForm
          account={form === 'new' ? null : form}
          accounts={routingAccounts}
          onClose={() => setForm(null)}
          onSaved={() => loadAccountsRef.current()}
        />
      )}
    </div>
    </PageReads.Provider>
  )
}
