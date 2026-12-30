// The save outbox (STU-605, PERF-10): a dialog's save is queued here and the dialog closes at
// once. The queue lives in the app's store, so it keeps going across in-app navigation; one
// request is in flight at a time, in the order the saves were made, and tags are invalidated
// once when the queue drains. The rules are pure (`@tally-trace/shared` saveOutbox); this file
// sends the requests.
import { createListenerMiddleware, createSlice, current } from '@reduxjs/toolkit'
import type { PayloadAction } from '@reduxjs/toolkit'
import {
  MAX_COMPLETIONS,
  classifyOutboxError,
  discardEntry,
  drainOutbox,
  emptyOutbox,
  enqueueEntry,
  failEntry,
  forgetCompletion,
  hydrateOutbox,
  markSending,
  nextToSend,
  resendEntry,
  retryEntry,
  succeedEntry,
} from '@tally-trace/shared'
import type { BillDueAgainReply, NewOutboxEntry, OutboxAnswerWords, OutboxEntry, OutboxError, OutboxState, Transaction } from '@tally-trace/shared'
import { accountingApi } from './api'
import { apiErrorMessage } from '../utils/apiError'

/** A request to show a saved row (the success toast's View): the page that lists it scrolls to it. */
export interface OutboxHighlight {
  form: string
  id: number
  seq: number
}

/** Load the latest on an outdated change: the row as just read, for the page the change was made on to open. */
export interface OutboxLatestRequest {
  clientId: string
  /** The account page to open it on, or null for Transactions. */
  accountId: number | null
  transaction: Transaction
}

/** A payment that a due row on the screen speaks for (STU-993): the row, and what its button says once it is recorded. */
export interface RowSaving {
  clientId: string
  key: string
  word: string
}

export interface RowSave extends RowSaving {
  /** The part of the list the row is on: it speaks only while that is shown. */
  view: string
  /** The server said yes: `already` when someone else had paid it. */
  outcome?: 'recorded' | 'already'
  /** The queue has drained since, so the lists are being read again. */
  drained?: true
}

export interface OutboxSliceState extends OutboxState {
  highlight: OutboxHighlight | null
  /** A failed entry whose form should reopen with its draft (the failure toast's Edit). */
  editRequest: string | null
  latestRequest: OutboxLatestRequest | null
  /**
   * Transactions being changed outside the queue (Mark as not posted, a receipt upload), by id: until each is done its
   * version is unknown, so no other change of the row may start.
   */
  lockedRows: number[]
  /**
   * The save the open entry form is still answering for itself (STU-1004), by client id: it has no toast until the form
   * lets go of it. It isn't stored, so after a reload every save has its toast.
   */
  held: string | null
  /** The payments the due rows on the screen speak for, until each shows what the new list says. */
  onRows: RowSave[]
  /** Successes that a form or a due row showed itself, by client id: their toast says so without the pulse. */
  answered: string[]
}

const initialState: OutboxSliceState = { ...emptyOutbox, highlight: null, editRequest: null, latestRequest: null, lockedRows: [], held: null, onRows: [], answered: [] }

/** Runs a pure rule on a plain copy of the state (the rules build new objects, never drafts). */
function applyRule(draft: OutboxSliceState, rule: (state: OutboxState) => OutboxState): OutboxSliceState {
  const plain = current(draft)
  return { ...plain, ...rule(plain) }
}

