/**
 * The save outbox (STU-605, PERF-10): saves leave their dialog at once and are sent in the
 * background, one at a time, in the order they were made.
 *
 * Pure state transitions over plain, JSON-safe data: no React, no Redux, no fetch. The web
 * app's slice (`frontend/src/store/outbox.ts`) wraps these, sends the requests, and mirrors
 * the unsettled entries to localStorage through `persistOutbox` / `restoreOutbox`.
 *
 * Rules:
 * - One FIFO queue; at most one entry is `sending`. `nextToSend` is the oldest `pending`
 *   entry, and only when nothing is in flight, so saves reach the server in creation order.
 * - A failed entry leaves the line (later saves go on); Retry puts it back at the tail with
 *   the same idempotency key, so an unknown outcome is never sent twice as two rows.
 * - A success removes the entry and records a completion. Its tags are collected and handed
 *   out once, when the queue drains (`drain`), not after every save.
 * - A retried DELETE that answers 404 already happened: the caller reports it as a success.
 * - A failed edit of a row is superseded by a later save of the same row (enqueued after it, or
 *   already waiting when it failed): it is never resent, since it would land last and undo the
 *   newer change. Its draft stays for Edit. Deletes and POST actions on a target are not edits.
 * - A change of an existing row carries the version (`updated_at`) of the copy it was made from, inside
 *   its request (STU-973). On its first send only, a version an own save has replaced since gives way
 *   to the one that save returned (`versionSteps`); a Retry repeats the request as it went out.
 * - A change the server refuses as stale is failed and not retryable: `resendEntry` sends it again
 *   against the version just read, with a new key.
 */

export type OutboxKind = 'create' | 'update' | 'delete' | 'repeat' | 'due-action'
export type OutboxStatus = 'pending' | 'sending' | 'failed'
export type OutboxMethod = 'POST' | 'PUT' | 'DELETE'

/** What is sent. `url` is relative to the API root (`transactions/`, `budget-entries/7/materialize`). */
export interface OutboxRequest {
  method: OutboxMethod
  url: string
  body?: unknown
}

/** Why an entry failed. `raw` is the RTK error (`{ status, data }`) for the form to read again. */
export interface OutboxError {
  message: string
  /** Retry is offered: a network drop, a timeout or a server error (the save may not have happened). */
  retryable: boolean
  /** The outcome is unknown: restored after a reload while it was unsent or in flight. */
  notConfirmed?: boolean
  /** A newer change to the same row was made after it: never resent (Retry would undo it). */
  superseded?: boolean
  /** The row changed after the copy this was made from (409 `stale_copy`): nothing was written. */
  stale?: boolean
  raw?: unknown
}

/** A display-only row for the list while an entry is unsettled: it feeds no total. */
export interface OutboxDisplay {
  /** YYYY-MM-DD, the row's place in a date-ordered list. */
  date: string
  description: string
  /** Already formatted, e.g. "₱1,234.00". */
  amount: string
  account: string
  transactionType?: 'debit' | 'credit' | 'transfer'
}

export interface OutboxEntry {
  clientId: string
  kind: OutboxKind
  /** The server row an update, delete or due action is about. */
  targetId?: number
  /** Which form reopens the draft on Edit, e.g. `transaction`. */
  form: string
  /** The form's state as the user left it, for Edit (JSON-safe). */
  draft: unknown
  /** Pending toast text: "Saving ₱1,234.00 to BPI Card…". */
  label: string
  /** Named in a failure: "Couldn't save '<description>': <reason>". */
  description: string
  request: OutboxRequest
  /** Sent as `Idempotency-Key` on creates and on versioned changes; the same on every retry. */
  idempotencyKey?: string
  /** Its request is settled (it has gone out, or names a version just read), so it never changes from now on. */
  sent?: boolean
  /** The account page the change was made on, when its draft does not say; absent for the Transactions page. */
  openerAccountId?: number
  /** RTK tags to invalidate once the queue drains. */
  tags: string[]
  status: OutboxStatus
  error?: OutboxError
  display?: OutboxDisplay
  /** Whether a success toast offers View and Undo. */
  viewable?: boolean
  undoable?: boolean
}

