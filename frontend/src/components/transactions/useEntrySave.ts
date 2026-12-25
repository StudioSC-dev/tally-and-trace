// What the entry form does between Save and the server's reply (STU-1004). The entry is in the outbox from the press, so
// nothing can lose it. For a moment the form holds it: it answers for the save itself, and the entry has no toast. It
// lets go when the reply is slow, when it closes, or when the reply is one the toast deals with.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useDispatch, useSelector, useStore } from 'react-redux'
import type { NewOutboxEntry, OutboxEntry } from '@tally-trace/shared'
import { useLatestRef } from '../../hooks/useRequestGeneration'
import type { AppDispatch, RootState } from '../../store'
import { outboxActions } from '../../store/outbox'
import { MOTION, mayMove } from '../../utils/motion'

/** Waits, not animations: how long the form stays for a slow reply, and "Saved" on a button that takes presses again. */
const SLOW_MS = 400
const SAID_MS = 1600

export type SaveButton = 'save' | 'another'

/** The save the form answers for. */
export interface EntrySave {
  id: string
  /** What it is called where the form speaks of it. */
  name: string
  /** The button that says so. */
  button: SaveButton
  /** Whether the form stays for a next entry, instead of closing. */
  stays: boolean
  /** Whether the form takes no changes: they would not be in what was sent. */
  locked: boolean
  /** `saved`: the reply came, and it worked. `unanswered`: none came, so it may have been saved. */
  step: 'saving' | 'saved' | 'unanswered'
}

type Outcome = 'waiting' | 'saved' | 'unanswered' | 'refused' | 'changed' | 'gone'

/** What the outbox says of a save. Being in the queue is no reply. */
export function outcomeOf({ outbox }: Pick<RootState, 'outbox'>, id: string): Outcome {
  if (outbox.completions.some((c) => c.clientId === id)) return 'saved'
  const entry = outbox.entries.find((e) => e.clientId === id)
  if (entry === undefined) return 'gone'
  if (entry.status !== 'failed') return 'waiting'
  if (entry.error?.retryable) return 'unanswered'
  return entry.error?.stale || entry.error?.superseded ? 'changed' : 'refused'
}

interface EntrySaveOptions {
  /** Closes the form. It calls `letGo`. */
  close: () => void
  /** Empties the form for the next entry, but for what was changed since the press. */
  clear: () => void
  /** The server said no: the entry has left the outbox and is the form's again. */
  onRefused: (entry: OutboxEntry) => void
  /** The server said no to an entry the form no longer holds as it was sent: its toast has it, and the form is the next one's. */
  onRefusedAfterChange: () => void
  /** Whether anything was changed since the press. */
  changedSince: () => boolean
}

export function useEntrySave(options: EntrySaveOptions) {
  const dispatch = useDispatch<AppDispatch>()
  const store = useStore<RootState>()
  // The ref is the lock: it holds from the press itself, before anything is drawn. The state is what is drawn.
  const current = useRef<EntrySave | null>(null)
  const [save, setSave] = useState<EntrySave | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const latest = useLatestRef(options)

  const show = useCallback((next: EntrySave | null) => {
    clearTimeout(timer.current)
    current.current = next
    setSave(next)
  }, [])

  /** Forgets the save, whose toast takes over with whatever is true by now. Whatever takes the form away calls this. */
  const letGo = useCallback(() => {
    const last = current.current
    if (last === null) return
    show(null)
    dispatch(outboxActions.released(last.id))
  }, [dispatch, show])
  useEffect(() => letGo, [letGo])

  const settle = useCallback(() => {
    const now = current.current
    if (now?.step !== 'saving') return
    const outcome = outcomeOf(store.getState(), now.id)
    if (outcome === 'saved') {
      show({ ...now, step: 'saved', locked: !now.stays })
      if (now.stays) {
        dispatch(outboxActions.released(now.id))
        latest.current.clear()
        timer.current = setTimeout(() => show(null), SAID_MS)
      } else {
        // Long enough to see the pulse: a timer, so that it also ends where nothing is drawn. With no pulse there is
        // nothing to wait for, but "Saved" is still said first.
        timer.current = setTimeout(() => latest.current.close(), mayMove() ? MOTION.pulse.ms : 0)
      }
    } else if (outcome === 'unanswered') {
      show({ ...now, step: 'unanswered', locked: true })
    } else if (outcome === 'refused' && latest.current.changedSince()) {
      // The outbox has the only copy of what was sent.
      letGo()
      latest.current.onRefusedAfterChange()
    } else if (outcome === 'refused') {
      const entry = store.getState().outbox.entries.find((e) => e.clientId === now.id) as OutboxEntry
      dispatch(outboxActions.editHandled(now.id))
      letGo()
      latest.current.onRefused(entry)
    } else if (outcome === 'changed') {
      latest.current.close()
    } else if (outcome === 'gone') {
      letGo()
    }
  }, [dispatch, latest, letGo, show, store])
  const outbox = useSelector((state: RootState) => state.outbox)
  useEffect(settle, [outbox, save, settle])

  const wait = useCallback(
    (next: EntrySave) => {
      show(next)
      timer.current = setTimeout(() => {
        // The reply may be here and not yet drawn.
        settle()
        if (current.current?.step !== 'saving') return
        if (next.stays) {
          letGo()
          latest.current.clear()
        } else {
          latest.current.close()
        }
      }, SLOW_MS)
    },
    [latest, letGo, settle, show],
  )

  /** Queues the entry and holds it. */
  const begin = useCallback(
    (entry: NewOutboxEntry, name: string, button: SaveButton) => {
      // First, so that its toast never shows.
      dispatch(outboxActions.held(entry.clientId))
      dispatch(outboxActions.enqueued(entry))
      const stays = button === 'another'
      wait({ id: entry.clientId, name, button, stays, locked: !stays, step: 'saving' })
    },
    [dispatch, wait],
  )

  /**
   * Whether a press may make a new entry. After no answer it sends the last one again instead, unchanged and with its
   * own key, so it can't be made twice.
   */
  const takesPress = useCallback(
    (button: SaveButton): boolean => {
      const now = current.current
      if (now === null) return true
      if (now.step === 'saved' && now.stays) {
        show(null)
        return true
      }
      if (now.step === 'unanswered') {
        dispatch(outboxActions.retried(now.id))
        // What was typed for the next entry before the form stopped taking changes is not closed away.
        wait({ ...now, button, stays: button === 'another' || latest.current.changedSince(), step: 'saving' })
      }
      return false
    },
    [dispatch, latest, show, wait],
  )

  const isLocked = useCallback(() => current.current?.locked === true, [])
  const isSaving = useCallback(() => current.current?.step === 'saving', [])
  return { save, begin, takesPress, letGo, isLocked, isSaving }
}
