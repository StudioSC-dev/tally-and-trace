import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  KIND_LABELS,
  KIND_ORDER,
  RECURRING_PAGE_SIZE,
  accountPickerGroups,
  clampRecurringPage,
  groupByKind,
  hasCreditLimit,
  hasRecurringFilter,
  isArchivedEntry,
  isLimited,
  matchesRecurringSearch,
  recurringAccountOptions,
  recurringPageSlice,
  splitArchived,
  viewRecurringEntries,
} from '@tally-trace/shared'
import type { Account, BudgetEntry, CardCredit, KindGroup, KindGroupKey, PickerGroup, RecurringSortKey, RecurringStatusFilter } from '@tally-trace/shared'
import type { AllocationsSearch } from '../../addresses/allocations'
import { AccountSelect } from '../AccountSelect'
import { KindCreditLines } from '../AllocationsCredit'
import type { KindCreditState } from '../AllocationsCredit'
import { Button } from '../Button'
import { SkeletonRows } from '../Loading'
import { Pager } from '../Pager'
import { FAILED_NOTE, PanelMessage } from '../PanelMessage'
import { useTagFilter } from '../tagFilterParts'
import { DueRow } from '../due/DueRow'
import { useDueActions } from '../due/useDueActions'
import type { DueEntryActions } from '../due/useDueActions'
import { FIRST_PAGES, onlyDeletes, recurringItem, recurringKey } from './recurringItem'
import type { GroupState, GroupStates, RecurringLookups, RecurringPlace } from './recurringItem'

const SORTS: ReadonlyArray<[RecurringSortKey, string]> = [['due', 'Next due'], ['amount', 'Largest first'], ['name', 'Name']]
const STATUSES: ReadonlyArray<[RecurringStatusFilter, string]> = [['all', 'All statuses'], ['active', 'Active'], ['paused', 'Paused']]

interface Group {
  key: KindGroupKey
  state: GroupState
  /** Its entries under the search and the tag alone: what the credit lines are about. */
  found: BudgetEntry[]
  live: BudgetEntry[]
  page: number
  archived: BudgetEntry[]
  archivedPage: number
}

/** The available credit of the cards behind the entries, and how its own read went. */
export interface RecurringCredit {
  byCard: ReadonlyMap<number, CardCredit>
  loaded: boolean
  failed: boolean
  retry: () => void
}

interface Props {
  place: RecurringPlace
  setPlace: (next: (prev: RecurringPlace) => RecurringPlace) => void
  /** Every entry under the tag, or undefined while the first read is out or after it failed. */
  entries: readonly BudgetEntry[] | undefined
  failed: boolean
  /** Reads them again; settles with the read. */
  onRetry: () => Promise<void>
  choices: AllocationsSearch
  choose: (patch: Partial<AllocationsSearch>) => void
  /** The person's accounts, and those the entries' transfers go into. */
  accountsById: ReadonlyMap<number, Account>
  accountsLoaded: boolean
  /** Those accounts have loaded or failed. A transfer's group depends on the account it goes into, so the groups wait. */
  accountsSettled: boolean
  look: RecurringLookups
  credit: RecurringCredit
  entryActions: DueEntryActions
  onDelete: (entry: BudgetEntry) => void
  /** An entry was recorded or changed from a row. */
  onChanged: () => void
  /** Opens the form for a new entry; undefined for someone who can add none. */
  onAdd: (() => void) | undefined
}

const ownEntries = (entries: readonly BudgetEntry[]) => entries.filter((entry): entry is Exclude<BudgetEntry, { view: 'limited' }> => !isLimited(entry))

/** Whether the search finds the entry, by its name, amount, category or either of its accounts. */
function finds(entry: BudgetEntry, query: string, { accountOf, categoryOf }: RecurringLookups): boolean {
  if (isLimited(entry)) {
    return (
      matchesRecurringSearch(entry, query, { accountName: entry.account?.name, categoryName: entry.category_name }) ||
      matchesRecurringSearch(entry, query, { accountName: entry.counterpart?.name })
    )
  }
  const categoryName = entry.view === 'shared_full' ? entry.category_name : entry.category_id ? categoryOf(entry.category_id) : undefined
  return (
    matchesRecurringSearch(entry, query, { accountName: entry.account_id ? accountOf(entry.account_id)?.name : undefined, categoryName }) ||
    matchesRecurringSearch(entry, query, { accountName: entry.transfer_to_account_id ? accountOf(entry.transfer_to_account_id)?.name : undefined })
  )
}

/**
 * All recurring entries as one list (STU-993): one search, sort, status and account over five groups by kind, each with
 * its count, its pages and its archive. Its rows are the due list's, with the entry's next date.
 */
