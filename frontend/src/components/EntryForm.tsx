// The one form for a new entry, in the app's frame (STU-990), so it opens over any page and outlives a move between
// them. This part is always there and light: it holds what was asked for, a press or a refused save's Edit, and brings
// in the form (transactions/NewEntryForm.tsx, a file of its own) and what it reads only then. A press is answered at
// once, by a dialog that holds the form's place until it can open (EntryFormWait.tsx).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactNode } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import { useRouterState } from '@tanstack/react-router'
import { changesTransaction } from '@tally-trace/shared'
import { EntryFormAskedContext, EntryFormContext } from '../hooks/useEntryForm'
import type { EntryFormButton } from '../hooks/useEntryForm'
import { useOnLeave } from '../hooks/useOnLeave'
import { useLatestRef } from '../hooks/useRequestGeneration'
import { useToast } from '../hooks/useToast'
import type { AppDispatch, RootState } from '../store'
import { useGetAccountsQuery, useGetCategoriesQuery } from '../store/api'
import type { Account, PaginatedResponse } from '../store/api'
import { outboxActions } from '../store/outbox'
import { isNewEntry } from '../store/outboxForms'
import { pageCode } from '../store/pageCode'
import { CODE_FAILED, EntryFormWait, LISTS_FAILED } from './EntryFormWait'
import type { EntryFormStep } from './EntryFormWait'
import { leaveEntryForms } from './entryFormMoves'
import { onDialogOpened, topDialog } from './openDialogs'

/** What the form is asked to open with: nothing typed yet, or the draft of the refused save whose Edit was pressed. */
type EntryFormRequest = 'new' | 'draft'
/** Why the form asked for can't open. */
interface Refusal {
  request: EntryFormRequest
  why: Exclude<EntryFormStep, 'loading'>
}

/** Whether the form has an account to offer: the ones it lists are those the person may add to. */
const offersOne = (accounts: PaginatedResponse<Account> | undefined): boolean => accounts?.items.some((account) => account.permissions.can_add_transactions) === true

const formCode = pageCode(() => import('./transactions/NewEntryForm').then(({ NewEntryForm }) => NewEntryForm))
const fetchForm = () => void formCode.ask()

/** The refused new entry whose Edit was pressed, until it is answered. */
const draftAsked = ({ outbox: { editRequest, entries } }: RootState): string | null => {
  const entry = editRequest === null ? undefined : entries.find((e) => e.clientId === editRequest)
  return entry && isNewEntry(entry) ? entry.clientId : null
}
/** The change whose Edit was pressed, until its page answers. */
const changeAsked = ({ outbox: { editRequest, entries } }: RootState): string | null =>
  entries.find((e) => e.clientId === editRequest && changesTransaction(e.form) && !isNewEntry(e))?.clientId ?? null
/** The change whose Load the latest was pressed, until its page answers. */
const latestAsked = ({ outbox }: RootState): string | null => outbox.latestRequest?.clientId ?? null

interface EntryFormHostProps {
  pressed: boolean
  draftId: string | null
  onAnswered: () => void
  /** Where the focus goes when what Add opened closes. */
  returnFocus: () => HTMLElement | null | undefined
}

