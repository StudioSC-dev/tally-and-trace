import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { useStore } from 'react-redux'
import { Link, useNavigate } from '@tanstack/react-router'
import { QueryStatus } from '@reduxjs/toolkit/query'
import { ACCOUNT_TYPE_LABELS, tileHasNoLimit, tileLines } from '@tally-trace/shared'
import type { Account, QuickBalanceTile, TileLine } from '@tally-trace/shared'
import { accountingApi, useGetAccountsQuery, useGetQuickBalancesQuery } from '../store/api'
import type { RootState } from '../store'
import { useCurrency } from '../hooks/useCurrency'
import { formatSigned } from '../utils/amount'
import { Skeleton } from './Loading'
import { RefreshNotice } from './Kept'
import { useKept } from '../hooks/useKept'
import { useOnLeave } from '../hooks/useOnLeave'
import { pageCode } from '../store/pageCode'
import { viewKey } from '../store/visitCache'
import { Button } from './Button'
import { AccountNetworkMark } from './cardNetwork/CardNetworkMark'
import { useAccountLookup } from './cardNetwork/useAccountLookup'
import { AccountMark } from './bankLogo/BankMark'
import type { MarkHolder } from './bankLogo/banks'
import { TypeTile } from './account/TypeTile'
import { HomePanel } from './home/HomePanel'
import { PanelMessage } from './PanelMessage'
import { onDialogOpened } from './openDialogs'
import { CODE_FAILED } from './EntryFormWait'
import { useToast } from '../hooks/useToast'

/** The window that chooses them is only needed once Edit is pressed, so it comes in a file of its own as the press approaches. */
const editorCode = pageCode(() => import('./QuickBalancesEditor').then(({ QuickBalancesEditor }) => QuickBalancesEditor))
const fetchEditor = () => void editorCode.ask()

const TONE: Record<TileLine['tone'], string> = {
  normal: 'text-ink',
  muted: 'text-muted',
  danger: 'text-danger',
}

/** A line's words, broken only between its facts: an amount and a date stay whole. */
function Facts({ text }: { text: string }) {
  const facts = text.split(/(?<= · )|(?<=^at most )|(?= \(may be low\)$)/)
  return <>{facts.map((fact, i) => <span key={i} className={/\d/.test(fact) ? 'whitespace-nowrap' : undefined}>{fact}</span>)}</>
}

/** The first line: what the figure is, over it, with a card's network. */
function LeadLine({ line, network }: { line: TileLine; network: ReactNode }) {
  return (
    <div className={TONE[line.tone]} data-testid={`quick-balance-${line.id}`}>
      {(line.label !== null || network !== null) && (
        <p className="flex min-h-4 items-center justify-end gap-1.5 text-xs text-muted">
          {network}
          <span>{line.label ?? <Facts text={line.text} />}</span>
        </p>
      )}
      {(line.label !== null || network === null) && <p className="tnum text-base font-semibold"><Facts text={line.text} /></p>}
    </div>
  )
}

const RestLine = ({ line }: { line: TileLine }) => (
  <p className={`tnum text-xs ${TONE[line.tone]}`} data-testid={`quick-balance-${line.id}`}>
    {line.label !== null && <span className="text-muted">{line.label} </span>}
    <Facts text={line.text} />
  </p>
)

/** One account: its type, name and bank, and at the right end every line `tileLines` has for it. */
function Tile({ tile, defaultCurrency, noLimit, account }: { tile: QuickBalanceTile; defaultCurrency: string; noLimit: boolean; account: Account | undefined }) {
  const [first, ...rest] = tileLines(tile, { noLimit, money: formatSigned })
  // The tile's own type decides the cash mark and whether a network shows, so a refreshed tile is never marked by the
  // type a cached account still holds; the bank and the network come from the account.
  const mark: MarkHolder = { account_type: tile.account_type, bank: account?.bank ?? null, card_network: account?.card_network ?? null }
  return (
    <Link
      to="/accounts/$accountId"
      params={{ accountId: String(tile.account_id) }}
      data-testid="quick-balance-tile"
      data-account-id={tile.account_id}
      data-type={tile.account_type}
      className="focus-ring flex min-h-16 items-center gap-3 px-3 py-2 transition-colors duration-fast hover:bg-sunken/50 md:px-4"
    >
      <TypeTile type={tile.account_type} />
      <div className="min-w-0 flex-1">
        <p className="line-clamp-3 text-sm font-medium wrap-anywhere text-ink" data-testid="quick-balance-name">{tile.name}</p>
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted" data-account-name-line>
          <span data-testid="quick-balance-type">{ACCOUNT_TYPE_LABELS[tile.account_type]}</span>
          {tile.currency !== defaultCurrency && <span data-testid="quick-balance-currency">{tile.currency}</span>}
          {/* The logo comes with the accounts, after the balances, so it stands last with its room kept. A cash account has none: its tile is the cash icon. */}
          {tile.account_type !== 'cash' && <span className="flex h-4 w-11 shrink-0"><AccountMark account={mark} size="meta" /></span>}
        </p>
      </div>
      <div className="max-w-[60%] shrink-0 space-y-0.5 sm:max-w-[54%] text-right" data-testid="quick-balance-figures">
        {/* The logo's room is there before it is, before the words, so nothing moves when it comes. */}
        <LeadLine line={first} network={tile.account_type === 'credit' ? <span className="flex h-4 w-6.25 shrink-0"><AccountNetworkMark account={mark} size="meta" /></span> : null} />
        {rest.map((line) => <RestLine key={line.id} line={line} />)}
        {/* "No limit set" is only known once the accounts are there, so a card without a limit on its tile keeps the line for it. */}
        {tile.card !== undefined && tile.credit === undefined && !noLimit && <p className="h-4" />}
      </div>
    </Link>
  )
}