export function RecurringList({ place, setPlace, entries, failed, onRetry, choices, choose, accountsById, accountsLoaded, accountsSettled, look, credit, entryActions, onDelete, onChanged, onAdd }: Props) {
  const titleId = useId()
  const accountLabelId = useId()
  const { sort, groups: groupStates } = place
  const setGroupStates = useCallback((next: (prev: GroupStates) => GroupStates) => setPlace((prev) => {
    const groups = next(prev.groups)
    return groups === prev.groups ? prev : { ...prev, groups }
  }), [setPlace])
  const [retrying, setRetrying] = useState(false)

  const patchGroup = useCallback(
    (key: KindGroupKey, patch: Partial<GroupState>) => setGroupStates((prev) => ({ ...prev, [key]: { ...(prev[key] ?? FIRST_PAGES), ...patch } })),
    [setGroupStates],
  )
  // Another search, tag or filter is another list: every group starts again at its first page. An open archive stays open.
  const narrow = useCallback(
    (patch: Partial<AllocationsSearch>) => {
      choose(patch)
      setGroupStates((prev) => {
        const next: GroupStates = {}
        for (const key of KIND_ORDER) {
          const state = prev[key]
          if (state) next[key] = { ...state, page: 1, archivedPage: 1 }
        }
        return next
      })
    },
    [choose, setGroupStates],
  )

  const heading = useRef<HTMLHeadingElement>(null)
  const tagFilter = useTagFilter(choices.tag, (tag) => narrow({ tag }), heading)

  const search = choices.q ?? ''
  const status: RecurringStatusFilter = choices.status ?? 'all'
  const accountNames = useMemo(() => new Map([...accountsById].map(([id, account]) => [id, account.name])), [accountsById])
  const accountOptions = useMemo(() => recurringAccountOptions(entries ?? [], accountNames), [entries, accountNames])
  // An account in the address that neither the person's accounts nor the entries hold is no filter.
  const asked = choices.account ?? null
  const accountId = asked !== null && entries !== undefined && accountsLoaded && !accountsById.has(asked) && !accountOptions.some((option) => option.id === asked) ? null : asked

  // An account the person has shows its logo and bank under its type; any other, such as a counterpart's, is a name after them.
  const accountGroups = useMemo<PickerGroup[]>(() => {
    const options = accountId === null || accountOptions.some((option) => option.id === accountId) ? accountOptions : [...accountOptions, { id: accountId, name: accountNames.get(accountId) ?? `Account ${accountId}` }]
    const others = options.filter((option) => !accountsById.has(option.id))
    return [
      ...accountPickerGroups(options.flatMap((option) => accountsById.get(option.id) ?? [])),
      ...(others.length > 0 ? [{ key: 'unresolved', label: 'Other accounts', options: others.map((option) => ({ id: option.id, label: option.name })) }] : []),
    ]
  }, [accountOptions, accountId, accountNames, accountsById])

  const groups = useMemo<Group[]>(() => {
    const found = (entries ?? []).filter((entry) => finds(entry, search, look))
    const view = { sort, status, accountId }
    return groupByKind(found, (id) => accountsById.get(id)?.account_type).flatMap((group: KindGroup) => {
      const state = groupStates[group.key] ?? FIRST_PAGES
      const split = splitArchived(group.entries)
      const live = viewRecurringEntries(split.live, view)
      const archived = viewRecurringEntries(split.archived, view)
      if (live.length === 0 && archived.length === 0) return []
      return [{ key: group.key, state, found: group.entries, live, page: clampRecurringPage(state.page, live.length), archived, archivedPage: clampRecurringPage(state.archivedPage, archived.length) }]
    })
  }, [entries, search, sort, status, accountId, look, accountsById, groupStates])

  // After a reload that leaves fewer pages (a delete, a pause), the page held moves to the last one that exists.
  useEffect(() => {
    setGroupStates((prev) => {
      let next = prev
      for (const { key, page, archivedPage } of groups) {
        const held = prev[key]
        if (held && (held.page !== page || held.archivedPage !== archivedPage)) next = { ...next, [key]: { ...held, page, archivedPage } }
      }
      return next
    })
  }, [groups, setGroupStates])

  const actions = useDueActions({
    waits: () => false,
    // What the due list above is paying for the same entry is said there, not here.
    stateOf: () => ({ phase: 'ready' }),
    itemOf: (key) => {
      const entry = entries?.find((of) => recurringKey(of) === key)
      return entry && recurringItem(entry, look)
    },
    entryDueOf: () => undefined,
    paysInForm: true,
    cardDueOf: () => ({ marker: null }),
    onChanged,
    onPost: () => undefined,
    openTransaction: () => null,
    transactionOpens: () => false,
    postDue: { run: () => Promise.resolve(), busy: false },
    entryActions,
  })

  const rows = (shown: readonly BudgetEntry[]) => (
    <ul className="divide-y divide-line">
      {shown.map((entry) => (
        <DueRow key={entry.id} item={recurringItem(entry, look)} actions={actions} paused={!isLimited(entry) && !entry.is_active} archived={isArchivedEntry(entry)}>
          {onlyDeletes(entry) && (
            <Button variant="quiet" className="-ml-3 px-3 py-1 text-sm text-danger" onClick={() => onDelete(entry)} data-testid="entry-delete">
              Delete recurring entry
            </Button>
          )}
        </DueRow>
      ))}
    </ul>
  )

  // Placeholders show only for a card the person manages; a figure comes only from the server's answer.
  const managesCredit = (id: number | undefined): boolean => {
    const account = id === undefined ? undefined : accountsById.get(id)
    return account !== undefined && account.account_type === 'credit' && account.permissions.can_edit_settings && hasCreditLimit(account)
  }
  /** The credit left on the cards of a group's active entries, whatever the filters show of them. */
  const creditOf = ({ key, found }: Group) => {
    if (key !== 'bills' && key !== 'subscriptions') return null
    const active = ownEntries(found).filter((entry) => entry.is_active)
    const cardIds = [...new Set(active.flatMap(({ account_id: id }) => (id !== undefined && credit.byCard.has(id) && accountsById.has(id) ? [id] : [])))].sort(
      (a, b) => (accountsById.get(a)?.name ?? '').localeCompare(accountsById.get(b)?.name ?? '') || a - b,
    )
    let state: KindCreditState = 'hidden'
    if (credit.loaded) {
      if (cardIds.length > 0) state = credit.failed ? 'ready-error' : 'ready'
    } else if (active.some((entry) => managesCredit(entry.account_id))) {
      state = credit.failed ? 'error' : 'loading'
    }
    if (state === 'hidden') return null
    return (
      <div className="border-b border-line px-3 py-2 md:px-4">
        <KindCreditLines cardIds={cardIds} accountsById={accountsById} creditByCard={credit.byCard} state={state} onRetry={credit.retry} />
      </div>
    )
  }

  const pager = (total: number, page: number, label: string, testId: string, onPage: (page: number) => void) =>
    total > RECURRING_PAGE_SIZE && (
      <div className="border-t border-line px-3 py-3 md:px-4">
        <Pager total={total} page={page} pageSize={RECURRING_PAGE_SIZE} onPage={onPage} label={label} testId={testId} />
      </div>
    )

  const renderGroup = (group: Group) => {
    const { key, state, live, page, archived, archivedPage } = group
    const label = KIND_LABELS[key]
    return (
      <section key={key} className="border-t border-line" data-testid={`kind-section-${key}`} aria-labelledby={`${titleId}-${key}`}>
        <h3 id={`${titleId}-${key}`} className="flex justify-between gap-3 border-b border-line bg-sunken px-3 py-1.5 text-sm font-medium text-body md:px-4">
          <span>{label}</span>
          <span data-testid={`${key}-count`}>{live.length}</span>
        </h3>
        {creditOf(group)}
        {live.length > 0 ? rows(recurringPageSlice(live, page)) : <p className="px-3 py-3 text-sm text-body md:px-4" data-testid={`${key}-all-archived`}>Every entry here is archived.</p>}
        {pager(live.length, page, `${label} pages`, `${key}-pager`, (next) => patchGroup(key, { page: next }))}
        {archived.length > 0 && (
          <div className="border-t border-line" data-testid={`${key}-archived`}>
            <button
              type="button"
              className="tap-target focus-ring inline-flex items-center gap-1.5 px-3 py-2 text-sm text-body hover:text-ink md:px-4"
              aria-expanded={state.archivedOpen}
              aria-controls={state.archivedOpen ? `${key}-archived-list` : undefined}
              data-testid={`${key}-archived-toggle`}
              onClick={() => patchGroup(key, { archivedOpen: !state.archivedOpen })}
            >
              <span aria-hidden="true">{state.archivedOpen ? '\u25BE' : '\u25B8'}</span>
              Archived ({archived.length})
            </button>
            {state.archivedOpen && (
              <div id={`${key}-archived-list`} className="border-t border-line" data-testid={`${key}-archived-list`}>
                {rows(recurringPageSlice(archived, archivedPage))}
                {pager(archived.length, archivedPage, `Archived ${label} pages`, `${key}-archived-pager`, (next) => patchGroup(key, { archivedPage: next }))}
              </div>
            )}
          </div>
        )}
      </section>
    )
  }

  const retry = async () => {
    setRetrying(true)
    try {
      await onRetry()
    } finally {
      setRetrying(false)
    }
  }
  const filtered = search.trim() !== '' || hasRecurringFilter({ status, accountId })

  const body = () => {
    if (entries === undefined && failed) {
      return (
        <div className="border-t border-line">
          <PanelMessage
            failed
            icon="warning"
            title="Couldn't load your recurring entries"
            note={FAILED_NOTE}
            action={{ label: 'Try again', variant: 'secondary', onClick: () => void retry(), pending: retrying, testId: 'recurring-retry' }}
            testId="recurring-load-error"
          />
        </div>
      )
    }
    if (entries === undefined || !accountsSettled) {
      return (
        <div className="border-t border-line p-4" aria-busy="true" data-testid="recurring-pending">
          <span role="status" className="sr-only">Loading recurring entries</span>
          <SkeletonRows rows={5} />
        </div>
      )
    }
    if (groups.length > 0) return groups.map(renderGroup)
    return (
      <div className="border-t border-line">
        {filtered || (choices.tag !== undefined) ? (
          <PanelMessage
            icon="search"
            title="No match"
            note={filtered ? 'No recurring entry fits these filters.' : 'No recurring entry has this tag.'}
            action={filtered ? { label: 'Clear filters', variant: 'secondary', onClick: () => narrow({ q: undefined, status: undefined, account: undefined }), testId: 'recurring-clear-filters' } : undefined}
            testId="recurring-no-match"
          />
        ) : (
          <PanelMessage icon="receipt" title="No bills yet" note="Add rent, pay and subscriptions to see what's coming." action={onAdd && { label: 'Add a recurring entry', onClick: onAdd }} testId="recurring-empty" />
        )}
      </div>
    )
  }

  return (
    <section className="card" aria-labelledby={titleId} data-testid="recurring-list">
      <h2 id={titleId} ref={heading} tabIndex={-1} className="px-3 py-3 text-lg font-semibold text-ink focus:outline-hidden md:px-4">All recurring entries</h2>
      <div className="grid grid-cols-2 items-center gap-x-3 gap-y-2 border-t border-line px-3 py-3 md:flex md:flex-wrap md:px-4" data-testid="recurring-toolbar">
        <div className="col-span-2 min-w-0 md:flex-1 md:basis-52">
          <label htmlFor="recurring-search" className="sr-only">Search recurring entries</label>
          <input
            id="recurring-search"
            type="search"
            value={search}
            onChange={(event) => narrow({ q: event.target.value === '' ? undefined : event.target.value })}
            placeholder="Search by name, account, category or amount"
            autoComplete="off"
            className="input-field focus-ring !h-11"
            data-testid="recurring-search"
          />
        </div>
        {tagFilter.button}
        <select aria-label="Sort recurring entries" value={sort} onChange={(event) => {
          const picked = event.target.value as RecurringSortKey
          setPlace((prev) => ({ ...prev, sort: picked }))
        }} className="select-field focus-ring min-w-0 md:!w-36" data-testid="recurring-sort">
          {SORTS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <select
          aria-label="Status"
          value={status}
          onChange={(event) => {
            const picked = event.target.value as RecurringStatusFilter
            narrow({ status: picked === 'all' ? undefined : picked })
          }}
          className="select-field focus-ring min-w-0 md:!w-36"
          data-testid="recurring-status"
        >
          {STATUSES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <div className="min-w-0 md:w-52">
          <span id={accountLabelId} className="sr-only">Account of the recurring entries</span>
          <AccountSelect
            groups={accountGroups}
            value={accountId ?? undefined}
            onChange={(id) => narrow({ account: typeof id === 'number' ? id : undefined })}
            label="Account of the recurring entries"
            labelledBy={accountLabelId}
            testId="recurring-account"
            leading={{ label: 'All accounts' }}
          />
        </div>
      </div>
      {tagFilter.chip && <div className="px-3 pb-3 md:px-4">{tagFilter.chip}</div>}
      {entries !== undefined && failed && (
        <div className="flex flex-wrap items-center gap-3 border-t border-line px-3 py-3 md:px-4" role="alert" data-testid="recurring-load-error">
          <p className="text-sm text-danger">Couldn&apos;t load your recurring entries. These are the last ones.</p>
          <Button variant="secondary" onClick={() => void retry()} pending={retrying} pendingLabel="Loading…" data-testid="recurring-retry">Try again</Button>
        </div>
      )}
      {body()}
      {actions.dialogs}
    </section>
  )
}
