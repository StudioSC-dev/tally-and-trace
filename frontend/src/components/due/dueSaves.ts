import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import { HELD_PAYMENT_FORM } from '@tally-trace/shared'
import type { OutboxEntry } from '@tally-trace/shared'
import type { AppDispatch, RootState } from '../../store'
import { outboxActions } from '../../store/outbox'
import type { RowSave, RowSaving } from '../../store/outbox'
import { CARD_PAY_FORM, DUE_ENTRY_FORM } from '../../store/outboxForms'
import type { MarkPaidDraft } from '../../store/outboxForms'
import { MOTION, mayMove } from '../../utils/motion'
import type { DueSaveState } from './DueButton'
import { SAVED_WORDS } from './dueItemParts'
import type { DueItem } from './dueItem'

const onItsWay = (entry: OutboxEntry): boolean => entry.status !== 'failed'

/** Whether a save is a payment of the item, for any of its dates: until it is answered the row takes no press. */
export function paysItem(entry: OutboxEntry, item: DueItem): boolean {
  if (!onItsWay(entry) || entry.targetId === undefined) return false
  if (entry.form === DUE_ENTRY_FORM) return item.entryId === entry.targetId
  if (entry.form === CARD_PAY_FORM) return item.cardId === entry.targetId
  return (entry.form === HELD_PAYMENT_FORM || entry.form === 'transaction') && (item.transaction?.id ?? item.heldId) === entry.targetId
}

/**
 * The row that speaks for a payment on its way, and what it says once it is recorded. For a recurring entry that is the
 * row of the date it pays, or else the row of missed dates that is known to have it. Without one, as for a later date
 * picked in the form, the toast speaks for it: a row that may still be owed never says "Paid". Undo has its toast alone.
 */
export function rowOfSave(entry: OutboxEntry, items: readonly DueItem[]): RowSaving | null {
  if (entry.kind === 'delete') return null
  const own = items.filter((item) => paysItem(entry, item))
  if (entry.form === DUE_ENTRY_FORM) {
    const draft = entry.draft as MarkPaidDraft | null
    const day = draft?.occurrenceDate ?? null
    const item =
      day === null
        ? (own.find((of) => of.kind === 'missed') ?? own[0])
        : (own.find((of) => of.actions.some((action) => action.does === 'record' && action.occurrenceDate === day)) ?? own.find((of) => of.missedDays?.includes(day)))
    return item ? { clientId: entry.clientId, key: item.key, word: draft?.action ? SAVED_WORDS[draft.action] : SAVED_WORDS.posted } : null
  }
  if (entry.form !== CARD_PAY_FORM && entry.form !== HELD_PAYMENT_FORM) return null
  return own[0] ? { clientId: entry.clientId, key: own[0].key, word: entry.form === CARD_PAY_FORM ? SAVED_WORDS.mark_paid : SAVED_WORDS.posted } : null
}

interface ShownList<T> {
  /** The rows on the screen. */
  items: readonly T[]
  /** Which part of the list they are, such as its filter and page. */
  view: string
  /** The read the rows come from, by its request's id; undefined while one is out or after one failed. */
  answer: string | undefined
  /** How many of the rows are on the screen, when the last ones aren't: those say nothing of a payment. */
  first?: number | undefined
}

const NO_SAVES: readonly RowSave[] = []

export interface DueSaves<T = DueItem> {
  /** The rows to draw: those of the list, or for a moment those that a payment was just recorded on. */
  items: readonly T[]
  /** The rows stand still: the new list shows once every row has said its word for the pulse's time. */
  still: boolean
  stateOf: (item: DueItem) => DueSaveState
}

/**
 * The payments that the shown rows speak for (STU-993). While one is on its way its row says "Saving…". On the server's
 * yes the row says what was recorded, for the pulse's 480 ms and until the new list is there, whichever is later; until
 * then the shown rows stand still, so that no other one moves under the pointer. The time is an ordinary timer, and with
 * animations off there is none. Rows no longer on the screen say nothing: the toast's check pulses instead.
 */
export function useDueSaves<T extends DueItem>({ items: listed, view, answer, first }: ShownList<T>): DueSaves<T> {
  const dispatch = useDispatch<AppDispatch>()
  const entries = useSelector((state: RootState) => state.outbox.entries)
  const onRows = useSelector((state: RootState) => state.outbox.onRows)
  const [held, setHeld] = useState<{ view: string; items: readonly T[]; answer: string | undefined } | null>(null)
  // The payments whose word has had its time.
  const [over, setOver] = useState<ReadonlySet<string>>(() => new Set())

  const said = useMemo(() => {
    const own = onRows.filter((save) => save.outcome !== undefined && save.view === view)
    return own.length > 0 ? own : NO_SAVES
  }, [onRows, view])
  // The list as it was at the answer: it is read again only after that, so this render still has the old one.
  const holding = said.length > 0
  if (holding && held?.view !== view) setHeld({ view, items: listed, answer })
  if (!holding && held !== null) setHeld(null)
  const items = holding && held?.view === view ? held.items : listed

  const saving = useMemo(
    () => {
      const shown = first === undefined ? items : items.slice(0, first)
      return entries.flatMap((entry) => (onItsWay(entry) ? (rowOfSave(entry, shown) ?? []) : []))
    },
    [entries, items, first],
  )
  // Before the page is drawn, and well before any answer, so that the toast knows whether a row pulses.
  const known = useMemo(() => JSON.stringify([view, saving]), [view, saving])
  useLayoutEffect(() => {
    const [of, rows] = JSON.parse(known) as [string, RowSaving[]]
    dispatch(outboxActions.rowsSpeakFor({ view: of, saving: rows }))
  }, [known, dispatch])
  useLayoutEffect(() => () => void dispatch(outboxActions.rowsSpeakFor({ view: '', saving: [] })), [dispatch])

  const saidIds = said.map((save) => save.clientId).join(' ')
  useEffect(() => {
    if (saidIds === '') return
    const ids = saidIds.split(' ')
    const done = () => setOver((prev) => new Set([...prev, ...ids]))
    if (!mayMove()) {
      done()
      return
    }
    const timer = window.setTimeout(done, MOTION.pulse.ms)
    return () => window.clearTimeout(timer)
  }, [saidIds])

  const listIsNew = answer !== undefined && answer !== held?.answer
  const upToDate = holding && listIsNew && said.every((save) => save.drained && over.has(save.clientId))
  useLayoutEffect(() => {
    if (upToDate) dispatch(outboxActions.rowsUpToDate(saidIds.split(' ')))
  }, [upToDate, saidIds, dispatch])

  const stateOf = useCallback(
    (item: DueItem): DueSaveState => {
      if (saving.some((save) => save.key === item.key)) return { phase: 'saving' }
      const save = said.find((of) => of.key === item.key)
      if (save === undefined) return { phase: 'ready' }
      return save.outcome === 'already' ? { phase: 'said', word: 'Already paid', pulses: false } : { phase: 'said', word: save.word, pulses: true }
    },
    [saving, said],
  )
  return { items, still: holding, stateOf }
}
