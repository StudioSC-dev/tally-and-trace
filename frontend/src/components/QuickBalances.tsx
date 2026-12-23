import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useStore } from 'react-redux'
import { Link } from '@tanstack/react-router'
import { QueryStatus } from '@reduxjs/toolkit/query'
import { accountPickerGroups, canAddPin, movePin, tileGroupLabel, tileHasNoLimit, tileLines } from '@tally-trace/shared'
import type { Account, PickerGroup, PickerOption, QuickBalanceTile, TileLine } from '@tally-trace/shared'
import { accountingApi, useGetAccountsQuery, useGetQuickBalancesQuery, usePutQuickBalancesMutation } from '../store/api'
import type { RootState } from '../store'
import { useCurrency } from '../hooks/useCurrency'
import { formatSigned } from '../utils/amount'
import { Skeleton } from './Loading'
import { RefreshNotice } from './Kept'
import { useKept } from '../hooks/useKept'
import { viewKey } from '../store/visitCache'
import { Button } from './Button'
import { Icon } from './Icon'
import { AccountNetworkMark } from './cardNetwork/CardNetworkMark'
import { useAccountLookup } from './cardNetwork/useAccountLookup'
import { AccountMark } from './bankLogo/BankMark'
import type { MarkHolder } from './bankLogo/banks'

const TONE: Record<TileLine['tone'], string> = {
  normal: 'text-ink',
  muted: 'text-muted',
  danger: 'text-danger',
}

function LineView({ line, headline }: { line: TileLine; headline: boolean }) {
  const size = line.secondary ? 'text-xs' : headline ? 'text-lg font-semibold' : 'text-sm'
  return (
    <p className={`${size} ${TONE[line.tone]} break-words`} data-testid={`quick-balance-${line.id}`}>
      {line.label !== null && <span className="text-xs font-medium text-muted mr-1">{line.label}</span>}
      {line.label !== null && ' '}
      {line.text}
    </p>
  )
}

function Tile({ tile, defaultCurrency, noLimit, account }: { tile: QuickBalanceTile; defaultCurrency: string; noLimit: boolean; account: Account | undefined }) {
  const lines = tileLines(tile, { noLimit, money: formatSigned })
  // The tile's own type decides the cash mark and whether a network shows, so a refreshed tile is never marked by the
  // type a cached account still holds; the bank and the network come from the account.
  const mark: MarkHolder = { account_type: tile.account_type, bank: account?.bank ?? null, card_network: account?.card_network ?? null }
  const name = <p className="min-w-0 text-sm font-medium text-ink truncate group-hover:underline" data-testid="quick-balance-name">{tile.name}</p>
  return (
    <Link
      to="/accounts/$accountId"
      params={{ accountId: String(tile.account_id) }}
      data-testid="quick-balance-tile"
      data-account-id={tile.account_id}
      data-type={tile.account_type}
      className="group focus-ring flex min-h-11 items-start justify-between gap-4 py-3"
    >
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium text-muted">
          {tileGroupLabel(tile)}
          {tile.currency !== defaultCurrency && <span className="ml-2" data-testid="quick-balance-currency">{tile.currency}</span>}
        </p>
        {/* The bank logo (or the cash mark) left of the name, a card's network logo at the line's right edge (STU-815). */}
        <div className="flex min-w-0 items-center gap-2" data-account-name-line>
          <AccountMark account={mark} size="meta" />
          {name}
          {tile.account_type === 'credit' && <AccountNetworkMark account={mark} size="meta" className="ml-auto shrink-0" />}
        </div>
      </div>
      <div className="min-w-0 space-y-0.5 text-right" data-testid="quick-balance-figures">
        {lines.map((line, index) => (
          <LineView key={line.id} line={line} headline={index === 0 && line.id === 'balance'} />
        ))}
      </div>
    </Link>
  )
}

/** The editor's and panel's action layout: 44px tall, body-size text. `Button` supplies the colours. */
const ACTION = 'min-h-11 px-4 py-2 text-base'
/** An icon-only action: a 44px square around the 20px icon. */
const ICON_ACTION = 'min-h-11 min-w-11 px-2'

const saveError = (error: unknown): string => {
  const detail = (error as { data?: { detail?: unknown } } | undefined)?.data?.detail
  return typeof detail === 'string' && detail !== '' ? detail : 'Could not save your quick balances. Try again.'
}

/** What an edit row needs to name an account. */
interface PinInfo {
  name: string
  account_type: Account['account_type']
  currency: string
}

function groupOptionCount(groups: readonly PickerGroup[]): number {
  return groups.reduce((n, g) => n + g.options.length + groupOptionCount(g.children ?? []), 0)
}

