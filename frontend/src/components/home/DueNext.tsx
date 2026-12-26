import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useSelector } from 'react-redux'
import { Link, useNavigate } from '@tanstack/react-router'
import { heldPaymentLink, heldPaymentNotice, homeDueRows } from '@tally-trace/shared'
import type { DashboardSnapshot } from '@tally-trace/shared'
import type { RootState } from '../../store'
import { useGetAccountsQuery } from '../../store/api'
import { pageCode } from '../../store/pageCode'
import { viewKey } from '../../store/visitCache'
import { useFold } from '../../hooks/useFold'
import { useKept } from '../../hooks/useKept'
import { useOnLeave } from '../../hooks/useOnLeave'
import { useToast } from '../../hooks/useToast'
import { Button, buttonClass } from '../Button'
import { DUE_CHOICES, offered, offersDate } from '../due/dueItemParts'
import type { DueAction, DueItem } from '../due/dueItem'
import { DueRow } from '../due/DueRow'
import { paysItem, useDueSaves } from '../due/dueSaves'
import type { DueRowActions } from '../due/useDueActions'
import { CODE_FAILED } from '../EntryFormWait'
import { Icon } from '../Icon'
import { Outline } from '../Kept'
import { onDialogOpened } from '../openDialogs'
import { FAILED_NOTE, PanelMessage } from '../PanelMessage'
import { homeDueItem } from './homeDueItem'
import type { HomeLookups } from './homeDueItem'
import type { DueAsk } from './HomeDueWindows'
import type { SnapshotRead } from './SnapshotFailed'

/** How many rows show before "more". */
const FIRST = 5
/** The read of the accounts that Quick balances makes. */
const ACTIVE_ACCOUNTS = { is_active: true, limit: 1000 }
const RECURRING = { to: '/allocations', search: { tab: 'recurring' } } as const

const windowsCode = pageCode(() => import('./HomeDueWindows').then(({ HomeDueWindows }) => HomeDueWindows))
const fetchWindows = () => void windowsCode.ask()

/** Whether the row still offers what was pressed on it: never another payment, nor another date, in its place. */
const offers = (item: DueItem, ask: DueAsk): boolean =>
  ask.what === 'details' || (ask.what === 'date' ? offersDate(item, ask.changeDate) : offered(item, ask.action) !== undefined)

interface Props {
  snapshot: DashboardSnapshot | undefined
  pending: boolean
  failed: boolean
  view: SnapshotRead
  /** The read behind `snapshot`: whether it is out, and its request once it has answered. */
  read: { isSuccess: boolean; isFetching: boolean; requestId?: string }
  tag: number | undefined
  manilaDay: string
}

/** What holds the panel when no row does: the first case that fits. */
function NothingDue({ snapshot, tagged, subscriptions }: { snapshot: DashboardSnapshot; tagged: boolean; subscriptions: boolean }) {
  const navigate = useNavigate()
  if (snapshot.balances.by_account.length === 0) {
    return (
      <PanelMessage
        icon="receipt"
        title="No bills yet"
        note="Add rent, subscriptions or a card and they line up here."
        action={{ label: 'Add a bill', onClick: () => void navigate(RECURRING), testId: 'due-next-add' }}
        testId="due-next-none"
      />
    )
  }
  if (tagged) return <PanelMessage icon="receipt" title="Nothing due with this tag in the next 30 days." testId="due-next-none" />
  if (subscriptions) return <PanelMessage icon="receipt" title="Only subscriptions are due" note="They are in Plans." testId="due-next-none" />
  return <PanelMessage icon="success" title="Nothing left to pay" note="You're clear for the next 30 days." testId="due-next-none" />
}

