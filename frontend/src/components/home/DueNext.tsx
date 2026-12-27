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
import { useOnGone } from '../../hooks/useOnLeave'
import { useToast } from '../../hooks/useToast'
import { Button, buttonClass } from '../Button'
import { DUE_CHOICES, notPaid, offered, offersDate } from '../due/dueItemParts'
import type { DueAction, DueItem } from '../due/dueItem'
import { DueRow } from '../due/DueRow'
import { paysItem, useDueSaves } from '../due/dueSaves'
import type { DueRowActions } from '../due/useDueActions'
import type { DuePress } from '../due/useOnePress'
import { CODE_FAILED } from '../EntryFormWait'
import { Icon } from '../Icon'
import { Outline } from '../Kept'
import { onDialogOpened } from '../openDialogs'
import { PanelMessage } from '../PanelMessage'
import { HomeFailed, HomeFrame } from './HomePanel'
import { homeDueItem } from './homeDueItem'
import type { HomeDueItem, HomeLookups } from './homeDueItem'
import type { DueAsk } from './HomeDueWindows'
import type { SnapshotRead } from './SnapshotFailed'

/** How many rows show before "more". */
const FIRST = 5
/** The read of the accounts that Quick balances makes. */
const ACTIVE_ACCOUNTS = { is_active: true, limit: 1000 }
const RECURRING = { to: '/allocations', search: { tab: 'recurring' } } as const

const windowsCode = pageCode(() => import('./HomeDueWindows').then(({ HomeDueWindows }) => HomeDueWindows))
const fetchWindows = () => void windowsCode.ask()

/** A press that may record the payment without a window (STU-1020), so its row says "Saving…" from the start. */
const paysAtOnce = (ask: DueAsk): boolean => ask.what === 'main' && ask.action.does === 'record' && ask.action.action === 'mark_paid'
/** Whether the row still offers what was pressed on it: never another payment, nor another date, in its place. */
const offers = (item: DueItem, ask: DueAsk): boolean =>
  ask.what === 'details' || (ask.what === 'date' ? offersDate(item, ask.changeDate) : offered(item, ask.action) !== undefined)

interface Asked {
  item: HomeDueItem
  of: DueAsk
}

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
  const { items, still, stateOf: saveStateOf } = useDueSaves({ items: listed, view: `home ${tag ?? ''}`, answer, ...(open ? {} : { first: FIRST }) })
  // Nothing is recorded from a list that is about to change, nor from rows that stand still beside a newer one.
  const waits = read.isFetching || (still && answer !== undefined)

  // A press waits for the windows' file, and for the list when that is being read again.
  const { page: Windows } = useSyncExternalStore(windowsCode.subscribe, windowsCode.snapshot)
  const [started, setStarted] = useState(false)
  // The row as it was pressed: what it showed is what is paid.
  const [ask, setAsk] = useState<Asked | null>(null)
  const unanswered = useRef<Asked | null>(null)
  const put = useCallback((next: Asked | null) => {
    unanswered.current = next
    setAsk(next)
  }, [])
  // The rows whose bill the windows are reading for a press on Mark paid.
  const [presses, setPresses] = useState<readonly DuePress[]>([])
  const outbox = useSelector((state: RootState) => state.outbox.entries)
  const onItsWay = (item: DueItem) =>
    saveStateOf(item).phase !== 'ready' || presses.some(({ entryId }) => entryId === item.entryId) || outbox.some((entry) => paysItem(entry, item))
  const asksToPay = ask !== null && paysAtOnce(ask.of)
  const paying = (item: DueItem) => onItsWay(item) || (asksToPay && ask.item.entryId === item.entryId)
  const stateOf = (item: DueItem) =>
    (asksToPay && ask.item.key === item.key) || presses.some(({ key }) => key === item.key) ? ({ phase: 'saving' } as const) : saveStateOf(item)
  const askedItem = ask === null ? undefined : items.find((item) => item.key === ask.item.key)
  const held = ask !== null && ask.of.what !== 'details' && waits
  const drop = useCallback(() => put(null), [put])
  const giveUp = useCallback(() => {
    const last = unanswered.current
    drop()
    if (last !== null && paysAtOnce(last.of)) say(notPaid(last.item.name))
  }, [drop, say])
  // Its row has gone, is being paid by now, or no longer offers what was pressed.
  const lapsed = ask !== null && (askedItem === undefined || onItsWay(askedItem) || !offers(askedItem, ask.of))
  useEffect(() => {
    if (lapsed) giveUp()
  }, [lapsed, giveUp])
  // Whoever leaves, or opens something else, before the window is there does not meet it later.
  useOnGone(giveUp)
  useEffect(() => (ask === null ? undefined : onDialogOpened(giveUp)), [ask, giveUp])
  useEffect(() => {
    if (ask === null) return
    let waiting = true
    void Promise.resolve(windowsCode.ask()).then(() => {
      if (!waiting || windowsCode.snapshot().page !== undefined) return
      drop()
      say(paysAtOnce(ask.of) ? `${notPaid(ask.item.name)} ${CODE_FAILED}` : CODE_FAILED)
    })
    return () => {
      waiting = false
    }
  }, [ask, drop, say])
  const askFor = ({ key }: DueItem, of: DueAsk) => {
    setStarted(true)
    giveUp()
    const item = items.find((row) => row.key === key)
    if (item) put({ item, of })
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
    opening: (item) => ask?.item.key === item.key && (Windows === undefined || held),
    run,
    moreOf: (item) => {
      const { changeDate } = item
      const action = item.actions.find((choice) => choice.does === 'record')
      if (action === undefined || (changeDate === null && action.action !== 'mark_paid')) return []
      const amount = { ...DUE_CHOICES.amount, run: () => askFor(item, { what: 'amount', action }), off: offOf(item) }
      return changeDate === null ? [amount] : [amount, { ...DUE_CHOICES.date, run: () => askFor(item, { what: 'date', changeDate }), off: offOf(item) }]
    },
  }

  const rows = (of: readonly DueItem[]) => of.map((item) => <DueRow key={item.key} item={item} actions={actions} />)
  const more = items.slice(FIRST)

  return (
    <HomeFrame
      part="due-next"
      title="Due next"
      note="The next 30 days. Subscriptions are in Plans."
      tour="upcoming-expenses"
      action={
        <Link {...RECURRING} className={buttonClass('quiet', 'min-h-11 shrink-0')} data-variant="quiet" data-testid="due-next-all">
          All due
          <Icon name="caret-right" />
        </Link>
      }
    >
      <HeldLines snapshot={snapshot} manilaDay={manilaDay} />
      {pending ? (
        // As high as five rows.
        <Outline label="Loading what is due" rows={FIRST} className="min-h-[calc(20rem+4px)] px-3 py-1 md:min-h-[calc(17.5rem+4px)] md:px-4" testId="due-next-outline" />
      ) : failed || snapshot === undefined ? (
        <HomeFailed part="due-next" title="Couldn't load what's due" retry={view.retry} retrying={view.retrying} />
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
        <Windows snapshot={snapshot} today={manilaDay} waits={() => waits} stateOf={saveStateOf} onPresses={setPresses} listed={listed} asked={ask !== null && !lapsed && !held ? { item: ask.item, ask: ask.of } : null} onAnswered={drop} />
      )}
    </HomeFrame>
  )
}