/** What an add option's mark needs: the option's account type, bank and network, or nothing when it carries none. */
const optionMarkHolder = (o: PickerOption): MarkHolder | null =>
  o.accountType === undefined ? null : { account_type: o.accountType, bank: o.bank ?? null, card_network: o.cardNetwork ?? null }

function AddGroups({ groups, onPick }: { groups: readonly PickerGroup[]; onPick: (id: number) => void }) {
  return (
    <>
      {groups.map((g) => (
        <div key={g.key} role="group" aria-label={g.label ?? undefined} data-testid="quick-balance-add-group" data-group={g.key} className="space-y-1">
          {g.label !== null && <p className="text-xs font-semibold text-muted">{g.label}</p>}
          {g.options.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {g.options.map((o) => (
                <button
                  key={String(o.id)}
                  type="button"
                  data-testid="quick-balance-add-option"
                  data-account-id={String(o.id)}
                  onClick={() => onPick(Number(o.id))}
                  className="inline-flex min-h-11 max-w-full items-center gap-2 px-3 py-1.5 text-left text-sm font-medium break-words rounded border border-line-strong text-body hover:border-ink transition-colors duration-200 focus-ring"
                >
                  {/* The bank logo (or the cash mark) and the bank line (STU-819); an account with no bank shows neither mark. */}
                  <AccountMark account={optionMarkHolder(o)} size="meta" />
                  <span className="min-w-0">
                    <span className="block">
                      {o.label}
                      {o.hint !== undefined && <span className="ml-2 text-xs font-normal">({o.hint})</span>}
                    </span>
                    {o.detail !== undefined && o.detail !== '' && (
                      <span className="block text-xs font-normal text-muted" data-testid="quick-balance-add-detail">{o.detail}</span>
                    )}
                  </span>
                </button>
              ))}
            </div>
          )}
          {g.children !== undefined && g.children.length > 0 && (
            <div className="pl-3 space-y-2">
              <AddGroups groups={g.children} onPick={onPick} />
            </div>
          )}
        </div>
      ))}
    </>
  )
}

