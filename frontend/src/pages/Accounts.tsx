import { Link, useNavigate } from '@tanstack/react-router'
import { useAddress } from '../hooks/useAddress'
import { useAfterAccountActive } from '../hooks/useAccountActive'
import { useAfterSaves, usePageReads } from '../hooks/useAfterSaves'
import { useGetAccountsQuery, useGetCardCreditsQuery, useGetHouseholdViewsQuery, useLazyGetAccountsQuery } from '../store/api'
import { useState, useEffect, useMemo, useCallback } from 'react'
import type { ReactNode } from 'react'
import { Account } from '../store/api'
import { accountListGroups, accountTotals, groupAccounts, manilaToday, hasCreditLimit } from '@tally-trace/shared'
import type { AccountListGroup, CardCredit } from '@tally-trace/shared'
import { AccountRow } from '../components/account/AccountRow'
import { CreditLine } from '../components/account/CreditLine'
import type { CreditFallback } from '../components/account/CreditLine'
import { NetWorthPanel } from '../components/account/NetWorthPanel'
import { WhoseAccounts } from '../components/WhoseAccounts'
import { AccountForm } from '../components/accountForm/AccountForm'
import { useLatestRef, useRequestGeneration } from '../hooks/useRequestGeneration'
import { useManilaDay } from '../hooks/useManilaDay'
import { useCurrency } from '../hooks/useCurrency'
import { useAuth } from '../contexts/AuthContext'
import { balanceWords } from '../utils/accountBalance'
import { amountClass } from '../utils/amount'
import { LoanLine, LoanNotices } from '../components/LoanPanel'
import { PageHeader } from '../components/PageHeader'
import { EmptyState } from '../components/EmptyState'
import { TagFilter } from '../components/TagFilter'
import { SharedWithMe } from '../components/SharedWithMe'
import { LoadFailed, Outline } from '../components/Kept'
import { useKept } from '../hooks/useKept'
import type { Kept } from '../hooks/useKept'
import { PageReads } from '../hooks/useFirstRead'
import { currentSessionGeneration } from '../store/baseQuery'
import { recall, refuse, remember, viewKey } from '../store/visitCache'
import { limitEntries } from '../utils/sharedLimitGroups'
import { isAccountActive } from '../utils/accountActive'
import { apiErrorStatus } from '../utils/apiError'
import { Button } from '../components/Button'
import { readAccounts } from '../addresses/accounts'

/**
 * `GET /cards/credit` serves a row: an active card with a limit the caller manages. Mirrors
 * the backend's `card_credit.managed_card_ids`.
 */
const servesCredit = (account: Account): boolean =>
  account.account_type === 'credit' &&
  account.is_active === true &&
  hasCreditLimit(account) &&
  account.permissions.can_edit_settings

/**
 * A card's row. A card that uses another card's limit names the holder and has no limit of its own; its bar reads the
 * shared limit the API sends. `creditPhase` is the card credits query's phase: a card it serves holds the figures' place
 * while it is pending and says so when it fails.
 */
function CardRow({ account, credit, creditPhase, holderName }: {
  account: Account
  credit?: CardCredit
  creditPhase: Kept<unknown>['phase']
  /** The card whose limit this one uses, by name; null when it uses none, or the name is not known. */
  holderName: string | null
}) {
  const managed = servesCredit(account)
  const fallback: CreditFallback =
    managed && creditPhase === 'error' ? 'error' : credit ? null : managed && creditPhase === 'pending' ? 'pending' : null
  const linked = account.shares_limit_with_account_id != null
  const limit = linked ? null : account.credit_limit ?? null
  // A card the caller manages keeps the figures' place when the reply has none for it, so the row doesn't move.
  const hasPlace = managed || limit !== null
  return (
    <AccountRow
      account={account}
      limit={linked && holderName && <UsesLimit id={account.id} holder={holderName} />}
      figures={hasPlace && <CreditLine id={account.id} credit={credit} limit={limit} currency={account.currency} fallback={fallback} />}
    />
  )
}