const outboxSlice = createSlice({
  name: 'outbox',
  initialState,
  reducers: {
    enqueued(state, action: PayloadAction<NewOutboxEntry>) {
      return applyRule(state, (s) => enqueueEntry(s, action.payload))
    },
    sending(state, action: PayloadAction<string>) {
      return applyRule(state, (s) => markSending(s, action.payload))
    },
    succeeded(state, action: PayloadAction<{ clientId: string; serverId?: number | undefined; alreadyRecorded?: boolean; words?: OutboxAnswerWords | undefined }>) {
      const { clientId, serverId, alreadyRecorded, words } = action.payload
      const next = applyRule(state, (s) => succeedEntry(s, clientId, serverId, alreadyRecorded, words))
      const already = next.completions.some((c) => c.clientId === clientId && c.alreadyPaid)
      const onRows = next.onRows.map((save): RowSave => (save.clientId === clientId ? { ...save, outcome: already ? 'already' : 'recorded' } : save))
      if (onRows.some((save) => save.clientId === clientId)) return { ...next, onRows, answered: [...next.answered, clientId].slice(-MAX_COMPLETIONS) }
      return next.held === clientId ? { ...next, answered: [...next.answered, clientId].slice(-MAX_COMPLETIONS) } : next
    },
    failed(state, action: PayloadAction<{ clientId: string; error: OutboxError }>) {
      return applyRule(state, (s) => failEntry(s, action.payload.clientId, action.payload.error))
    },
    retried(state, action: PayloadAction<string>) {
      return applyRule(state, (s) => retryEntry(s, action.payload))
    },
    /** Save mine anyway: the outdated change goes out again against the version just read, with a new key. */
    resent(state, action: PayloadAction<{ clientId: string; version: string | null; idempotencyKey: string }>) {
      const { clientId, version, idempotencyKey } = action.payload
      return applyRule(state, (s) => resendEntry(s, clientId, version, idempotencyKey))
    },
    discarded(state, action: PayloadAction<string>) {
      const next = applyRule(state, (s) => discardEntry(s, action.payload))
      return {
        ...next,
        ...(next.editRequest === action.payload ? { editRequest: null } : {}),
        ...(next.latestRequest?.clientId === action.payload ? { latestRequest: null } : {}),
      }
    },
    drained(state) {
      const next = applyRule(state, (s) => drainOutbox(s)?.state ?? s)
      return { ...next, onRows: next.onRows.map((save): RowSave => (save.outcome ? { ...save, drained: true } : save)) }
    },
    completionForgotten(state, action: PayloadAction<string>) {
      return applyRule(state, (s) => forgetCompletion(s, action.payload))
    },
    hydrated(state, action: PayloadAction<OutboxEntry[]>) {
      return applyRule(state, (s) => hydrateOutbox(s, action.payload))
    },
    highlightRequested(state, action: PayloadAction<{ form: string; id: number }>) {
      state.highlight = { ...action.payload, seq: (state.highlight?.seq ?? 0) + 1 }
    },
    highlightHandled(state, action: PayloadAction<number>) {
      if (state.highlight?.seq === action.payload) state.highlight = null
    },
    editRequested(state, action: PayloadAction<string>) {
      state.editRequest = action.payload
    },
    /** The form answers for this save: dispatched before `enqueued`, so its toast never shows. */
    held(state, action: PayloadAction<string>) {
      state.held = action.payload
    },
    /** The form lets go: the toast takes over with whatever is true by now. */
    released(state, action: PayloadAction<string>) {
      if (state.held === action.payload) state.held = null
    },
    /** The payments on their way that rows of `view` stand for. One that was answered there keeps its row; any other view's lets go. */
    rowsSpeakFor(state, action: PayloadAction<{ view: string; saving: RowSaving[] }>) {
      const { view, saving } = action.payload
      state.onRows = [
        ...state.onRows.filter((save) => save.outcome !== undefined && save.view === view),
        ...saving.map((save) => ({ ...save, view })),
      ]
    },
    /** The rows show what the new list says. */
    rowsUpToDate(state, action: PayloadAction<string[]>) {
      state.onRows = state.onRows.filter((save) => !action.payload.includes(save.clientId))
    },
    editHandled(state, action: PayloadAction<string>) {
      // The draft is in the form (again): the failed entry is replaced by whatever it saves next.
      state.entries = state.entries.filter((e) => e.clientId !== action.payload)
      if (state.editRequest === action.payload) state.editRequest = null
    },
    /** The form could not open, or the person went elsewhere first: the entry stays, with its Edit. */
    editCancelled(state, action: PayloadAction<string>) {
      if (state.editRequest === action.payload) state.editRequest = null
    },
    latestRequested(state, action: PayloadAction<OutboxLatestRequest>) {
      // Discarded, or superseded by a newer save, while the row was being read: there is nothing to open.
      const entry = state.entries.find((e) => e.clientId === action.payload.clientId)
      if (entry?.error?.stale) state.latestRequest = action.payload
    },
    latestHandled(state, action: PayloadAction<string>) {
      // The row is open as it is now: the outdated change is dropped.
      state.entries = state.entries.filter((e) => e.clientId !== action.payload)
      if (state.latestRequest?.clientId === action.payload) state.latestRequest = null
    },
    latestCancelled(state, action: PayloadAction<string>) {
      if (state.latestRequest?.clientId === action.payload) state.latestRequest = null
    },
    rowLocked(state, action: PayloadAction<number>) {
      state.lockedRows.push(action.payload)
    },
    rowUnlocked(state, action: PayloadAction<number>) {
      state.lockedRows = state.lockedRows.filter((id) => id !== action.payload)
    },
    /** Sign-out: nothing of one user's queue stays in memory for the next. */
    reset() {
      return initialState
    },
  },
})