/** As high as four accounts. */
const OUTLINE = (
  <div className="divide-y divide-line" data-testid="quick-balances-pending" data-outline aria-busy="true">
    <span role="status" className="sr-only">Loading balances</span>
    {Array.from({ length: 4 }, (_, i) => (
      <div key={i} className="flex min-h-16 items-center gap-3 px-3 py-2 md:px-4">
        <Skeleton className="size-10 shrink-0 rounded" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-4 w-2/5 rounded" />
          <Skeleton className="h-3 w-1/4 rounded" />
        </div>
        <Skeleton className="h-5 w-24 rounded" />
      </div>
    ))}
  </div>
)

/** The account list the tiles read their banks and networks from. */
const ACTIVE_ACCOUNTS = { is_active: true, limit: 1000 }

/** Home's quick balances: one row per account, each a link to its page. Own query, so a failure stays in here. */
export function QuickBalances() {
  const navigate = useNavigate()
  const { currencyCode } = useCurrency()
  // refetchOnFocus: a tab left open picks up pins another tab or device saved, when it is next focused.
  const tilesQuery = useGetQuickBalancesQuery(undefined, {
    refetchOnMountOrArgChange: true,
    refetchOnFocus: true,
  })
  const { isSuccess, isFetching, requestId, fulfilledTimeStamp } = tilesQuery
  const view = useKept(viewKey('quick-balances'), tilesQuery)
  const data = view.data
  const [editing, setEditing] = useState(false)
  const { page: Editor } = useSyncExternalStore(editorCode.subscribe, editorCode.snapshot)
  const say = useToast()
  const close = useCallback(() => setEditing(false), [])
  const waits = editing && Editor === undefined
  // Whoever leaves, or opens something else, before the window is there does not meet it later.
  useOnLeave(close)
  useLayoutEffect(() => (waits ? onDialogOpened(close) : undefined), [waits, close])
  useEffect(() => {
    if (!waits) return
    let waiting = true
    void Promise.resolve(editorCode.ask()).then(() => {
      if (!waiting || editorCode.snapshot().page !== undefined) return
      close()
      say(CODE_FAILED)
    })
    return () => {
      waiting = false
    }
  }, [waits, close, say])
  const store = useStore<RootState>()
  // Refetched on focus with the tiles, so a listed tile's bank and network follow an edit made elsewhere.
  const accountsQuery = useGetAccountsQuery(ACTIVE_ACCOUNTS, { refetchOnMountOrArgChange: true, refetchOnFocus: true })
  const { isFetching: accountsFetching, requestId: accountsRequestId, refetch: refetchAccounts } = accountsQuery
  const accountsView = useKept(viewKey('accounts', ACTIVE_ACCOUNTS), accountsQuery)
  const accountsPage = accountsView.data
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

  // Nobody has chosen an account, and there is none to choose.
  const nobody = data !== undefined && data.tiles.length === 0 && accountsView.data?.items.length === 0

  const body = (tiles: readonly QuickBalanceTile[]) => {
    if (tiles.length === 0) {
      return (
        // As high for one as for the other: the accounts may come later than the balances.
        <div className="min-h-54 max-sm:min-h-60">
          {nobody ? (
            <PanelMessage
              icon="accounts"
              title="Start with one account"
              note="Add the account you use most and its balance shows here."
              action={{ label: 'Add an account', onClick: () => void navigate({ to: '/accounts' }), testId: 'quick-balances-start' }}
              testId="quick-balances-none"
            />
          ) : (
            <PanelMessage icon="accounts" title="No accounts chosen" testId="quick-balances-none" />
          )}
        </div>
      )
    }
    return (
      <ul className="divide-y divide-line" data-testid="quick-balance-lines">
        {tiles.map((tile) => (
          <li key={tile.account_id}>
            <Tile tile={tile} defaultCurrency={currencyCode} noLimit={tileHasNoLimit(tile, accountsById.get(tile.account_id))} account={accountOf(tile.account_id)} />
          </li>
        ))}
      </ul>
    )
  }

  return (
    <HomePanel
      part="quick-balances"
      title="Quick balances"
      view={view}
      failed="Couldn't load balances"
      outline={OUTLINE}
      action={data !== undefined && !nobody && (
        <Button
          variant="quiet"
          className="min-h-11 shrink-0"
          data-testid="quick-balances-edit"
          onHoverStart={fetchEditor}
          onFocus={fetchEditor}
          onClick={() => setEditing(true)}
          pending={waits}
          pendingLabel="Opening…"
        >
          Edit
        </Button>
      )}
    >
      {({ tiles, pinned }) => (
        <>
          <RefreshNotice of={[view]} className="m-3 md:m-4" />
          {body(tiles)}
          {editing && Editor && <Editor tiles={tiles} pinned={pinned} accounts={accountsView} onClose={close} />}
        </>
      )}
    </HomePanel>
  )
}