function UsesLimit({ id, holder }: { id: number; holder: string }) {
  return <p className="text-sm text-body" data-testid={`account-shares-limit-${id}`}>Uses {holder}&apos;s limit</p>
}

/** A loan's row. Someone who may not see its payments has the balance alone. */
function LoanRow({ account }: { account: Account }) {
  return (
    <AccountRow
      account={account}
      figures={account.permissions.can_view_details && <LoanLine account={account} />}
    />
  )
}

/**
 * The credit cards that share one limit, outlined together under "Shared limit · <holder>": the shared figures from the
 * holder's credit (the API serves every card in the group the same pooled figures), then the holder's and its members'
 * rows, without a limit of their own. While the credit loads, or when it failed, the header says so once, under the
 * holder's id. When the API serves no figures for the group (the caller cannot manage every card in it), the header says
 * "Credit details unavailable". Either way it keeps the holder's limit when the account list shows it.
 */
function SharedLimitGroup({ holder, members, credit, creditPhase }: {
  holder: Account
  members: Account[]
  credit?: CardCredit
  creditPhase: Kept<unknown>['phase']
}) {
  const fallback: CreditFallback = creditPhase !== 'ready' ? creditPhase : credit ? null : 'unavailable'
  const limit = fallback === null && credit ? credit.limit : holder.credit_limit ?? null
  const headingId = `shared-limit-heading-${holder.id}`
  return (
    <div className="rounded border border-line" role="group" aria-labelledby={headingId} data-testid={`shared-limit-group-${holder.id}`}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-line px-4 py-3 md:px-5">
        <h3 id={headingId} className="min-w-0 text-sm font-semibold wrap-anywhere text-ink" data-testid="shared-limit-heading">
          Shared limit · {holder.name}
        </h3>
        <div className="w-full md:w-72">
          <CreditLine id={holder.id} credit={credit} limit={limit} currency={holder.currency} fallback={fallback} whole />
        </div>
      </div>
      <ul className="divide-y divide-line">
        {[holder, ...members].map((account) => (
          <AccountRow
            key={account.id}
            account={account}
            limit={
              account.id === holder.id ? (
                <p className="text-sm text-body" data-testid={`account-holds-limit-${account.id}`}>Holds the limit</p>
              ) : (
                <UsesLimit id={account.id} holder={holder.name} />
              )
            }
          />
        ))}
      </ul>
    </div>
  )
}

/** A group's sum at the right end of its title: one for each currency, in the words of its accounts. */
function GroupSum({ group, accounts }: { group: AccountListGroup; accounts: readonly Account[] }) {
  const { currencyCode } = useCurrency()
  return (
    <p className="tnum ml-auto flex flex-wrap justify-end gap-x-4 text-sm text-muted">
      {accountTotals(accounts, currencyCode).map(({ currency, net }) => {
        const { label, text, negative } = balanceWords({ account_type: group === 'owed' ? 'credit' : 'checking', balance: net, currency: currency })
        return (
          <span key={currency} className={negative ? amountClass('negative') : undefined} data-testid="accounts-group-sum" data-currency={currency}>
            {label === 'Balance' ? text : `${label} ${text}`}
          </span>
        )
      })}
    </p>
  )
}

/** A panel of the list: its title, what stands at the right end of that line, and the rows. */
function GroupPanel({ group, title, end, children }: { group: AccountListGroup; title: string; end: ReactNode; children?: ReactNode }) {
  return (
    <section className="card" data-testid={`accounts-group-${group}`}>
      <div className="flex min-h-13 flex-wrap items-center justify-between gap-x-4 px-4 py-2 md:px-5">
        <h2 className="text-lg font-semibold text-ink">{title}</h2>
        {end}
      </div>
      {children && <div className="border-t border-line">{children}</div>}
    </section>
  )
}