/** A settled success, kept for its toast and until the list it belongs to has refetched. */
export interface OutboxCompletion {
  clientId: string
  kind: OutboxKind
  form: string
  description: string
  /** The server row the save created or changed, when the response names one. */
  serverId?: number
  targetId?: number
  viewable?: boolean
  undoable?: boolean
  display?: OutboxDisplay
  /** The drain this success was handed out in; 0 until the queue drains. */
  drainSeq: number
}

/** One own save of a row: the version it started from and the one it saved. */
export interface VersionStep {
  form: string
  targetId: number
  from: string | null
  to: string | null
}

export interface OutboxState {
  entries: OutboxEntry[]
  completions: OutboxCompletion[]
  /** Tags collected from successes since the last drain. */
  drainTags: string[]
  /** Advances on every drain; a list that has refetched after drain N shows no marker from it. */
  drainSeq: number
  /** The versions this page's own saves replaced, oldest first. Not kept across a reload. */
  versionSteps: VersionStep[]
}

export const emptyOutbox: OutboxState = { entries: [], completions: [], drainTags: [], drainSeq: 0, versionSteps: [] }

/** Version steps kept at most (oldest dropped). */
export const MAX_VERSION_STEPS = 200

/** Completions kept at most (oldest dropped). */
export const MAX_COMPLETIONS = 50

export type NewOutboxEntry = Omit<OutboxEntry, 'status' | 'error'>

/** What a superseded save's toast says. */
export const SUPERSEDED = 'A newer change to it was made since. Edit to apply these values again, or Discard.'

/**
 * A save that rewrites an existing row (an edit, a repeat, a delete, a PUT action such as Post),
 * as opposed to a create or a POST that records something new against its target.
 */
function rewritesRow(e: Pick<OutboxEntry, 'kind' | 'targetId' | 'request'>): boolean {
  if (e.targetId === undefined) return false
  return e.kind === 'update' || e.kind === 'repeat' || e.kind === 'delete' || (e.kind === 'due-action' && e.request.method === 'PUT')
}

/** Whether `older`, a failed rewrite (not a delete), would undo `newer` if it were resent. */
function overtakenBy(older: OutboxEntry, newer: Pick<OutboxEntry, 'clientId' | 'kind' | 'targetId' | 'request' | 'form'>): boolean {
  return (
    older.clientId !== newer.clientId &&
    older.kind !== 'delete' &&
    rewritesRow(older) &&
    rewritesRow(newer) &&
    older.form === newer.form &&
    older.targetId === newer.targetId
  )
}

function supersede(e: OutboxEntry): OutboxEntry {
  return {
    ...e,
    status: 'failed',
    error: { message: SUPERSEDED, retryable: false, superseded: true, ...(e.error?.raw !== undefined ? { raw: e.error.raw } : {}) },
  }
}

/**
 * Appends a save at the tail of the queue. A clientId already queued is ignored. A failed
 * rewrite of the same row made before it is superseded: resending it would undo this one.
 */
export function enqueueEntry(state: OutboxState, entry: NewOutboxEntry): OutboxState {
  if (state.entries.some((e) => e.clientId === entry.clientId)) return state
  const entries = state.entries.map((e) => (e.status === 'failed' && !e.error?.superseded && overtakenBy(e, entry) ? supersede(e) : e))
  return { ...state, entries: [...entries, { ...entry, status: 'pending' }] }
}

/** The entry to send now: the oldest pending one, only when none is in flight. */
export function nextToSend(state: OutboxState): OutboxEntry | null {
  if (state.entries.some((e) => e.status === 'sending')) return null
  return state.entries.find((e) => e.status === 'pending') ?? null
}

function patch(state: OutboxState, clientId: string, change: (e: OutboxEntry) => OutboxEntry): OutboxState {
  let changed = false
  const entries = state.entries.map((e) => {
    if (e.clientId !== clientId) return e
    changed = true
    return change(e)
  })
  return changed ? { ...state, entries } : state
}

/**
 * The entry's request is going out. The first time, a version that own saves have replaced since the
 * copy was opened becomes the one they saved; after that the request never changes.
 */
export function markSending(state: OutboxState, clientId: string): OutboxState {
  return patch(state, clientId, (e) => {
    if (e.status !== 'pending') return e
    if (e.sent || e.targetId === undefined) return { ...e, status: 'sending', sent: true }
    const opened = requestVersion(e.request)
    const version = latestOwnVersion(state, e.form, e.targetId, opened)
    const request = version === opened || version === undefined ? e.request : withRequestVersion(e.request, version)
    return { ...e, request, status: 'sending', sent: true }
  })
}

