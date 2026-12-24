// The one form for a new entry, in the app's frame (STU-990), so it opens over any page and outlives a move between
// them. This part is always there and light: it holds what was asked for, a press or a refused save's Edit, and brings
// in the form (transactions/NewEntryForm.tsx, a file of its own) and what it reads only then.
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import { EntryFormAskedContext, EntryFormContext } from '../hooks/useEntryForm'
import type { EntryFormButton } from '../hooks/useEntryForm'
import { useOnLeave } from '../hooks/useOnLeave'
import { useLatestRef } from '../hooks/useRequestGeneration'
import { useToast } from '../hooks/useToast'
import type { AppDispatch, RootState } from '../store'
import { outboxActions } from '../store/outbox'
import { isNewEntry } from '../store/outboxForms'
import { pageCode } from '../store/pageCode'
import { onDialogOpened } from './openDialogs'

/** What the form is asked to open with: nothing typed yet, or the draft of the refused save whose Edit was pressed. */
export type EntryFormRequest = 'new' | 'draft'

const formCode = pageCode(() => import('./transactions/NewEntryForm').then(({ NewEntryForm }) => NewEntryForm))
const fetchForm = () => void formCode.ask()

/** The refused new entry whose Edit was pressed, until it is answered. */
const draftAsked = ({ outbox: { editRequest, entries } }: RootState): string | null => {
  const entry = editRequest === null ? undefined : entries.find((e) => e.clientId === editRequest)
  return entry && isNewEntry(entry) ? entry.clientId : null
}
/** The change whose Edit was pressed, until its page answers. */
const changeAsked = ({ outbox: { editRequest, entries } }: RootState): string | null =>
  entries.find((e) => e.clientId === editRequest && e.form === 'transaction' && !isNewEntry(e))?.clientId ?? null
/** The change whose Load the latest was pressed, until its page answers. */
const latestAsked = ({ outbox }: RootState): string | null => outbox.latestRequest?.clientId ?? null

interface EntryFormHostProps {
  pressed: boolean
  draftId: string | null
  onAnswered: () => void
}

function EntryFormHost({ pressed, draftId, onAnswered }: EntryFormHostProps) {
  const { page: Form } = useSyncExternalStore(formCode.subscribe, formCode.snapshot)
  const dispatch = useDispatch<AppDispatch>()
  const say = useToast()
  // A draft wins over an empty form, and answers both, whichever was pressed first.
  const request: EntryFormRequest | null = draftId !== null ? 'draft' : pressed ? 'new' : null
  useEffect(() => {
    if (draftId !== null && pressed) onAnswered()
  }, [draftId, pressed, onAnswered])

  // Nothing is read for the form until it is first asked for. From then on it stays, so that a save which ends after it
  // closed still counts towards the recent picks.
  const [started, setStarted] = useState(false)
  if (request !== null && !started) setStarted(true)

  // The draft stays in its toast, with its Edit.
  const cancel = useCallback(() => {
    onAnswered()
    if (draftId !== null) dispatch(outboxActions.editCancelled(draftId))
  }, [dispatch, draftId, onAnswered])
  const fail = useCallback(
    (why: string) => {
      cancel()
      say(why)
    },
    [cancel, say],
  )
  // Whoever leaves before the form is there does not meet it on the next page.
  useOnLeave(cancel)
  // Nor does it take the place of what they opened since. What was open at the press is replaced, as they asked.
  useEffect(() => (request === null ? undefined : onDialogOpened(cancel)), [request, cancel])

  // A change waits for its page to answer. Of that and this form, the one asked for last is the one that opens.
  const changeId = useSelector(changeAsked)
  const latestId = useSelector(latestAsked)
  const waitingChange = useLatestRef({ changeId, latestId })
  const cancelForm = useLatestRef(cancel)
  useEffect(() => {
    if (request === null) return
    const waiting = waitingChange.current
    if (waiting.changeId !== null) dispatch(outboxActions.editCancelled(waiting.changeId))
    if (waiting.latestId !== null) dispatch(outboxActions.latestCancelled(waiting.latestId))
  }, [request, waitingChange, dispatch])
  useEffect(() => {
    if (changeId !== null || latestId !== null) cancelForm.current()
  }, [changeId, latestId, cancelForm])

  useEffect(() => {
    if (request === null) return
    let waiting = true
    void formCode.ask()?.then(() => {
      if (waiting && formCode.snapshot().page === undefined) fail('The form could not be loaded. Check your connection, then reload.')
    })
    return () => {
      waiting = false
    }
  }, [request, fail])

  const noLookups = useCallback(() => fail('Your accounts and categories could not be loaded. Check your connection, then try again.'), [fail])
  return started && Form ? <Form request={request} onOpened={onAnswered} onFailed={noLookups} /> : null
}

/** `userId`: each person signed in has a form of their own, so nothing typed or asked for passes to the next. */
export function EntryFormProvider({ userId, children }: { userId: number | undefined; children: ReactNode }) {
  const [pressedBy, setPressedBy] = useState<number>()
  const button = useMemo<EntryFormButton>(
    () => ({ onClick: () => setPressedBy(userId), onHoverStart: fetchForm, onFocus: fetchForm, onPressStart: fetchForm }),
    [userId],
  )
  const onAnswered = useCallback(() => setPressedBy(undefined), [])
  const pressed = userId !== undefined && pressedBy === userId
  const draftId = useSelector(draftAsked)
  return (
    <EntryFormContext.Provider value={button}>
      <EntryFormAskedContext.Provider value={pressed || draftId !== null}>{children}</EntryFormAskedContext.Provider>
      {userId !== undefined && <EntryFormHost key={userId} pressed={pressed} draftId={draftId} onAnswered={onAnswered} />}
    </EntryFormContext.Provider>
  )
}
