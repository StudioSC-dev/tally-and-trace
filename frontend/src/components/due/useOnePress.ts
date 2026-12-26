import { useRef } from 'react'
import { useDispatch, useStore } from 'react-redux'
import type { OutboxEntry } from '@tally-trace/shared'
import { useOnGone } from '../../hooks/useOnLeave'
import { useToast } from '../../hooks/useToast'
import type { AppDispatch, RootState } from '../../store'
import { readBillNow } from '../../store/onePressRead'
import { undoOf } from '../../store/onePressWords'
import { outboxActions } from '../../store/outbox'
import { DUE_ENTRY_FORM, dueAction } from '../../store/outboxForms'
import type { MarkPaidDraft } from '../../store/outboxForms'
import { buildMarkPaidDraft } from '../markPaidDraft'
import { topDialog } from '../openDialogs'
import type { DueItem, RecordAction } from './dueItem'
import { notPaid } from './dueItemParts'
import { paysItem } from './dueSaves'
import { onePressPayment } from './onePress'

/** A row whose bill is being read for the press on it. */
export interface DuePress {
  key: string
  entryId: number
}

/** A payment of the date, or an Undo of the bill's last one, that the server never answered: it may be recorded. */
const isUnanswered = ({ form, targetId, status, error, draft }: OutboxEntry, { entryId, occurrenceDate }: RecordAction): boolean => {
  if (form !== DUE_ENTRY_FORM || targetId !== entryId || status !== 'failed' || !error?.retryable) return false
  const day = (draft as MarkPaidDraft | null)?.occurrenceDate ?? null
  return day === null || day === occurrenceDate
}

/**
 * Mark paid in one press (STU-1020). The bill is read afresh, and recorded at once when it is certain what the form
 * would send; otherwise the form opens. `onPresses` is told the rows that are being read, which take no press meanwhile
 * and say "Saving…". Whoever leaves before anything was sent is told that nothing was.
 */
export function useOnePress(onPresses: (presses: readonly DuePress[]) => void, openForm: (item: DueItem, action: RecordAction) => void) {
  const store = useStore<RootState>()
  const dispatch = useDispatch<AppDispatch>()
  const say = useToast()
  const reads = useRef(new Map<string, { press: DuePress; name: string; abort: () => void }>())
  const show = () => onPresses([...reads.current.values()].map(({ press }) => press))

  const leave = () => {
    const [first] = reads.current.values()
    if (first === undefined) return
    const names = [...reads.current.values()].map(({ name }) => name)
    for (const { abort } of reads.current.values()) abort()
    reads.current.clear()
    show()
    say(names.map(notPaid).join(' '))
  }
  useOnGone(leave)

  return async (item: DueItem, action: RecordAction): Promise<void> => {
    if (reads.current.has(item.key)) return
    /** Whether something else about the bill is on its way or in doubt. Once the row has said "Saving…", that is said. */
    const blocked = (began: boolean): boolean => {
      const { entries } = store.getState().outbox
      if (entries.some((entry) => isUnanswered(entry, action))) {
        say(`${item.name} isn't confirmed yet. Choose Retry or Discard on its message first.`)
        return true
      }
      if (!entries.some((entry) => paysItem(entry, item))) return false
      if (began) say(notPaid(item.name))
      return true
    }
    if (blocked(false)) return
    // What it doesn't show can't be confirmed, whatever the server says.
    if (item.shows === undefined) return openForm(item, action)

    const { entryId, occurrenceDate } = action
    const read = dispatch(readBillNow.initiate({ entryId, occurrenceDate }, { track: false }))
    const own = { press: { key: item.key, entryId }, name: item.name, abort: () => read.abort() }
    reads.current.set(item.key, own)
    show()
    const { data } = await read
    // The person has left.
    if (reads.current.get(item.key) !== own) return
    const done = () => {
      reads.current.delete(item.key)
      show()
    }
    // As when Undo of the date before was pressed meanwhile.
    if (blocked(true)) return done()
    // Nothing is sent behind a window that was opened meanwhile, and no form opens over it.
    if (topDialog() !== undefined) {
      done()
      return say(notPaid(item.name))
    }
    const payment = data === undefined ? null : onePressPayment(occurrenceDate, item.shows, data)
    if (payment === null || data?.account == null) {
      done()
      return openForm(item, action)
    }
    const { id, name, currency } = data.account
    const draft = buildMarkPaidDraft({
      entryId, name: item.name, occurrenceDate, action: action.action, day: null, amount: null, received: '', chargeCurrency: currency,
      payFrom: { shown: false, pick: null, makeEntryAccount: false, entryAccountId: id }, checked: true,
    })
    const save = dueAction(DUE_ENTRY_FORM, entryId, `Recording "${item.name}"…`, item.name, `budget-entries/${entryId}/materialize`, draft, payment)
    dispatch(outboxActions.enqueued({ ...save, onePress: { id, name, undo: undoOf(entryId, item.name, save.clientId) } }))
    done()
  }
}
