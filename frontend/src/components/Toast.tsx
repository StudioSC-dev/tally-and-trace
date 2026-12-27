import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useDispatch, useSelector, useStore } from 'react-redux'
import { useNavigate, useRouter } from '@tanstack/react-router'
import type { OutboxEntry, Transaction } from '@tally-trace/shared'
import { ToastContext } from '../hooks/useToast'
import type { AppDispatch, RootState } from '../store'
import { newOutboxId, outboxActions } from '../store/outbox'
import { OUTBOX_FORMS, accountTarget, entryOpenerAccountId, isNewEntry } from '../store/outboxForms'
import type { OutboxEditTarget, OutboxFormHandlers } from '../store/outboxForms'
import { formIsOpen } from '../store/pageMoves'
import { MOTION, mayMove, move, pulse } from '../utils/motion'
import { ALREADY_PAID } from '../utils/paymentWords'
import { ownChangePending, readLatestToOpen, readLatestTransaction } from '../utils/latestRead'
import { Spinner } from './Loading'
import { Button } from './Button'
import { DOUBLE_PRESS_MS } from './doublePress'
import { Icon } from './Icon'
import { focusOpenDialog, withNothingUnsaved } from './openDialogs'

// The in-app toast stack. Two sources share it:
// - `useToast(message)` (STU-410): one message at a time, for an outcome with no dialog or form
//   to hold it; it stays until dismissed, and a newer one replaces it.
// - The save outbox (STU-605): one toast per background save. Its first line says the state, its second what was saved.
//   It turns in place from "Saving…" to "Saved" (gone after 6 s, with View and Undo) or to a failure that stays until
//   acted on (Retry, Edit, Discard). A change made from an outdated copy (STU-973) offers Load the latest and Save mine
//   anyway in place of Retry and Edit. A save that the open entry form still answers for has no toast yet (STU-1004).
// A toast rises as it arrives, and moves no more: a save that succeeds pulses its check, unless its form did.
// Newest at the bottom; at most four are shown, the rest behind "+N more". It lives in Layout,
// so it outlasts a move between pages. Its mobile bottom offset is the tab bar clearance (6rem)
// plus the device safe-area inset, since BottomNav pads itself by that inset.
// The stack stays above the dialogs, so a failure can be acted on while one is open. The page and
// every dialog overlay keep room under their content for it (`--toast-room`, STU-629): see
// index.css for the overlays. It is drawn on <body> and marked for React Aria, which would
// otherwise switch it off with the rest of the page while a dialog is open.

/** How long a "Saved" toast stays from when it is first on screen. */
export const SAVED_TOAST_MS = 6000
/** Toasts shown before the rest fold into "+N more". */
export const MAX_VISIBLE_TOASTS = 4
/** Space kept between the last content and the top of the stack, in px. */
export const TOAST_ROOM_GAP_PX = 8

type Variant = 'info' | 'pending' | 'success' | 'error'

interface Action {
  label: string
  testId: string
  onClick: () => void
  disabled?: boolean
}

interface Item {
  key: string
  seq: number
  variant: Variant
  /** What became of the save, in words. */
  state?: string
  message: string
  /** Why the last try at one of its actions did nothing. */
  note?: string | undefined
  actions: Action[]
  onDismiss: (() => void) | null
  clientId?: string
}

const VARIANT_CLASSES: Record<Variant, string> = {
  info: 'border-line',
  pending: 'border-line',
  success: 'border-ok',
  error: 'border-danger',
}

const STATE_OF: Record<Variant, string> = { info: 'info', pending: 'pending', success: 'saved', error: 'failed' }

const verb = (kind: OutboxEntry['kind']) => (kind === 'delete' ? 'delete' : 'save')

function failureMessage(entry: OutboxEntry): string {
  const error = entry.error
  if (error?.notConfirmed || error?.superseded || error?.stale) return `"${entry.description}": ${error.message}`
  return `Couldn't ${verb(entry.kind)} "${entry.description}": ${error?.message ?? 'Something went wrong.'}`
}