export const outboxActions = outboxSlice.actions
export const outboxReducer = outboxSlice.reducer

/** The server row a save's response names: a transaction, or `{ transaction }` for a repeating create. */
export function serverIdOf(data: unknown): number | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const record = data as { id?: unknown; transaction?: { id?: unknown } | null }
  if (typeof record.id === 'number') return record.id
  if (typeof record.transaction?.id === 'number') return record.transaction.id
  return undefined
}

/** A new client id and idempotency key (a UUID, as the API requires). */
export function newOutboxId(): string {
  return crypto.randomUUID()
}

interface OutboxRoot {
  outbox: OutboxSliceState
}

export const outboxListener = createListenerMiddleware()

// The runner: whenever an entry can go out (nothing in flight, one pending), it is sent.
outboxListener.startListening({
  predicate: (_action, current) => nextToSend((current as OutboxRoot).outbox) !== null,
  effect: async (_action, api) => {
    const entry = nextToSend((api.getState() as OutboxRoot).outbox)
    if (!entry) return
    api.dispatch(outboxActions.sending(entry.clientId))
    const request = api.dispatch(
      accountingApi.endpoints.outboxSend.initiate({
        ...entry.request,
        ...(entry.idempotencyKey ? { idempotencyKey: entry.idempotencyKey } : {}),
      }),
    )
    const result = await request
    // A sign-out meanwhile emptied the queue: the late answer belongs to no entry.
    const still = (api.getState() as OutboxRoot).outbox.entries.some((e) => e.clientId === entry.clientId)
    if (!still) return
    if ('error' in result && result.error !== undefined) {
      const status = (result.error as { status?: unknown }).status
      // A delete that is already gone (a retry after an unknown outcome) did what was asked.
      if (entry.request.method === 'DELETE' && status === 404) {
        api.dispatch(outboxActions.succeeded({ clientId: entry.clientId }))
        return
      }
      api.dispatch(
        outboxActions.failed({ clientId: entry.clientId, error: classifyOutboxError(result.error, apiErrorMessage(result.error)) }),
      )
      return
    }
    const answer = 'data' in result ? result.data : undefined
    const serverId = serverIdOf(answer?.data)
    // Undo is only for a payment that this save recorded. What is said is read by a file of its own, which came with the
    // press: without it, as after a reload with no connection, it is just "Saved". The same file has the words for a bill
    // that is due again (STU-1043).
    const words = answer && (entry.onePress ?? (answer.data as Partial<BillDueAgainReply> | null)?.bill_due_again) && {
      ...(answer.outcome === 'created' && { undo: entry.onePress?.undo }),
      ...(await import('./onePressWords').then((file) => file.onePressWords(entry, answer, api.dispatch)).catch(() => undefined)),
    }
    api.dispatch(
      outboxActions.succeeded({
        clientId: entry.clientId,
        serverId,
        alreadyRecorded: answer?.outcome === 'already_posted',
        words,
      }),
    )
  },
})

// The drain: once nothing is pending or in flight, the collected tags are invalidated once.
outboxListener.startListening({
  predicate: (_action, current) => drainOutbox((current as OutboxRoot).outbox) !== null,
  effect: (_action, api) => {
    const drained = drainOutbox((api.getState() as OutboxRoot).outbox)
    if (!drained) return
    api.dispatch(outboxActions.drained())
    const tags = drained.tags as Parameters<typeof accountingApi.util.invalidateTags>[0]
    if (tags.length > 0) api.dispatch(accountingApi.util.invalidateTags(tags))
  },
})