/**
 * The entry succeeded: it leaves the queue, its tags wait for the drain, and a completion is kept.
 * `version` is the row's version as the reply gives it, when it does.
 */
export function succeedEntry(state: OutboxState, clientId: string, serverId?: number, version?: string | null): OutboxState {
  const entry = state.entries.find((e) => e.clientId === clientId)
  if (!entry) return state
  const completion: OutboxCompletion = {
    clientId,
    kind: entry.kind,
    form: entry.form,
    description: entry.description,
    drainSeq: 0,
    ...(serverId !== undefined ? { serverId } : {}),
    ...(entry.targetId !== undefined ? { targetId: entry.targetId } : {}),
    ...(entry.viewable ? { viewable: true } : {}),
    ...(entry.undoable ? { undoable: true } : {}),
    ...(entry.display ? { display: entry.display } : {}),
  }
  const tags = [...state.drainTags]
  for (const tag of entry.tags) if (!tags.includes(tag)) tags.push(tag)
  const completions = [...state.completions, completion]
  const from = requestVersion(entry.request)
  const stepped =
    entry.targetId !== undefined && from !== undefined && version !== undefined
      ? recordVersionStep(state, { form: entry.form, targetId: entry.targetId, from, to: version })
      : state
  return {
    ...stepped,
    entries: state.entries.filter((e) => e.clientId !== clientId),
    completions: completions.slice(Math.max(0, completions.length - MAX_COMPLETIONS)),
    drainTags: tags,
  }
}

/**
 * The entry failed: it stays, out of the line, until Retry or Discard. A rewrite whose row
 * already has a later save waiting is superseded at once: resent, it would land after that one.
 */
export function failEntry(state: OutboxState, clientId: string, error: OutboxError): OutboxState {
  return patch(state, clientId, (e) => {
    const failed: OutboxEntry = { ...e, status: 'failed', error }
    const later = state.entries.some((o) => o.status !== 'failed' && overtakenBy(failed, o))
    return later ? supersede(failed) : failed
  })
}

/** Retry: the failed entry goes back to the tail of the line, with its idempotency key. A superseded one stays. */
export function retryEntry(state: OutboxState, clientId: string): OutboxState {
  const entry = state.entries.find((e) => e.clientId === clientId)
  if (!entry || entry.status !== 'failed' || entry.error?.superseded) return state
  const rest = state.entries.filter((e) => e.clientId !== clientId)
  const retried: OutboxEntry = { ...entry, status: 'pending' }
  delete retried.error
  return { ...state, entries: [...rest, retried] }
}

/**
 * Save mine anyway: a stale entry goes to the tail of the line again, unchanged but for the version,
 * which is the row's current one, and a new key. It counts as sent, so it goes out against exactly
 * that version: an own save that lands first is warned about too. Anything else stays: one discarded
 * meanwhile, or superseded by a newer save.
 */
export function resendEntry(state: OutboxState, clientId: string, version: string | null, idempotencyKey: string): OutboxState {
  const entry = state.entries.find((e) => e.clientId === clientId)
  if (!entry || entry.status !== 'failed' || !entry.error?.stale) return state
  const rest = state.entries.filter((e) => e.clientId !== clientId)
  const resent: OutboxEntry = { ...entry, status: 'pending', request: withRequestVersion(entry.request, version), idempotencyKey, sent: true }
  delete resent.error
  return { ...state, entries: [...rest, resent] }
}

/** Discard: a failed entry is dropped without sending. A pending or sending one cannot be. */
export function discardEntry(state: OutboxState, clientId: string): OutboxState {
  const entry = state.entries.find((e) => e.clientId === clientId)
  if (!entry || entry.status !== 'failed') return state
  return { ...state, entries: state.entries.filter((e) => e.clientId !== clientId) }
}

/** Drops a completion (its toast went away and no list needs its marker). */
export function forgetCompletion(state: OutboxState, clientId: string): OutboxState {
  if (!state.completions.some((c) => c.clientId === clientId)) return state
  return { ...state, completions: state.completions.filter((c) => c.clientId !== clientId) }
}