/** The edit view: the pinned accounts in order with Move earlier, Move later and Remove, and Add account. */
function PinEditor({ tiles, pinned, onDone }: { tiles: QuickBalanceTile[]; pinned: boolean; onDone: () => void }) {
  const [draft, setDraft] = useState<number[]>(() => tiles.map((t) => t.account_id))
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [save, { isLoading: saving }] = usePutQuickBalancesMutation()
  const { data: accountsPage } = useGetAccountsQuery({ is_active: true, limit: 1000 })
  const focusAfterMove = useRef<string | null>(null)

  const accounts = useMemo(() => accountsPage?.items ?? [], [accountsPage])
  const info = useMemo(() => {
    const map = new Map<number, PinInfo>()
    for (const a of accounts) map.set(a.id, a)
    for (const t of tiles) map.set(t.account_id, t)
    return map
  }, [accounts, tiles])

  // A pin needs a direct role (not a tag viewer) and an active account, and shows once.
  const addable = useMemo(
    () => accounts.filter((a) => a.my_role !== 'tag_viewer' && a.is_active !== false && !draft.includes(a.id)),
    [accounts, draft],
  )
  const groups = useMemo(() => accountPickerGroups(addable), [addable])
  const canAdd = canAddPin(draft.length)

  useEffect(() => {
    const target = focusAfterMove.current
    if (target === null) return
    focusAfterMove.current = null
    document.querySelector<HTMLElement>(`[data-testid="${target}"]`)?.focus()
  })

  const move = (index: number, direction: 'earlier' | 'later') => {
    setDraft((ids) => movePin(ids, index, direction))
    focusAfterMove.current = `quick-balance-move-${direction}-${draft[index]}`
  }

  const submit = async (ids: number[]) => {
    setError(null)
    try {
      await save(ids).unwrap()
      onDone()
    } catch (err) {
      setError(saveError(err))
    }
  }

  return (
    <div data-testid="quick-balances-editor">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <p className="text-sm text-body">Choose up to 6 accounts and put them in order.</p>
        <div className="flex flex-wrap gap-2">
          {pinned && (
            <Button variant="secondary" data-testid="quick-balances-reset" disabled={saving} onClick={() => void submit([])} className={ACTION}>
              Reset to defaults
            </Button>
          )}
          <Button variant="quiet" data-testid="quick-balances-cancel" disabled={saving} onClick={onDone} className={ACTION}>
            Cancel
          </Button>
          <Button variant="primary" data-testid="quick-balances-save" disabled={saving} onClick={() => void submit(draft)} className={ACTION}>
            {saving ? 'Saving...' : 'Save'}
          </Button>
        </div>
      </div>

      {error !== null && (
        <p className="mb-3 text-sm text-danger" role="alert" data-testid="quick-balances-save-error">{error}</p>
      )}

      <ul className="space-y-2" data-testid="quick-balances-draft">
        {draft.map((id, index) => {
          const account = info.get(id)
          const name = account?.name ?? `Account ${id}`
          return (
            <li key={id} data-testid="quick-balance-edit-row" data-account-id={id} className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium text-muted">{account ? tileGroupLabel(account) : ''}</p>
                <p className="text-sm font-medium text-ink truncate" data-testid="quick-balance-edit-name">{name}</p>
              </div>
              <Button variant="secondary" data-testid={`quick-balance-move-earlier-${id}`} aria-label={`Move ${name} earlier`} disabled={index === 0} onClick={() => move(index, 'earlier')} className={ICON_ACTION}>
                <Icon name="caret-left" />
              </Button>
              <Button variant="secondary" data-testid={`quick-balance-move-later-${id}`} aria-label={`Move ${name} later`} disabled={index === draft.length - 1} onClick={() => move(index, 'later')} className={ICON_ACTION}>
                <Icon name="caret-right" />
              </Button>
              <Button variant="secondary" data-testid={`quick-balance-remove-${id}`} aria-label={`Remove ${name}`} onClick={() => setDraft((ids) => ids.filter((x) => x !== id))} className={ICON_ACTION}>
                <Icon name="close" />
              </Button>
            </li>
          )
        })}
      </ul>

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button
          variant="secondary"
          data-testid="quick-balances-add"
          disabled={!canAdd}
          aria-expanded={adding && canAdd}
          onClick={() => setAdding((open) => !open)}
          className={ACTION}
        >
          + Add account
        </Button>
        <span className="text-xs text-muted" data-testid="quick-balances-count">
          {draft.length} of 6{canAdd ? '' : ' (the most you can pin)'}
        </span>
      </div>

      {adding && canAdd && (
        <div className="mt-3 border-t border-line pt-3 space-y-3" data-testid="quick-balances-add-panel">
          {groupOptionCount(groups) === 0 ? (
            <p className="text-sm text-muted">No other accounts to add.</p>
          ) : (
            <AddGroups
              groups={groups}
              onPick={(id) => {
                setDraft((ids) => (canAddPin(ids.length) && !ids.includes(id) ? [...ids, id] : ids))
                setAdding(false)
              }}
            />
          )}
        </div>
      )}
    </div>
  )
}

/** The account list the tiles read their banks and networks from. */
const ACTIVE_ACCOUNTS = { is_active: true, limit: 1000 }