/** The payments autopay could not post. Each stays here until it posts. */
function HeldLines({ snapshot, manilaDay }: { snapshot: DashboardSnapshot | undefined; manilaDay: string }) {
  const notices = (snapshot?.autopay_due ?? []).flatMap((row) => {
    const text = heldPaymentNotice(row)
    // A loan held by a planned payment links to it, on the Manila day's side of the Scheduled view.
    return text === null ? [] : [{ key: `${row.source}-${row.source_id}`, text, link: heldPaymentLink(row, manilaDay) }]
  })
  if (notices.length === 0) return null
  return (
    <ul className="border-b border-line bg-sunken px-4 py-3 text-sm text-warn space-y-1" role="status" data-testid="autopay-notices">
      {notices.map(({ key, text, link }) => (
        <li key={key} data-testid="autopay-notice">
          {text}
          {link !== null && (
            <>
              {' '}
              <Link to="/transactions" search={{ edit: link.edit, view: link.view }} className="tap-target inline-flex items-center underline underline-offset-2 focus-ring" data-testid="autopay-notice-link">
                {link.label}
              </Link>
            </>
          )}
        </li>
      ))}
    </ul>
  )
}

/**
 * What is due in the next 30 days (STU-997), from the snapshot alone: Plans' own rows, the first five of them, and the
 * rest opening in place. A row's forms and details are Plans' as well, and come with the first press that needs them.
 */