/** Nothing pending or in flight (failed entries wait for the user and do not hold a drain). */
export function isDrained(state: OutboxState): boolean {
  return !state.entries.some((e) => e.status === 'pending' || e.status === 'sending')
}

/**
 * When the queue has drained and some success is waiting, hands out the collected tags once
 * and stamps those completions with the new drain number. Otherwise returns null.
 */
export function drainOutbox(state: OutboxState): { state: OutboxState; tags: string[] } | null {
  if (!isDrained(state)) return null
  const waiting = state.completions.some((c) => c.drainSeq === 0)
  if (!waiting && state.drainTags.length === 0) return null
  const drainSeq = state.drainSeq + 1
  return {
    tags: state.drainTags,
    state: {
      ...state,
      drainTags: [],
      drainSeq,
      completions: state.completions.map((c) => (c.drainSeq === 0 ? { ...c, drainSeq } : c)),
    },
  }
}

/** Whether a page-level list still needs a completion's marker: it has not refetched since its drain. */
export function completionShown(completion: OutboxCompletion, listDrainSeq: number): boolean {
  return completion.drainSeq === 0 || completion.drainSeq > listDrainSeq
}

/**
 * The kind of save pending on each server row: an update or delete in the queue (pending,
 * sending or failed) makes its row read-only until it settles.
 */
export function pendingTargets(state: OutboxState, form: string): Map<number, OutboxKind> {
  const targets = new Map<number, OutboxKind>()
  for (const e of state.entries) {
    if (e.form === form && e.targetId !== undefined && e.status !== 'failed') targets.set(e.targetId, e.kind)
  }
  return targets
}

/** Number of saves not yet settled (pending or in flight): what `beforeunload` warns about. */
export function unsettledCount(state: OutboxState): number {
  return state.entries.filter((e) => e.status !== 'failed').length
}

// ─── Versions (STU-973) ─────────────────────────────────────────────────────

const VERSION_FIELD = 'expected_updated_at'

const recordOf = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}

const versionIn = (value: unknown): string | null | undefined =>
  typeof value === 'string' || value === null ? value : undefined

/** The version a request names, as the server wrote it: in a PUT's body, a DELETE's address or a repeat's `transaction`. */
export function requestVersion(request: OutboxRequest): string | null | undefined {
  if (request.method === 'DELETE') {
    const query = request.url.split('?')[1]
    const value = query === undefined ? null : new URLSearchParams(query).get(VERSION_FIELD)
    return value === null ? undefined : value === 'null' ? null : value
  }
  const body = recordOf(request.body)
  return versionIn((request.method === 'PUT' ? body : recordOf(body.transaction))[VERSION_FIELD])
}

/** The same request naming `version` (`null` as text in an address, where a time's "+" is encoded). */
export function withRequestVersion(request: OutboxRequest, version: string | null): OutboxRequest {
  if (request.method === 'DELETE') {
    return { ...request, url: `${request.url.split('?')[0]}?${VERSION_FIELD}=${encodeURIComponent(version ?? 'null')}` }
  }
  const body = recordOf(request.body)
  if (request.method === 'PUT') return { ...request, body: { ...body, [VERSION_FIELD]: version } }
  return { ...request, body: { ...body, transaction: { ...recordOf(body.transaction), [VERSION_FIELD]: version } } }
}

/**
 * A queued change of an existing row, carrying the version of the copy it was made from and a key
 * (its own, else its client id). A copy without `updated_at` leaves it as it was: no version, no new key.
 */
export function withOpenedVersion(entry: NewOutboxEntry, opened: { updated_at?: string | null }): NewOutboxEntry {
  if (opened.updated_at === undefined) return entry
  return {
    ...entry,
    request: withRequestVersion(entry.request, opened.updated_at),
    idempotencyKey: entry.idempotencyKey ?? entry.clientId,
  }
}

/** Records an own save that took a row from one version to another. */
export function recordVersionStep(state: OutboxState, step: VersionStep): OutboxState {
  if (step.from === step.to) return state
  const versionSteps = [...state.versionSteps, step]
  return { ...state, versionSteps: versionSteps.slice(Math.max(0, versionSteps.length - MAX_VERSION_STEPS)) }
}

/**
 * The version to send for a copy opened at `version`: the one own saves took it to, following each
 * from the version it started from. A change by anyone else breaks the chain, so it is still caught.
 */