/** The dashboard's quick balances: one tile per account, each a link to its page. Own query, so a failure stays in here. */
export function QuickBalances() {
  const { currencyCode } = useCurrency()
  const tilesQuery = useGetQuickBalancesQuery(undefined, {
    refetchOnMountOrArgChange: true,
    refetchOnFocus: true,
  })
  const { isError, isSuccess, isFetching, requestId, fulfilledTimeStamp } = tilesQuery
  const view = useKept(viewKey('quick-balances'), tilesQuery)
  const data = view.data
  const [editing, setEditing] = useState(false)
  const store = useStore<RootState>()
  // Refetched on focus with the tiles, so a listed tile's bank and network follow an edit made elsewhere.
  const accountsQuery = useGetAccountsQuery(ACTIVE_ACCOUNTS, { refetchOnMountOrArgChange: true, refetchOnFocus: true })
  const { isFetching: accountsFetching, requestId: accountsRequestId, refetch: refetchAccounts } = accountsQuery
  const accountsPage = useKept(viewKey('accounts', ACTIVE_ACCOUNTS), accountsQuery).data
  // A focus that finds the list's read still out is skipped by the API cache, and that read may predate an edit made
  // elsewhere (STU-816): so the list is read once more when it settles. Heard in the capture phase, before the cache's
  // own focus listener, so a read in flight here is one from before this focus, never one the focus started.
  const readBeforeFocus = useRef<string | undefined>(undefined)
  useEffect(() => {
    const focused = () => {
      const entry = accountingApi.endpoints.getAccounts.select(ACTIVE_ACCOUNTS)(store.getState())
      if (entry.status === QueryStatus.pending) readBeforeFocus.current = entry.requestId
    }
    const onFocus = (event: FocusEvent) => {
      if (event.target === window) focused()
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') focused()
    }
    window.addEventListener('focus', onFocus, true)
    window.addEventListener('visibilitychange', onVisibilityChange, true)
    return () => {
      window.removeEventListener('focus', onFocus, true)
      window.removeEventListener('visibilitychange', onVisibilityChange, true)
    }
  }, [store])
  useEffect(() => {
    if (accountsFetching || readBeforeFocus.current === undefined) return
    // Only the read the focus found; a later read, started since, already postdates it.
    const stale = readBeforeFocus.current === accountsRequestId
    readBeforeFocus.current = undefined
    if (stale) void refetchAccounts()
  }, [accountsFetching, accountsRequestId, refetchAccounts])
  const accountsById = useMemo(() => new Map((accountsPage?.items ?? []).map((a) => [a.id, a])), [accountsPage])
  // A tile's bank and a card tile's network come from the account list, or from the account itself when the list does
  // not hold it, asked again with each answer of the tiles (a refetch on focus, say), known by its request's id. A cash
  // tile needs no lookup: its mark is the cash mark.
  const markedIds = useMemo(() => (data?.tiles ?? []).filter((t) => t.account_type !== 'cash').map((t) => t.account_id), [data])
  const answer = isSuccess && !isFetching ? requestId : undefined
  // The answer the lookup last rendered, with when it was fulfilled and its data, kept at commit.
  const shown = useRef<{ requestId: string; fulfilledTimeStamp: number | undefined; data: unknown } | undefined>(undefined)
  useLayoutEffect(() => {
    if (answer !== undefined) shown.current = { requestId: answer, fulfilledTimeStamp, data }
  })
  // The tiles' latest successful answer in the store, which the page may not have rendered yet. Once another refresh
  // starts, the entry holds that refresh's request id and keeps the last answer's data and fulfilled time: an answer
  // with the rendered one's time and data is that one, and any other is newer, named by its time.
  const newestTiles = useCallback(() => {
    const entry = accountingApi.endpoints.getQuickBalances.select()(store.getState())
    if (entry.status === QueryStatus.fulfilled) return entry.requestId
    if (entry.fulfilledTimeStamp === undefined) return undefined
    const last = shown.current
    if (last !== undefined && last.fulfilledTimeStamp === entry.fulfilledTimeStamp && last.data === entry.data) return last.requestId
    return `fulfilled:${entry.fulfilledTimeStamp}`
  }, [store])
  const accountOf = useAccountLookup(accountsPage?.items, markedIds, answer, newestTiles)

  // refetchOnFocus: a tab left open picks up pins another tab or device saved, when it is next focused.
  // A user with no accounts gets no section.
  if (data !== undefined && data.tiles.length === 0) return null

  return (
    <section className="bg-surface rounded border border-line" aria-labelledby="quick-balances-heading" data-testid="quick-balances">
      <div className="p-4 sm:p-6 border-b border-line flex flex-wrap items-center justify-between gap-2">
        <h2 id="quick-balances-heading" className="text-lg font-semibold text-ink">Quick balances</h2>
        {data !== undefined && !isError && !editing && (
          <Button variant="secondary" data-testid="quick-balances-edit" onClick={() => setEditing(true)} className={ACTION}>
            Edit
          </Button>
        )}
      </div>
      <div className="p-4 sm:p-6">
        <RefreshNotice of={[view]} className="mb-3" />
        {view.phase === 'pending' ? (
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-3" aria-busy="true" data-testid="quick-balances-pending">
            <span role="status" className="sr-only">Loading balances</span>
            <Skeleton tone="strong" className="h-20" />
            <Skeleton tone="strong" className="h-20" />
            <Skeleton tone="strong" className="h-28 col-span-2 lg:col-span-1" />
          </div>
        ) : data === undefined ? (
          <div className="flex flex-wrap items-center gap-3" role="alert" data-testid="quick-balances-error">
            <p className="text-sm text-body">Couldn&apos;t load balances</p>
            <Button variant="secondary" data-testid="quick-balances-retry" onClick={view.retry} className={ACTION}>
              Retry
            </Button>
          </div>
        ) : editing ? (
          <PinEditor tiles={data.tiles} pinned={data.pinned} onDone={() => setEditing(false)} />
        ) : (
          <div className="divide-y divide-line" data-testid="quick-balance-lines">
            {data.tiles.map((tile) => {
              const noLimit = tileHasNoLimit(tile, accountsById.get(tile.account_id))
              return <Tile key={tile.account_id} tile={tile} defaultCurrency={currencyCode} noLimit={noLimit} account={accountOf(tile.account_id)} />
            })}
          </div>
        )}
      </div>
    </section>
  )
}