function ManageSharing() {
  return (
    <Link
      to="/settings"
      hash="household-sharing"
      className="tap-target focus-ring inline-flex items-center text-sm text-muted underline underline-offset-2 hover:text-ink"
      data-testid="household-manage-link"
    >
      Manage household sharing
    </Link>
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
  const [isAdding, setIsAdding] = useState(false)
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
  // All accounts in one request (the API maximum): the groups are built from the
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
  // shows an alert with Try again.
  const [failedKey, setFailedKey] = useState<string | null>(null)
  const loadError = failedKey === listKey
  // The list above is narrowed by the tag filter, but payment routing can pick any account.
  const householdViewsQuery = useGetHouseholdViewsQuery(undefined, { skip: !isAuthenticated })
  const householdViewsView = useKept(viewKey('household/views'), householdViewsQuery)
  const householdViews = householdViewsView.data
  // The first paint waits for the views, so the Shared group arrives with the list. Only the first settle counts: a
  // later read of them is no reason to take the list away.
  const householdPhase = householdViewsView.phase
  const [householdSettled, setHouseholdSettled] = useState(false)
  if (!householdSettled && householdPhase !== 'pending') setHouseholdSettled(true)
  const hasHouseholdViews = (householdViews?.length ?? 0) > 0
  // Nothing to show yet: the first load of this view, held for the Household views so the Shared group arrives
  // with the list.
  const listPending = !householdSettled || (!list && !loadError)
  // The same coverage as the list itself (the API maximum), so a holder's name and a card's permissions are found
  // whatever the tag filter hides.
  const allAccountsQuery = useGetAccountsQuery(
    { limit, manilaDay: today },
    { skip: !isAuthenticated || selectedTag === undefined, refetchOnMountOrArgChange: true },
  )
  const allAccountsView = useKept(viewKey('accounts', { limit }), allAccountsQuery)
  const allAccountsData = allAccountsView.data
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

  // What net worth adds up: the list without a tag. With one that is the second read, or the page's own list from before
  // the tag was chosen when that is newer.
  const wholeList = (() => {
    if (selectedTag === undefined) return listPending ? undefined : list
    if (allAccountsView.refused) return undefined
    const before = recall<AccountList>(viewKey('accounts/page', { limit, tag: null, day: today }))
    return before && before.at > (allAccountsQuery.fulfilledTimeStamp ?? 0) ? before : allAccountsData
  })()
  const wholeActive = useMemo(() => wholeList?.items.filter(isAccountActive), [wholeList])
  // Without a tag the page's own message says it, once.
  const wholeFailed = selectedTag !== undefined && !wholeList && (allAccountsView.failed || allAccountsView.refused)
  // An account past what the page reads would be missing from the sums. A list that failed has none.
  const showNetWorth = wholeList ? wholeList.total <= wholeList.items.length : selectedTag !== undefined || listPending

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
  useAfterAccountActive((save) => void loadAccounts(save))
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

  // Groups in fixed order; the sort above holds inside each type. Inactive accounts leave their groups for the closed
  // list below them (STU-895), so counts and sums cover active accounts only. Both come from the tag-filtered `accounts`.
  const activeAccounts = useMemo(() => orderedAccounts.filter(isAccountActive), [orderedAccounts])
  const inactiveAccounts = useMemo(
    () => groupAccounts(orderedAccounts.filter((a) => !isAccountActive(a))).flatMap((s) => s.groups.flatMap((g) => g.accounts)),
    [orderedAccounts],
  )
  const [inactiveOpen, setInactiveOpen] = useState(false)
  const groups = useMemo(() => accountListGroups(activeAccounts), [activeAccounts])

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

  const renderRow = (account: Account) => {
    if (account.account_type === 'loan') return <LoanRow key={account.id} account={account} />
    if (account.account_type !== 'credit') return <AccountRow key={account.id} account={account} />
    return <CardRow key={account.id} account={account} credit={usableCredit(account)} creditPhase={creditPhase} holderName={limitHolderName(account)} />
  }
  // Cards that share a limit sit together where the holder sorts; a group's count counts cards.
  const renderRows = (inGroup: Account[]) => (
    <ul className="divide-y divide-line">
      {limitEntries(inGroup).map((entry) =>
        entry.kind === 'group' ? (
          <li key={`group-${entry.holder.id}`} className="p-3 md:px-5">
            <SharedLimitGroup holder={entry.holder} members={entry.members} credit={usableCredit(entry.holder, entry.members)} creditPhase={creditPhase} />
          </li>
        ) : (
          renderRow(entry.account)
        ),
      )}
    </ul>
  )

  const hasShared = groups.some(({ group }) => group === 'shared')
  const showEmptyShared = !hasShared && hasHouseholdViews && (activeAccounts.length > 0 || inactiveAccounts.length === 0)

  return (
    <PageReads.Provider value={pageReads}>
    <div className="page">
      <PageHeader title="Accounts" stackOnPhone>
        <WhoseAccounts value="mine" />
        <Button variant="primary" onClick={() => setIsAdding(true)}>Add account</Button>
      </PageHeader>

      <TagFilter value={selectedTag} onChange={setSelectedTag} />

      {showNetWorth && (
        <NetWorthPanel
          accounts={wholeActive}
          tagged={selectedTag !== undefined}
          failure={
            wholeFailed && (
              <LoadFailed message="Could not load accounts." onRetry={allAccountsView.retry} retrying={allAccountsView.retrying} stays testId="net-worth-failed" />
            )
          }
        />
      )}

      {/* Accounts List: stays mounted while a reload runs. */}
      <div className="space-y-6" data-testid="accounts-region" aria-busy={isReloading || listPending}>
      {listPending ? (
        <Outline label="Loading accounts" rows={5} testId="accounts-outline" />
      ) : (
      <>
      <LoanNotices
        loans={[...activeAccounts, ...(inactiveOpen ? inactiveAccounts : [])].filter((a) => a.account_type === 'loan')}
        of={[creditsView, householdViewsView, ...(selectedTag === undefined ? [] : [{ ...allAccountsView, data: wholeList }])]}
      />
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
        <LoadFailed message="Could not load accounts." onRetry={() => void loadAccounts()} retrying={isReloading} stays testId="accounts-load-error" />
      )}
      {orderedAccounts.length === 0 ? (
        loadError ? null : selectedTag === undefined ? (
          <EmptyState
            message="No accounts yet. Start by adding your first account."
            action={{ label: 'Add your first account', onClick: () => setIsAdding(true) }}
          />
        ) : (
          // A filter result, not an empty list: it stays as it was.
          <div className="card p-6 text-center text-muted">No accounts have this tag.</div>
        )
      ) : null}

      {groups.map(({ group, label, accounts: inGroup }) => (
        <GroupPanel
          key={group}
          group={group}
          title={`${label} (${inGroup.length})`}
          end={group === 'shared' ? hasHouseholdViews && <ManageSharing /> : <GroupSum group={group} accounts={inGroup} />}
        >
          {renderRows(inGroup)}
        </GroupPanel>
      ))}

      {/* Kept outside the empty state, so the link stays in reach with no accounts. */}
      {showEmptyShared && (
        <GroupPanel group="shared" title="Shared" end={<ManageSharing />}>
          {activeAccounts.length > 0 && <p className="px-4 py-3 text-sm text-muted md:px-5">No shared accounts.</p>}
        </GroupPanel>
      )}

      {/* Every account inactive: no group shows, but the link stays in reach. */}
      {!hasShared && !showEmptyShared && hasHouseholdViews && <ManageSharing />}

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
            <ul id="accounts-inactive-list" className="card divide-y divide-line" data-testid="accounts-inactive-list">
              {inactiveAccounts.map(renderRow)}
            </ul>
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

      {isAdding && (
        <AccountForm
          account={null}
          accounts={routingAccounts}
          onClose={() => setIsAdding(false)}
          onSaved={() => loadAccountsRef.current()}
        />
      )}
    </div>
    </PageReads.Provider>
  )
}