export function latestOwnVersion(
  state: Pick<OutboxState, 'versionSteps'>,
  form: string,
  targetId: number,
  version: string | null | undefined,
): string | null | undefined {
  let current = version
  // Oldest first, so one pass follows the whole chain.
  for (const step of state.versionSteps) {
    if (step.form === form && step.targetId === targetId && step.from === current) current = step.to
  }
  return current
}

// ─── Errors ─────────────────────────────────────────────────────────────────

/** What a change made from an outdated copy says (STU-973). */
export const STALE_COPY = 'This entry changed after you opened it.'

/** Whether an RTK error is the server refusing a change made from an outdated copy: 409, `detail.code` "stale_copy". */
export function isStaleCopy(raw: unknown): boolean {
  const error = recordOf(raw)
  return error.status === 409 && recordOf(recordOf(error.data).detail).code === 'stale_copy'
}

/**
 * Reads an RTK Query error into an outbox error. A network drop, timeout, 408, 429 or 5xx is
 * retryable (the request may or may not have landed; the key makes a resend safe). Any other
 * status is the server refusing the save as sent: no Retry, the user edits it instead.
 */
export function classifyOutboxError(raw: unknown, reason: string): OutboxError {
  if (isStaleCopy(raw)) return { message: STALE_COPY, retryable: false, stale: true, raw }
  const status = (raw as { status?: unknown } | undefined)?.status
  if (typeof status === 'number') {
    const retryable = status >= 500 || status === 408 || status === 429
    return { message: reason || (retryable ? 'The server had a problem.' : 'The server refused it.'), retryable, raw }
  }
  if (status === 'TIMEOUT_ERROR') return { message: 'It took too long to answer.', retryable: true, raw }
  return { message: reason || 'No connection to the server.', retryable: true, raw }
}

// ─── Persistence ────────────────────────────────────────────────────────────

const STORAGE_VERSION = 1

/** The localStorage key for a user's unsettled saves. Never shared between users. */
export function outboxStorageKey(userId: number | string): string {
  return `tt.outbox.v${STORAGE_VERSION}.${userId}`
}

/** What is mirrored: every unsettled entry (pending, sending or failed), as JSON. */
export function persistOutbox(state: OutboxState): string {
  return JSON.stringify({ v: STORAGE_VERSION, entries: state.entries })
}

export const NOT_CONFIRMED = 'Not confirmed — Retry or Discard'

function isEntry(value: unknown): value is OutboxEntry {
  if (typeof value !== 'object' || value === null) return false
  const e = value as Record<string, unknown>
  const request = e.request as Record<string, unknown> | undefined
  return (
    typeof e.clientId === 'string' &&
    typeof e.kind === 'string' &&
    typeof e.form === 'string' &&
    typeof e.label === 'string' &&
    typeof e.description === 'string' &&
    Array.isArray(e.tags) &&
    typeof request === 'object' &&
    request !== null &&
    typeof request.url === 'string' &&
    (request.method === 'POST' || request.method === 'PUT' || request.method === 'DELETE')
  )
}

/**
 * Reads a mirrored queue back after a reload. Nothing is resent on its own: an entry that was
 * pending or in flight, or failed with an unknown outcome (a network drop, a timeout, a server
 * error; a reload aborts the request in flight with one), comes back failed and "not confirmed"
 * (Retry is safe: same key), and a refused one keeps its error. Anything unreadable gives an empty queue.
 */
export function restoreOutbox(json: string | null): OutboxEntry[] {
  if (!json) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return []
  }
  const record = parsed as { v?: unknown; entries?: unknown } | null
  if (!record || record.v !== STORAGE_VERSION || !Array.isArray(record.entries)) return []
  return record.entries.filter(isEntry).map((e) =>
    e.status === 'failed' && e.error && !e.error.retryable
      ? e
      : { ...e, status: 'failed' as const, error: { message: NOT_CONFIRMED, retryable: true, notConfirmed: true } },
  )
}

/** Puts restored entries in front of anything queued since (they were made first). */
export function hydrateOutbox(state: OutboxState, restored: OutboxEntry[]): OutboxState {
  const known = new Set(state.entries.map((e) => e.clientId))
  const fresh = restored.filter((e) => !known.has(e.clientId))
  if (fresh.length === 0) return state
  return { ...state, entries: [...fresh, ...state.entries] }
}
