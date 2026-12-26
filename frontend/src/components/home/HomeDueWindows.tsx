// The windows that Home's due rows open (STU-997), a file of its own that comes with the first press on one
// (DueNext.tsx): nothing here may be imported straight away, types only. They are Plans' own forms and details.
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { cardDueMarker, entryDue } from '@tally-trace/shared'
import type { BudgetEntry, DashboardSnapshot } from '@tally-trace/shared'
import { useToast } from '../../hooks/useToast'
import { useArchiveBudgetEntryMutation, useSetInstallmentAutoPostMutation, useUnarchiveBudgetEntryMutation } from '../../store/api'
import { apiErrorMessage } from '../../utils/apiError'
import { DUE_CHOICES } from '../due/dueItemParts'
import type { DueAction, DueItem } from '../due/dueItem'
import { useDueActions } from '../due/useDueActions'
import type { DueEntryActions, DueHost } from '../due/useDueActions'
import { EntryEditForm } from '../EntryEditForm'
import { withDetails } from './homeDueDetails'
import type { HomeDueItem } from './homeDueItem'

/** What was pressed on a row, with the payment or the date that it was pressed for. */
export type DueAsk =
  | { what: 'main' | 'amount'; action: DueAction }
  | { what: 'date'; changeDate: DueItem['changeDate'] }
  | { what: 'details' }

interface Props extends Pick<DueHost, 'waits' | 'stateOf' | 'onPresses'> {
  snapshot: DashboardSnapshot | undefined
  /** The Manila day. */
  today: string
  /** The list as it is now. */
  listed: readonly HomeDueItem[]
  /** The press to answer now, which its row still offers, with the row as it was then. */
  asked: { item: HomeDueItem; ask: DueAsk } | null
  onAnswered: () => void
}

type Work = 'auto-post' | 'archive'

/** Auto-post off, and archive, for the entry whose details are open. One at a time for each entry. */
function useEntryWork(): Omit<DueEntryActions, 'edit'> {
  const say = useToast()
  const [setAutoPost] = useSetInstallmentAutoPostMutation()
  const [archiveEntry] = useArchiveBudgetEntryMutation()
  const [unarchiveEntry] = useUnarchiveBudgetEntryMutation()
  const underWay = useRef(new Map<number, { what: Work; work: Promise<void> }>())
  const [busy, setBusy] = useState<ReadonlyMap<number, Work>>(new Map())
  const working = ({ id }: BudgetEntry, what: Work, send: () => Promise<unknown>, failed: string): Promise<void> => {
    const first = underWay.current.get(id)
    if (first) return first.work
    const show = () => setBusy(new Map([...underWay.current].map(([of, { what: does }]) => [of, does])))
    const work = send()
      .then(() => undefined, (error: unknown) => say(apiErrorMessage(error) || failed))
      .finally(() => {
        underWay.current.delete(id)
        show()
      })
    underWay.current.set(id, { what, work })
    show()
    return work
  }
  return {
    turnOffAutoPost: (entry) => working(entry, 'auto-post', () => setAutoPost({ id: entry.id, data: { enabled: false } }).unwrap(), 'Could not turn off auto-post.'),
    archive: (entry, away) =>
      working(entry, 'archive', () => (away ? archiveEntry(entry.id) : unarchiveEntry(entry.id)).unwrap(), away ? 'Could not archive this entry.' : 'Could not unarchive this entry.'),
    busy: (entry) => busy.get(entry.id) ?? null,
  }
}

const EDIT = { title: 'Edit recurring entry', back: 'Close', testId: 'due-entry-edit' }
/** Every save here has the snapshot read again by itself. */
const nothing = () => undefined

export function HomeDueWindows({ snapshot, today, waits, stateOf, onPresses, listed, asked, onAnswered }: Props) {
  const [editing, setEditing] = useState<BudgetEntry | null>(null)
  const closeEdit = useCallback(() => setEditing(null), [])
  const work = useEntryWork()
  const actions = useDueActions({
    waits,
    stateOf,
    onPresses,
    itemOf: (key) => {
      const item = listed.find((of) => of.key === key)
      return item && withDetails(item, today)
    },
    entryDueOf: (id) => snapshot && entryDue(snapshot, id),
    cardDueOf: (id) => ({ marker: snapshot ? cardDueMarker(snapshot, id) : null }),
    onChanged: nothing,
    // Home has no transactions of its own: a held payment opens in Activity.
    onPost: nothing,
    openTransaction: () => null,
    transactionOpens: () => false,
    postDue: { run: () => Promise.resolve(), busy: false },
    entryActions: { ...work, edit: setEditing },
    answersEdit: false,
  })

  useLayoutEffect(() => {
    if (asked === null) return
    onAnswered()
    const { ask } = asked
    const item = withDetails(asked.item, today)
    if (ask.what === 'details') return actions.openerOf(item)?.()
    if (ask.what === 'main') return actions.run(item, ask.action)
    const { testId } = DUE_CHOICES[ask.what]
    actions.moreOf(item).find((choice) => choice.testId === testId)?.run()
  })

  return (
    <>
      {actions.dialogs}
      {editing && <EntryEditForm key={editing.id} entryId={editing.id} read={editing} from={EDIT} onBack={closeEdit} onDeleted={closeEdit} />}
    </>
  )
}