/** What the save was of, and the amount where it has one. A description made up from the amount says it already. */
function savedOf({ description, display }: Pick<OutboxEntry, 'description' | 'display'>): string {
  const amount = display?.amount
  return !amount || description.endsWith(amount) ? description : `${description} · ${amount}`
}

const stateOf = (entry: OutboxEntry): string => {
  if (entry.status !== 'failed') return entry.kind === 'delete' ? 'Deleting…' : 'Saving…'
  return entry.error?.retryable ? 'Not confirmed' : 'Not saved'
}

/** What goes with the state's words: a spinner, a check or a warning, in the same room. `onSaved` is told once a check shows. */
function StateIcon({ variant, onSaved }: { variant: Variant; onSaved: (check: Element) => void }) {
  const check = useRef<HTMLSpanElement>(null)
  const told = useRef(onSaved)
  const saved = variant === 'success'
  useLayoutEffect(() => {
    if (saved && check.current) told.current(check.current)
  }, [saved])
  return (
    <span className={`flex h-5 w-5 shrink-0 items-center justify-center ${saved ? 'text-ok' : variant === 'error' ? 'text-danger' : ''}`}>
      {variant === 'pending' && <Spinner size="sm" />}
      {variant === 'error' && <Icon name="warning" />}
      {saved && (
        <span ref={check} className="inline-flex" data-saved-check="">
          <Icon name="check" />
        </span>
      )}
    </span>
  )
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const dispatch = useDispatch<AppDispatch>()
  const store = useStore<RootState>()
  const navigate = useNavigate()
  const router = useRouter()
  const entries = useSelector((state: RootState) => state.outbox.entries)
  const completions = useSelector((state: RootState) => state.outbox.completions)
  const lockedRows = useSelector((state: RootState) => state.outbox.lockedRows)
  const held = useSelector((state: RootState) => state.outbox.held)
  const [info, setInfo] = useState<{ id: number; seq: number; message: string } | null>(null)
  const [expanded, setExpanded] = useState(false)
  // The stack element, once shown, so its height can be reported to the page (STU-629).
  const [stackEl, setStackEl] = useState<HTMLDivElement | null>(null)
  // Each toast's place in the stack, by key, fixed when first seen: a save's toast keeps its
  // place as it turns from pending to saved or failed.
  const order = useRef(new Map<string, number>())
  const nextSeq = useRef(0)
  const seqOf = (key: string) => {
    let seq = order.current.get(key)
    if (seq === undefined) {
      nextSeq.current += 1
      seq = nextSeq.current
      order.current.set(key, seq)
    }
    return seq
  }
  // "Saved" toasts already timed out or dismissed.
  const [hiddenSaved, setHiddenSaved] = useState<ReadonlySet<string>>(new Set())
  const timers = useRef(new Map<string, { timer: ReturnType<typeof setTimeout>; from: number }>())
  // Outdated changes whose row is being read again, and why the last read of each did nothing (STU-973).
  const [readingLatest, setReadingLatest] = useState<ReadonlySet<string>>(new Set())
  const [latestNotes, setLatestNotes] = useState<ReadonlyMap<string, string>>(new Map())
  // The outdated change whose Load the latest waits for an open form to close, by client id.
  const [heldLatest, setHeldLatest] = useState<string | null>(null)

  const show = useCallback((message: string) => {
    nextSeq.current += 1
    setInfo({ id: nextSeq.current, seq: nextSeq.current, message })
  }, [])

  const hideSaved = useCallback((clientId: string) => {
    setHiddenSaved((prev) => (prev.has(clientId) ? prev : new Set([...prev, clientId])))
  }, [])

  // A toast rises once, when it is first on screen, and its check pulses once. Folding and unfolding the stack does neither again.
  const arrived = useRef(new Set<string>())
  const arrive = useCallback((toast: HTMLDivElement | null) => {
    const key = toast?.dataset.toastKey
    if (!toast || key === undefined || arrived.current.has(key)) return
    arrived.current.add(key)
    if (mayMove()) move(toast, [{ translate: `0 ${MOTION.toast.rise}px`, opacity: 0 }, { translate: '0 0', opacity: 1 }], MOTION.toast)
  }, [])
  const pulsed = useRef(new Set<string>())
  const pulseOnce = (clientId: string, check: Element) => {
    if (pulsed.current.has(clientId)) return
    pulsed.current.add(clientId)
    const { completions: done, answered } = store.getState().outbox
    // A delete is no success to cheer, nor is a bill someone else paid, and a save that its form pulsed for has had its one.
    if (answered.includes(clientId) || done.some((c) => c.clientId === clientId && (c.kind === 'delete' || c.alreadyPaid))) return
    pulse(check, MOTION.pulse.check)
  }
  // Room the page keeps under its content while the stack is up (STU-629): the distance from the
  // bottom of the viewport to the top of the stack, as `--toast-room` on <html>. Layout's <main>
  // pads its bottom with it, so a list scrolled to its end clears the stack. Removed with the stack.
  const measure = useCallback(() => {
    if (!stackEl) return
    // A stack scrolls only when it is taller than its box, because a scroller cuts off its toasts' shadow.
    // Read from where the last one is laid out: one still rising is drawn lower, which would count as taller.
    const last = stackEl.lastElementChild as HTMLElement
    stackEl.style.overflowY = last.offsetTop + last.offsetHeight > stackEl.clientHeight + 1 ? 'auto' : ''
    const root = document.documentElement
    const top = stackEl.getBoundingClientRect().top
    root.style.setProperty('--toast-room', `${Math.max(0, Math.ceil(root.clientHeight - top)) + TOAST_ROOM_GAP_PX}px`)
  }, [stackEl])
  // After every change too: a stack already at its full height grows inside without changing size.
  useEffect(measure)
  useEffect(() => {
    if (!stackEl) return
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(stackEl)
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', measure)
      document.documentElement.style.removeProperty('--toast-room')
    }
  }, [stackEl, measure])
  // A toast that goes while its button has focus gives the focus back to the open dialog, so the next Escape reaches it.
  const focused = useRef(false)
  useEffect(() => {
    if (!focused.current || document.activeElement !== document.body) return
    focused.current = false
    focusOpenDialog()
  })
  // Unfolded once, the stack folds again when it is short enough.
  const fits = entries.length + completions.length + (info ? 1 : 0) <= MAX_VISIBLE_TOASTS
  useEffect(() => {
    if (fits) setExpanded(false)
  }, [fits])
  useEffect(() => {
    const all = timers.current
    return () => {
      for (const { timer } of all.values()) clearTimeout(timer)
    }
  }, [])

  // Already on the form's page, its search, filters and scroll stay (STU-971): the row is in the To date list, and the
  // highlight or the form decides what is in view. From another page, the form's page is opened like any other.
  // On Plans the forms are the due list's, which is on the Recurring tab.
  const toForm = (to: OutboxFormHandlers['path']) => {
    const section = to === '/allocations' ? { tab: 'recurring' } : { view: undefined }
    if (router.state.location.pathname !== to) return { to, search: section as never }
    return { to, state: { keepScroll: true }, search: { ...router.state.location.search, ...section } as never }
  }

  // Opens the page a form is on: an account's page, or the form's own.
  const goToForm = (path: OutboxFormHandlers['path'], target: OutboxEditTarget | null) => {
    if (target === null || target.to === '/allocations') {
      void navigate(toForm(target?.to ?? path))
    } else if (router.state.location.pathname !== `/accounts/${target.params.accountId}`) {
      // Already on that account page (on any page of its list): the form opens over it as it is.
      void navigate({ to: target.to, params: target.params })
    }
  }

  // Reads the row an outdated change is about, then hands it on; a failed read is said in the toast, which stays.
  const withLatest = async (
    entry: OutboxEntry,
    readRow: (id: number) => ReturnType<typeof readLatestTransaction>,
    use: (transaction: Transaction) => string | null,
  ) => {
    const { clientId, targetId } = entry
    if (targetId === undefined || readingLatest.has(clientId)) return
    const note = (text: string | null) =>
      setLatestNotes((prev) => {
        const next = new Map(prev)
        if (text === null) next.delete(clientId)
        else next.set(clientId, text)
        return next
      })
    note(null)
    setReadingLatest((prev) => new Set([...prev, clientId]))
    const read = await readRow(targetId)
    setReadingLatest((prev) => new Set([...prev].filter((id) => id !== clientId)))
    note('error' in read ? read.error : use(read.transaction))
  }
  // Not over an open form, nor while a change of the same row is on its way: what was read would be outdated again.
  const mustWait = (entry: OutboxEntry) =>
    formIsOpen() || (entry.targetId !== undefined && ownChangePending(store.getState(), entry.targetId))
  const loadLatest = (entry: OutboxEntry, path: OutboxFormHandlers['path']) =>
    withLatest(entry, (id) => readLatestToOpen(dispatch, store, id), (transaction) => {
      // Discarded, superseded or sent again while the row was being read: there is nothing to open, here or elsewhere.
      if (!store.getState().outbox.entries.some((e) => e.clientId === entry.clientId && e.error?.stale)) return null
      if (mustWait(entry)) {
        setHeldLatest(entry.clientId)
        return null
      }
      const accountId = entryOpenerAccountId(entry)
      dispatch(outboxActions.latestRequested({ clientId: entry.clientId, accountId, transaction }))
      goToForm(path, accountId === null ? (OUTBOX_FORMS[entry.form]?.editTarget?.(entry.draft) ?? null) : accountTarget(accountId))
      return null
    })
  // A held Load the latest goes on once nothing is in its way, and reads the row again.
  useEffect(() => {
    if (heldLatest === null) return
    const entry = entries.find((e) => e.clientId === heldLatest)
    const path = entry && OUTBOX_FORMS[entry.form]?.path
    // Discarded, sent again or superseded meanwhile: there is nothing left to open.
    if (!entry?.error?.stale || path === undefined) {
      setHeldLatest(null)
      return
    }
    const goOn = () => {
      if (mustWait(entry)) return
      watcher.disconnect()
      setHeldLatest(null)
      void loadLatest(entry, path)
    }
    const watcher = new MutationObserver(goOn)
    watcher.observe(document.body, { childList: true, subtree: true })
    goOn()
    return () => watcher.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the helpers are read as they are
  }, [heldLatest, entries, lockedRows])
  const saveAnyway = (entry: OutboxEntry) => {
    // The later choice counts: a Load the latest still waiting for a form to close, or for its page to load, is dropped.
    setHeldLatest((held) => (held === entry.clientId ? null : held))
    dispatch(outboxActions.latestCancelled(entry.clientId))
    return withLatest(entry, (id) => readLatestTransaction(dispatch, id), (transaction) => {
      // The version is left out only of a row the reader may no longer change. A delete checks its own right too: the
      // server answers a refused one as already gone, which would read as deleted.
      if (transaction.updated_at === undefined || (entry.kind === 'delete' && !transaction.permissions.can_delete)) {
        return 'You can no longer change this entry.'
      }
      dispatch(outboxActions.resent({ clientId: entry.clientId, version: transaction.updated_at, idempotencyKey: newOutboxId() }))
      return null
    })
  }

  const items: Item[] = []
  if (info) {
    items.push({
      key: `info:${info.id}`,
      seq: info.seq,
      variant: 'info',
      message: info.message,
      actions: [],
      onDismiss: () => setInfo(null),
    })
  }
  for (const entry of entries) {
    // A bill paid in one press says so on its row, until its toast is there.
    if (entry.clientId === held || (entry.onePress && entry.status !== 'failed' && !order.current.has(entry.clientId))) continue
    const handlers = OUTBOX_FORMS[entry.form]
    const failed = entry.status === 'failed'
    const stale = failed && entry.error?.stale === true
    const actions: Action[] = []
    if (stale) {
      const disabled = readingLatest.has(entry.clientId)
      if (handlers) {
        actions.push({ label: 'Load the latest', testId: 'save-toast-load-latest', disabled, onClick: () => void loadLatest(entry, handlers.path) })
      }
      actions.push({
        label: entry.kind === 'delete' ? 'Delete anyway' : 'Save mine anyway',
        testId: 'save-toast-save-anyway',
        disabled,
        onClick: () => void saveAnyway(entry),
      })
    }
    if (failed && entry.error?.retryable) {
      actions.push({ label: 'Retry', testId: 'save-toast-retry', onClick: () => dispatch(outboxActions.retried(entry.clientId)) })
    }
    // Edit only for a refusal: after an unknown outcome the save may have landed, so the safe
    // choices are Retry (same key) and Discard.
    if (failed && !stale && entry.error && !entry.error.retryable && handlers && entry.draft !== null) {
      actions.push({
        label: 'Edit',
        testId: 'save-toast-edit',
        onClick: () => {
          // It opens in place of what is open.
          withNothingUnsaved(() => {
            dispatch(outboxActions.editRequested(entry.clientId))
            // A new entry's form opens over the page on screen (EntryForm.tsx).
            if (!isNewEntry(entry)) goToForm(handlers.path, handlers.editTarget?.(entry.draft) ?? null)
          })
        },
      })
    }
    if (failed) {
      actions.push({ label: 'Discard', testId: 'save-toast-discard', onClick: () => dispatch(outboxActions.discarded(entry.clientId)) })
    }
    items.push({
      key: entry.clientId,
      seq: seqOf(entry.clientId),
      variant: failed ? 'error' : 'pending',
      state: stateOf(entry),
      message: failed ? failureMessage(entry) : savedOf(entry),
      note: stale ? latestNotes.get(entry.clientId) : undefined,
      actions,
      onDismiss: null,
      clientId: entry.clientId,
    })
  }
  for (const completion of completions) {
    if (hiddenSaved.has(completion.clientId) || completion.clientId === held) continue
    const handlers = OUTBOX_FORMS[completion.form]
    const actions: Action[] = []
    const serverId = completion.serverId ?? completion.targetId
    if (handlers && completion.viewable && serverId !== undefined) {
      actions.push({
        label: 'View',
        testId: 'save-toast-view',
        onClick: () => {
          withNothingUnsaved(() => {
            dispatch(outboxActions.highlightRequested({ form: completion.form, id: serverId }))
            void navigate(toForm(handlers.path))
          })
        },
      })
    }
    const undo = completion.undo ?? (completion.undoable ? handlers?.undo?.(completion) : null)
    if (undo) {
      actions.push({
        label: 'Undo',
        testId: 'save-toast-undo',
        onClick: () => {
          // The second press of a double one on Mark paid or Retry, where Undo has just come.
          if (completion.undo && performance.now() - (timers.current.get(completion.clientId)?.from ?? Infinity) < DOUBLE_PRESS_MS) return
          hideSaved(completion.clientId)
          dispatch(outboxActions.enqueued(undo))
        },
      })
    }
    items.push({
      key: completion.clientId,
      seq: seqOf(completion.clientId),
      variant: 'success',
      state: completion.kind === 'delete' ? 'Deleted' : completion.alreadyPaid ? ALREADY_PAID : handlers?.savedState ?? 'Saved',
      message: savedOf(completion),
      actions,
      onDismiss: () => hideSaved(completion.clientId),
      clientId: completion.clientId,
    })
  }
  items.sort((a, b) => a.seq - b.seq)
  const hiddenCount = expanded ? 0 : Math.max(0, items.length - MAX_VISIBLE_TOASTS)
  const visible = items.slice(hiddenCount)
  // Each "Saved" toast goes SAVED_TOAST_MS after it is first on screen, which one behind "+N more" isn't yet.
  useEffect(() => {
    for (const { variant, clientId } of visible) {
      if (variant !== 'success' || clientId === undefined || timers.current.has(clientId)) continue
      timers.current.set(clientId, { timer: setTimeout(() => hideSaved(clientId), SAVED_TOAST_MS), from: performance.now() })
    }
  })

  return (
    <ToastContext.Provider value={show}>
      {children}
      {createPortal(
        // Always there, so a question can switch it off before a toast arrives.
        <div className="contents" data-toast-host="" data-react-aria-top-layer="">
          {items.length > 0 && (
            <div
              ref={setStackEl}
              data-testid="toast-stack"
              onFocusCapture={() => {
                focused.current = true
              }}
              onBlurCapture={(event) => {
                if (event.relatedTarget) focused.current = false
              }}
              className="toast-stack fixed bottom-[calc(6rem+env(safe-area-inset-bottom,0px))] left-4 right-4 z-[70] flex max-h-[70vh] flex-col gap-2 md:bottom-6 md:left-auto md:right-6 md:w-96"
            >
              {hiddenCount > 0 && (
                <Button
                  variant="secondary"
                  className="self-end text-xs focus-visible:!-outline-offset-2"
                  onClick={() => setExpanded(true)}
                  data-testid="toast-more"
                >
                  +{hiddenCount} more
                </Button>
              )}
              {visible.map((item) =>
                item.variant === 'info' ? (
                  // Keyed by id, so a newer message is a new alert and is announced again.
                  <div
                    key={item.key}
                    ref={arrive}
                    data-toast-key={item.key}
                    role="alert"
                    data-testid="toast"
                    className="flex items-start gap-3 rounded border border-line bg-surface p-4 shadow-overlay"
                  >
                    <p className="flex-1 text-sm text-body" data-testid="toast-message">
                      {item.message}
                    </p>
                    <Button variant="secondary" onClick={() => item.onDismiss?.()} data-testid="toast-dismiss">
                      Dismiss
                    </Button>
                  </div>
                ) : (
                  <div
                    key={item.key}
                    ref={arrive}
                    data-toast-key={item.key}
                    role={item.variant === 'error' ? 'alert' : 'status'}
                    data-testid="save-toast"
                    data-state={STATE_OF[item.variant]}
                    data-client-id={item.clientId}
                    className={`flex flex-col gap-2 rounded border bg-surface p-3 shadow-overlay ${VARIANT_CLASSES[item.variant]}`}
                  >
                    <div className="flex items-start gap-2">
                      <StateIcon variant={item.variant} onSaved={(check) => pulseOnce(item.key, check)} />
                      <div className={`min-w-0 flex-1 text-sm ${item.variant === 'error' ? 'text-danger' : 'text-body'}`}>
                        <p className="font-semibold" data-testid="save-toast-state">
                          {item.state}
                        </p>
                        <p className="break-words" data-testid="save-toast-message">
                          {item.message}
                        </p>
                      </div>
                      {item.onDismiss && (
                        <button
                          type="button"
                          onClick={item.onDismiss}
                          className="tap-target text-muted hover:text-ink focus-ring px-1"
                          aria-label="Dismiss"
                          data-testid="save-toast-dismiss"
                        >
                          <Icon name="close" />
                        </button>
                      )}
                    </div>
                    {item.note !== undefined && (
                      <p className="text-sm text-danger" data-testid="save-toast-note">
                        {item.note}
                      </p>
                    )}
                    {item.actions.length > 0 && (
                      <div className="flex flex-wrap justify-end gap-2">
                        {item.actions.map((action) => (
                          <Button
                            variant="secondary"
                            key={action.testId}
                            onClick={action.onClick}
                            disabled={action.disabled}
                            className="!px-2.5 !py-1 text-xs"
                            data-testid={action.testId}
                          >
                            {action.label}
                          </Button>
                        ))}
                      </div>
                    )}
                  </div>
                ),
              )}
            </div>
          )}
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  )
}