export function DueNext({ snapshot, pending, failed, view, read, tag, manilaDay }: Props) {
  const titleId = useId()
  const moreId = useId()
  const navigate = useNavigate()
  const say = useToast()
  const moreButton = useRef<HTMLButtonElement>(null)
  const { box, open, moving, shown, toggle } = useFold({ wipes: true, keep: moreButton })

  // Quick balances reads them and decides when they are read again.
  const accounts = useKept(viewKey('accounts', ACTIVE_ACCOUNTS), useGetAccountsQuery(ACTIVE_ACCOUNTS)).data
  const look = useMemo((): HomeLookups => {
    const byId = new Map((accounts?.items ?? []).map((account) => [account.id, account]))
    return { today: manilaDay, accountOf: (id) => byId.get(id) }
  }, [accounts, manilaDay])
  const { listed, subscriptions } = useMemo(() => {
    if (snapshot === undefined) return { listed: [], subscriptions: false }
    const due = homeDueRows(snapshot, manilaDay)
    return { listed: due.rows.map((row) => homeDueItem(row, look)), subscriptions: due.subscriptions }
  }, [snapshot, look, manilaDay])
  const answer = read.isSuccess && !read.isFetching ? read.requestId : undefined
  const { items, still, stateOf } = useDueSaves({ items: listed, view: `home ${tag ?? ''}`, answer, ...(open ? {} : { first: FIRST }) })
  // Nothing is recorded from a list that is about to change, nor from rows that stand still beside a newer one.
  const waits = read.isFetching || (still && answer !== undefined)

  // A press waits for the windows' file, and for the list when that is being read again.
  const { page: Windows } = useSyncExternalStore(windowsCode.subscribe, windowsCode.snapshot)
  const [started, setStarted] = useState(false)
  const [ask, setAsk] = useState<{ key: string; of: DueAsk } | null>(null)
  const outbox = useSelector((state: RootState) => state.outbox.entries)
  const paying = (item: DueItem) => stateOf(item).phase !== 'ready' || outbox.some((entry) => paysItem(entry, item))
  const askedItem = ask === null ? undefined : items.find((item) => item.key === ask.key)
  const held = ask !== null && ask.of.what !== 'details' && waits
  const drop = useCallback(() => setAsk(null), [])
  // Its row has gone, is being paid by now, or no longer offers what was pressed.
  const lapsed = ask !== null && (askedItem === undefined || paying(askedItem) || !offers(askedItem, ask.of))
  useEffect(() => {
    if (lapsed) drop()
  }, [lapsed, drop])
  // Whoever leaves, or opens something else, before the window is there does not meet it later.
  useOnLeave(drop)
  useEffect(() => (ask === null ? undefined : onDialogOpened(drop)), [ask, drop])
  useEffect(() => {
    if (ask === null) return
    let waiting = true
    void Promise.resolve(windowsCode.ask()).then(() => {
      if (!waiting || windowsCode.snapshot().page !== undefined) return
      drop()
      say(CODE_FAILED)
    })
    return () => {
      waiting = false
    }
  }, [ask, drop, say])
  const askFor = (item: DueItem, of: DueAsk) => {
    setStarted(true)
    setAsk({ key: item.key, of })
  }

  const run = (item: DueItem, action: DueAction) => {
    if (action.does === 'open') return void navigate({ to: '/transactions', search: { edit: action.transactionId, view: action.view } })
    askFor(item, { what: 'main', action })
  }
  const offOf = (item: DueItem, action?: DueAction) => paying(item) || (action?.does !== 'open' && waits)
  const actions: DueRowActions = {
    stateOf,
    labelOf: (action) => action.label,
    opens: (item) => item.opens !== 'nothing',
    openerOf: (item) => {
      if (item.opens === 'nothing' || paying(item)) return undefined
      return item.opens === 'payment' ? () => run(item, item.actions[0]) : () => askFor(item, { what: 'details' })
    },
    offOf,
    opening: (item) => ask?.key === item.key && (Windows === undefined || held),
    run,
    moreOf: (item) => {
      const { changeDate } = item
      const action = item.actions.find(({ does }) => does === 'record')
      if (changeDate === null || action === undefined) return []
      return [
        { ...DUE_CHOICES.amount, run: () => askFor(item, { what: 'amount', action }), off: offOf(item) },
        { ...DUE_CHOICES.date, run: () => askFor(item, { what: 'date', changeDate }), off: offOf(item) },
      ]
    },
  }

  const rows = (of: readonly DueItem[]) => of.map((item) => <DueRow key={item.key} item={item} actions={actions} />)
  const more = items.slice(FIRST)

  return (
    <section className="card" aria-labelledby={titleId} data-onboarding="upcoming-expenses" data-testid="due-next">
      <div className="flex items-start justify-between gap-3 border-b border-line py-3 pr-1 pl-3 md:pr-2 md:pl-4">
        <div className="min-w-0">
          <h2 id={titleId} className="text-lg font-semibold text-ink">Due next</h2>
          <p className="text-sm text-muted">The next 30 days. Subscriptions are in Plans.</p>
        </div>
        <Link {...RECURRING} className={buttonClass('quiet', 'min-h-11 shrink-0')} data-variant="quiet" data-testid="due-next-all">
          All due
          <Icon name="caret-right" />
        </Link>
      </div>
      <HeldLines snapshot={snapshot} manilaDay={manilaDay} />
      {pending ? (
        // As high as five rows.
        <Outline label="Loading what is due" rows={FIRST} className="min-h-[calc(20rem+4px)] px-3 py-1 md:min-h-[calc(17.5rem+4px)] md:px-4" testId="due-next-outline" />
      ) : failed || snapshot === undefined ? (
        <PanelMessage
          failed
          icon="warning"
          title="Couldn't load what's due"
          note={FAILED_NOTE}
          action={{ label: 'Try again', variant: 'secondary', onClick: view.retry, pending: view.retrying, testId: 'due-next-retry' }}
          testId="due-next-failed"
        />
      ) : items.length === 0 ? (
        <NothingDue snapshot={snapshot} tagged={tag !== undefined} subscriptions={subscriptions} />
      ) : (
        <>
          <section ref={box} className={moving ? 'overflow-hidden' : undefined} onPointerOver={fetchWindows} onFocus={fetchWindows} data-testid="due-next-rows">
            <ul className="divide-y divide-line" data-testid="due-next-first">{rows(items.slice(0, FIRST))}</ul>
            {shown && more.length > 0 && (
              <div id={moreId} data-part="more" inert={!open} className="border-t border-line" data-testid="due-next-rest">
                <ul className="divide-y divide-line">{rows(more)}</ul>
              </div>
            )}
          </section>
          {more.length > 0 && (
            <div className="border-t border-line p-2 text-center">
              <Button
                ref={moreButton}
                variant="quiet"
                onClick={toggle}
                aria-expanded={open}
                aria-controls={shown ? moreId : undefined}
                className="scroll-below-nav min-h-11"
                data-testid="due-next-more"
              >
                {open ? 'Show fewer' : `${more.length} more in the next 30 days`}
              </Button>
            </div>
          )}
        </>
      )}
      {started && Windows && (
        <Windows snapshot={snapshot} today={manilaDay} waits={() => waits} stateOf={stateOf} listed={listed} asked={ask !== null && askedItem !== undefined && !lapsed && !held ? { item: askedItem, ask: ask.of } : null} onAnswered={drop} />
      )}
    </section>
  )
}