function EntryFormHost({ pressed, draftId, onAnswered, returnFocus }: EntryFormHostProps) {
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
  // The same reads as the form's own, so they are asked for once.
  const accounts = useGetAccountsQuery({ is_active: true, limit: 100, forSelector: true }, { skip: !started })
  const categories = useGetCategoriesQuery({ is_active: true }, { skip: !started })
  const ready = accounts.data !== undefined && categories.data !== undefined
  const canAdd = offersOne(accounts.data)

  // The draft stays in its toast, with its Edit.
  const cancel = useCallback(() => {
    onAnswered()
    if (draftId !== null) dispatch(outboxActions.editCancelled(draftId))
  }, [dispatch, draftId, onAnswered])
  // Whoever leaves before the form is there does not meet it on the next page.
  useOnLeave(cancel)
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  useLayoutEffect(() => leaveEntryForms, [pathname])
  // Nor does it take the place of what they opened since. What was open at the press is replaced, as they asked, and the
  // dialog that waits for the form opened before this listens.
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

  const [refusal, setRefusal] = useState<Refusal | null>(null)
  const refused = refusal !== null && refusal.request === request ? refusal.why : null
  /** How often Try again was pressed. */
  const [attempt, setAttempt] = useState(0)
  const reads = useLatestRef({ accounts, categories })
  useEffect(() => {
    if (request === null) return
    let waiting = true
    const load = async () => {
      await formCode.ask()
      if (!waiting) return
      if (formCode.snapshot().page === undefined) return setRefusal({ request, why: 'code' })
      const enough = (page: PaginatedResponse<Account> | undefined) => (request === 'new' ? offersOne(page) : page !== undefined)
      const now = reads.current
      const [readAccounts, readCategories] = await Promise.all([
        // Joins a read on its way, and asks again for one that failed. With no account to add to, one may have come since.
        enough(now.accounts.data) ? now.accounts : now.accounts.refetch(),
        now.categories.data === undefined ? now.categories.refetch() : now.categories,
      ])
      if (!waiting) return
      const nobody = !enough(readAccounts.data)
      if ((nobody && readAccounts.isError) || readCategories.data === undefined) setRefusal({ request, why: 'lists' })
      else if (nobody) setRefusal({ request, why: 'nobody' })
    }
    void load()
    return () => {
      waiting = false
      setRefusal(null)
    }
  }, [request, attempt, reads])
  // A draft says why in a toast and stays where it was. Add says so in the dialog it opened.
  const failedDraft = request === 'draft' && refused !== null
  useEffect(() => {
    if (!failedDraft) return
    cancelForm.current()
    say(refused === 'code' ? CODE_FAILED : LISTS_FAILED)
  }, [failedDraft, refused, cancelForm, say])

  const opensNew = request === 'new' && Form !== undefined && ready && canAdd
  return (
    <>
      {request === 'new' && !opensNew && (
        <EntryFormWait step={refused ?? 'loading'} onClose={cancel} onTryAgain={() => setAttempt((n) => n + 1)} returnFocus={returnFocus} />
      )}
      {started && Form && <Form opensNew={opensNew} ready={ready} onOpened={onAnswered} returnFocus={returnFocus} />}
    </>
  )
}

/** The Add of the bar on screen. */
const addOnScreen = (): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[data-add-entry]')].find((add) => add.getClientRects().length > 0)

/** `userId`: each person signed in has a form of their own, so nothing typed or asked for passes to the next. */
export function EntryFormProvider({ userId, children }: { userId: number | undefined; children: ReactNode }) {
  const [pressedBy, setPressedBy] = useState<number>()
  const pressedOn = useRef<Element | null>(null)
  const button = useMemo<EntryFormButton>(
    () => ({
      onClick: () => {
        // A dialog that is open is answered first. That includes the one an earlier press opened.
        if (topDialog() !== undefined) return
        pressedOn.current = document.activeElement
        setPressedBy(userId)
      },
      onHoverStart: fetchForm,
      onFocus: fetchForm,
      onPressStart: fetchForm,
    }),
    [userId],
  )
  // Back to the button that was pressed. When it is gone, or the window now has the other bar, to the Add on screen.
  const returnFocus = useCallback(() => {
    const from = pressedOn.current
    if (from === null) return undefined
    return from instanceof HTMLElement && from !== document.body && from.getClientRects().length > 0 ? from : addOnScreen()
  }, [])
  const onAnswered = useCallback(() => setPressedBy(undefined), [])
  const pressed = userId !== undefined && pressedBy === userId
  const draftId = useSelector(draftAsked)
  // A draft's form was opened by no Add: the dialog returns the focus by itself.
  useEffect(() => {
    if (draftId !== null) pressedOn.current = null
  }, [draftId])
  return (
    <EntryFormContext.Provider value={button}>
      <EntryFormAskedContext.Provider value={pressed || draftId !== null}>{children}</EntryFormAskedContext.Provider>
      {userId !== undefined && <EntryFormHost key={userId} pressed={pressed} draftId={draftId} onAnswered={onAnswered} returnFocus={returnFocus} />}
    </EntryFormContext.Provider>
  )
}
