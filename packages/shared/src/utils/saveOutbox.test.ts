import { describe, it, expect } from 'vitest'
import {
  HELD_PAYMENT_FORM,
  NOT_CONFIRMED,
  STALE_COPY,
  SUPERSEDED,
  classifyOutboxError,
  completionShown,
  discardEntry,
  drainOutbox,
  emptyOutbox,
  enqueueEntry,
  failEntry,
  hydrateOutbox,
  isDrained,
  isStaleCopy,
  markSending,
  nextToSend,
  outboxStorageKey,
  pendingTargets,
  persistOutbox,
  resendEntry,
  restoreOutbox,
  retryEntry,
  succeedEntry,
  unsettledCount,
  withOpenedVersion,
} from './saveOutbox'
import type { NewOutboxEntry, OutboxRequest, OutboxState } from './saveOutbox'

const entry = (clientId: string, over: Partial<NewOutboxEntry> = {}): NewOutboxEntry => ({
  clientId,
  kind: 'create',
  form: 'transaction',
  draft: { description: clientId },
  label: `Saving ${clientId}…`,
  description: clientId,
  request: { method: 'POST', url: 'transactions/', body: { description: clientId } },
  idempotencyKey: `key-${clientId}`,
  tags: ['Transaction', 'Account'],
  ...over,
})

const queue = (...ids: string[]): OutboxState => ids.reduce((s, id) => enqueueEntry(s, entry(id)), emptyOutbox)

/** Sends every entry in turn the way the runner does, recording the order. */
function runAll(state: OutboxState): { state: OutboxState; sent: string[] } {
  const sent: string[] = []
  let s = state
  for (let next = nextToSend(s); next; next = nextToSend(s)) {
    s = markSending(s, next.clientId)
    expect(nextToSend(s)).toBeNull()
    sent.push(next.clientId)
    s = succeedEntry(s, next.clientId, sent.length)
  }
  return { state: s, sent }
}

describe('ordering', () => {
  it('sends in creation order, one at a time', () => {
    const { sent, state } = runAll(queue('a', 'b', 'c'))
    expect(sent).toEqual(['a', 'b', 'c'])
    expect(state.entries).toEqual([])
  })

  it('holds the next entry while one is in flight', () => {
    let s = queue('a', 'b')
    s = markSending(s, 'a')
    expect(nextToSend(s)).toBeNull()
    s = succeedEntry(s, 'a', 1)
    expect(nextToSend(s)?.clientId).toBe('b')
  })

  it('ignores a clientId already queued (no double submit)', () => {
    const s = enqueueEntry(queue('a'), entry('a'))
    expect(s.entries).toHaveLength(1)
  })

  it('lets later saves go on past a failed one', () => {
    let s = queue('a', 'b')
    s = markSending(s, 'a')
    s = failEntry(s, 'a', { message: 'no', retryable: false })
    expect(nextToSend(s)?.clientId).toBe('b')
  })
})

describe("what a save's answer adds to its toast (STU-1020)", () => {
  const undo = entry('undo', { kind: 'delete' })

  it('says what the answer holds, and what Undo sends', () => {
    const s = succeedEntry(markSending(queue('a', 'b'), 'a'), 'a', 1, false, { said: 'a, ₱10.00', undo })
    expect(s.completions[0]).toMatchObject({ clientId: 'a', description: 'a, ₱10.00', undo })
    // Not one of the others.
    const [, other] = succeedEntry(s, 'b', 2).completions
    expect(other.description).toBe('b')
    expect(other).not.toHaveProperty('undo')
  })

  it('or what the save itself said it would, which a reload keeps', () => {
    const s = enqueueEntry(emptyOutbox, entry('a', { said: 'a is due again.', onePress: { id: 7, name: 'Joint account', undo } }))
    const [restored] = restoreOutbox(persistOutbox(s))
    expect(restored).toMatchObject({ said: 'a is due again.', onePress: { id: 7, name: 'Joint account', undo }, idempotencyKey: 'key-a' })
    expect(succeedEntry(s, 'a').completions[0].description).toBe('a is due again.')
  })

  it('reads again what the answer names on top of its own (STU-1043)', () => {
    const s = succeedEntry(markSending(queue('a'), 'a'), 'a', 1, false, { tags: ['BudgetEntry', 'Account'] })
    expect(drainOutbox(s)?.tags).toEqual(['Transaction', 'Account', 'BudgetEntry'])
  })
})

describe('drain', () => {
  it('hands out tags once, when the queue drains, not after every save', () => {
    let s = queue('a', 'b')
    s = markSending(s, 'a')
    s = succeedEntry(s, 'a', 1)
    expect(drainOutbox(s)).toBeNull()
    s = markSending(s, 'b')
    s = succeedEntry(s, 'b', 2)
    const drained = drainOutbox(s)
    expect(drained?.tags).toEqual(['Transaction', 'Account'])
    expect(drained?.state.drainSeq).toBe(1)
    expect(drained?.state.completions.map((c) => c.drainSeq)).toEqual([1, 1])
    expect(drainOutbox(drained!.state)).toBeNull()
  })

  it('is not held by a failed entry', () => {
    let s = queue('a', 'b')
    s = failEntry(markSending(s, 'a'), 'a', { message: 'x', retryable: true })
    s = succeedEntry(markSending(s, 'b'), 'b', 5)
    expect(isDrained(s)).toBe(true)
    expect(drainOutbox(s)?.tags).toEqual(['Transaction', 'Account'])
  })

  it('keeps a marker until the list has refetched after its drain', () => {
    let s = succeedEntry(markSending(queue('a'), 'a'), 'a', 9)
    const before = s.completions[0]!
    expect(completionShown(before, 0)).toBe(true)
    s = drainOutbox(s)!.state
    const after = s.completions[0]!
    expect(after.serverId).toBe(9)
    expect(completionShown(after, 0)).toBe(true)
    expect(completionShown(after, 1)).toBe(false)
  })
})

describe('failure and retry', () => {
  it('retry puts the entry at the tail with the same idempotency key', () => {
    let s = queue('a', 'b')
    s = failEntry(markSending(s, 'a'), 'a', { message: 'offline', retryable: true })
    s = retryEntry(s, 'a')
    expect(s.entries.map((e) => [e.clientId, e.status])).toEqual([['b', 'pending'], ['a', 'pending']])
    expect(s.entries[1]!.idempotencyKey).toBe('key-a')
    expect(s.entries[1]!.error).toBeUndefined()
  })

  it('only a failed entry can be retried or discarded', () => {
    const s = markSending(queue('a'), 'a')
    expect(retryEntry(s, 'a')).toBe(s)
    expect(discardEntry(s, 'a')).toBe(s)
    const failed = failEntry(s, 'a', { message: 'x', retryable: false })
    expect(discardEntry(failed, 'a').entries).toEqual([])
  })

  it('classifies network, timeout and 5xx as retryable, a refusal as not', () => {
    expect(classifyOutboxError({ status: 'FETCH_ERROR', error: 'TypeError' }, '').retryable).toBe(true)
    expect(classifyOutboxError({ status: 'TIMEOUT_ERROR' }, '').retryable).toBe(true)
    expect(classifyOutboxError({ status: 503, data: {} }, '').retryable).toBe(true)
    expect(classifyOutboxError({ status: 429, data: {} }, '').retryable).toBe(true)
    const refused = classifyOutboxError({ status: 422, data: { detail: 'Bad' } }, 'Bad')
    expect(refused).toMatchObject({ retryable: false, message: 'Bad' })
    expect(classifyOutboxError({ status: 400, data: {} }, '').retryable).toBe(false)
  })

  it('takes the end of the session for no answer, so the save is kept to go out again', () => {
    const ended = classifyOutboxError({ status: 401, data: { detail: 'Not authenticated' } }, 'Not authenticated')
    expect(ended).toMatchObject({ retryable: true })
    const kept = failEntry(markSending(enqueueEntry(emptyOutbox, entry('a')), 'a'), 'a', ended)
    expect(restoreOutbox(persistOutbox(kept))).toMatchObject([{ clientId: 'a', status: 'failed', error: { message: NOT_CONFIRMED, retryable: true } }])
  })

  it('marks rows with a pending update or delete read-only, not failed ones', () => {
    let s = enqueueEntry(emptyOutbox, entry('u', { kind: 'update', targetId: 7 }))
    s = enqueueEntry(s, entry('d', { kind: 'delete', targetId: 8 }))
    s = enqueueEntry(s, entry('x', { kind: 'update', targetId: 9 }))
    s = failEntry(s, 'x', { message: 'no', retryable: false })
    expect([...pendingTargets(s, 'transaction')]).toEqual([[7, 'update'], [8, 'delete']])
    expect(pendingTargets(s, 'other').size).toBe(0)
    expect(unsettledCount(s)).toBe(2)
  })
})

describe('same-row rewrites', () => {
  const update = (id: string, value: string) =>
    entry(id, { kind: 'update', targetId: 7, request: { method: 'PUT', url: 'transactions/7', body: { description: value } } })
  const refused = { message: 'Amount too big', retryable: false, raw: { status: 422 } }
  const dropped = { message: 'No connection to the server.', retryable: true }

  it('a newer edit of the same row supersedes an older failed one: no Retry, its draft kept for Edit', () => {
    let s = enqueueEntry(emptyOutbox, update('old', 'first'))
    s = failEntry(markSending(s, 'old'), 'old', dropped)
    s = enqueueEntry(s, update('new', 'second'))
    const old = s.entries.find((e) => e.clientId === 'old')!
    expect(old).toMatchObject({ status: 'failed', error: { message: SUPERSEDED, retryable: false, superseded: true } })
    expect(old.draft).toEqual({ description: 'old' })
    // Retry is refused, so the older values can never land after the newer ones.
    expect(retryEntry(s, 'old')).toBe(s)
    const { sent } = runAll(s)
    expect(sent).toEqual(['new'])
  })

  it('an older edit that fails while a newer one for the row waits is superseded at once', () => {
    let s = enqueueEntry(emptyOutbox, update('old', 'first'))
    s = enqueueEntry(s, update('new', 'second'))
    s = failEntry(markSending(s, 'old'), 'old', dropped)
    expect(s.entries.find((e) => e.clientId === 'old')).toMatchObject({ error: { superseded: true, retryable: false } })
    expect(retryEntry(s, 'old')).toBe(s)
  })

  it('a refusal is superseded the same way, and a delete or another row is left alone', () => {
    let s = enqueueEntry(emptyOutbox, update('old', 'first'))
    s = enqueueEntry(s, entry('del', { kind: 'delete', targetId: 9, draft: null, request: { method: 'DELETE', url: 'transactions/9' } }))
    s = failEntry(markSending(s, 'old'), 'old', refused)
    s = succeedEntry(markSending(s, 'del'), 'del')
    s = failEntry(s, 'old', refused)
    expect(s.entries.find((e) => e.clientId === 'old')!.error).toMatchObject({ message: 'Amount too big' })
    s = enqueueEntry(s, update('new', 'second'))
    expect(s.entries.find((e) => e.clientId === 'old')!.error).toMatchObject({ superseded: true, message: SUPERSEDED })
  })

  it('a failed delete stays retryable after a newer edit, and POST actions on the target never supersede', () => {
    let s = enqueueEntry(emptyOutbox, entry('del', { kind: 'delete', targetId: 7, draft: null, request: { method: 'DELETE', url: 'transactions/7' } }))
    s = failEntry(markSending(s, 'del'), 'del', dropped)
    s = enqueueEntry(s, update('new', 'second'))
    expect(s.entries.find((e) => e.clientId === 'del')!.error).toMatchObject({ retryable: true })
    // Two Mark paid on one entry are two records, not rewrites of one row.
    const markPaid = (id: string) =>
      entry(id, { kind: 'due-action', form: 'due-entry', targetId: 3, request: { method: 'POST', url: 'budget-entries/3/materialize' } })
    let d = enqueueEntry(emptyOutbox, markPaid('m1'))
    d = failEntry(markSending(d, 'm1'), 'm1', dropped)
    d = enqueueEntry(d, markPaid('m2'))
    expect(d.entries.find((e) => e.clientId === 'm1')!.error).toMatchObject({ retryable: true })
  })

  it('a superseded entry survives a reload as superseded', () => {
    let s = enqueueEntry(emptyOutbox, update('old', 'first'))
    s = failEntry(markSending(s, 'old'), 'old', dropped)
    s = enqueueEntry(s, update('new', 'second'))
    const restored = restoreOutbox(persistOutbox(s))
    expect(restored.find((e) => e.clientId === 'old')).toMatchObject({ error: { superseded: true, retryable: false } })
  })
})

describe('a held payment posted from Plans', () => {
  const posting = (clientId: string, over: Partial<NewOutboxEntry> = {}) =>
    entry(clientId, { kind: 'due-action', form: HELD_PAYMENT_FORM, targetId: 7, request: { method: 'PUT', url: 'transactions/7', body: { is_posted: true } }, ...over })
  const editing = (clientId: string) =>
    entry(clientId, { kind: 'update', targetId: 7, request: { method: 'PUT', url: 'transactions/7', body: { amount: 5 } } })
  const refused = { message: 'No.', retryable: false }

  it('holds the transaction it posts, on both pages', () => {
    const s = enqueueEntry(emptyOutbox, posting('a'))
    expect(pendingTargets(s, 'transaction').get(7)).toBe('due-action')
    expect(pendingTargets(s, HELD_PAYMENT_FORM).get(7)).toBe('due-action')
    expect(pendingTargets(s, 'due-entry').size).toBe(0)
  })

  it('is overtaken by a later change of the same transaction, and overtakes an earlier one', () => {
    let s = failEntry(markSending(enqueueEntry(emptyOutbox, posting('a')), 'a'), 'a', refused)
    s = enqueueEntry(s, editing('b'))
    expect(s.entries[0]?.error?.superseded).toBe(true)
    let t = failEntry(markSending(enqueueEntry(emptyOutbox, editing('a')), 'a'), 'a', refused)
    t = enqueueEntry(t, posting('b'))
    expect(t.entries[0]?.error?.superseded).toBe(true)
  })
})

describe('an occurrence that was paid already', () => {
  const paying = (over: Partial<NewOutboxEntry> = {}) => entry('a', { kind: 'due-action', form: 'due-entry', targetId: 3, ...over })

  it('is told apart from one this save recorded', () => {
    const s = enqueueEntry(emptyOutbox, paying())
    expect(succeedEntry(s, 'a', 9, true).completions[0]?.alreadyPaid).toBe(true)
    expect('alreadyPaid' in (succeedEntry(s, 'a', 9).completions[0] ?? {})).toBe(false)
  })

  it('is saved when the form said it was recorded and only moves the schedule on', () => {
    const s = enqueueEntry(emptyOutbox, paying({ onlyAdvances: true }))
    expect('alreadyPaid' in (succeedEntry(s, 'a', 9, true).completions[0] ?? {})).toBe(false)
    expect(restoreOutbox(persistOutbox(s))[0]?.onlyAdvances).toBe(true)
  })
})

describe('persistence', () => {
  it('round-trips: unsent and in-flight entries come back not confirmed, failures keep their error', () => {
    let s = queue('a', 'b', 'c')
    s = markSending(s, 'a')
    s = failEntry(s, 'c', { message: 'Amount too big', retryable: false, raw: { status: 422 } })
    const restored = restoreOutbox(persistOutbox(s))
    expect(restored.map((e) => e.clientId)).toEqual(['a', 'b', 'c'])
    expect(restored[0]).toMatchObject({ status: 'failed', error: { message: NOT_CONFIRMED, retryable: true, notConfirmed: true } })
    expect(restored[1]).toMatchObject({ status: 'failed', error: { notConfirmed: true } })
    expect(restored[2]).toMatchObject({ status: 'failed', error: { message: 'Amount too big', retryable: false } })
    expect(restored[0]!.idempotencyKey).toBe('key-a')
    expect(restored[0]!.draft).toEqual({ description: 'a' })
  })

  it('a failure with an unknown outcome comes back not confirmed', () => {
    const s = failEntry(markSending(queue('a'), 'a'), 'a', { message: 'No connection to the server.', retryable: true })
    const [restored] = restoreOutbox(persistOutbox(s))
    expect(restored).toMatchObject({ status: 'failed', error: { message: NOT_CONFIRMED, retryable: true, notConfirmed: true } })
  })

  it('a restored entry retried is sent once with its key', () => {
    const restored = restoreOutbox(persistOutbox(markSending(queue('a'), 'a')))
    let s = hydrateOutbox(emptyOutbox, restored)
    expect(nextToSend(s)).toBeNull()
    s = retryEntry(s, 'a')
    expect(nextToSend(s)).toMatchObject({ clientId: 'a', idempotencyKey: 'key-a' })
  })

  it('hydrates in front of saves made since, without duplicates', () => {
    const restored = restoreOutbox(persistOutbox(queue('old')))
    let s = queue('new')
    s = hydrateOutbox(s, restored)
    s = hydrateOutbox(s, restored)
    expect(s.entries.map((e) => e.clientId)).toEqual(['old', 'new'])
  })

  it('reads nothing from garbage, another version or malformed entries', () => {
    expect(restoreOutbox(null)).toEqual([])
    expect(restoreOutbox('{')).toEqual([])
    expect(restoreOutbox(JSON.stringify({ v: 99, entries: [] }))).toEqual([])
    expect(restoreOutbox(JSON.stringify({ v: 1, entries: [{ clientId: 'x' }, 5, null] }))).toEqual([])
  })

  it('keys storage by user', () => {
    expect(outboxStorageKey(1)).not.toBe(outboxStorageKey(2))
  })
})

describe('versions', () => {
  const V1 = '2026-03-12T09:00:00.123456+08:00'
  const V2 = '2026-03-12T09:05:00.000001+08:00'
  const V3 = '2026-03-12T09:06:00.5+08:00'
  const staleReply = { status: 409, data: { detail: { code: 'stale_copy', message: 'This transaction changed since you opened it' } } }
  const stale = classifyOutboxError(staleReply, '')
  /** An unkeyed change of row 7, as the dialogs build it before its version is added. */
  const change = (id: string, over: Partial<NewOutboxEntry> = {}): NewOutboxEntry => {
    const built = entry(id, { kind: 'update', targetId: 7, request: { method: 'PUT', url: 'transactions/7', body: { amount: 5 } }, ...over })
    if (!('idempotencyKey' in over)) delete built.idempotencyKey
    return built
  }
  const sentRequest = (s: OutboxState, id: string): OutboxRequest => s.entries.find((e) => e.clientId === id)!.request

  it('names the version in a body, an address and a repeat, null included', () => {
    const put = withOpenedVersion(change('a'), { updated_at: V1 })
    expect(put.request).toEqual({ method: 'PUT', url: 'transactions/7', body: { amount: 5, expected_updated_at: V1 } })
    expect(put.idempotencyKey).toBe('a')
    expect(withOpenedVersion(change('a'), { updated_at: null }).request.body).toEqual({ amount: 5, expected_updated_at: null })
    const remove = change('d', { kind: 'delete', request: { method: 'DELETE', url: 'transactions/7' } })
    const timed = withOpenedVersion(remove, { updated_at: V1 })
    expect(timed.request.url).toBe('transactions/7?expected_updated_at=2026-03-12T09%3A00%3A00.123456%2B08%3A00')
    const never = withOpenedVersion(remove, { updated_at: null })
    expect(never.request.url).toBe('transactions/7?expected_updated_at=null')
    const repeat = change('r', {
      kind: 'repeat', idempotencyKey: 'own', request: { method: 'POST', url: 'transactions/7/repeat', body: { transaction: { amount: 5 }, repeat: { cadence: 'monthly' } } },
    })
    const versioned = withOpenedVersion(repeat, { updated_at: V1 })
    expect(versioned.request.body).toEqual({ transaction: { amount: 5, expected_updated_at: V1 }, repeat: { cadence: 'monthly' } })
    expect(versioned.idempotencyKey).toBe('own')
  })

  it('no version sends as today', () => {
    const plain = change('a')
    expect(withOpenedVersion(plain, {})).toBe(plain)
    expect(withOpenedVersion(plain, { updated_at: undefined })).toBe(plain)
    const s = markSending(enqueueEntry(emptyOutbox, plain), 'a')
    expect(sentRequest(s, 'a')).toEqual({ method: 'PUT', url: 'transactions/7', body: { amount: 5 } })
    expect(s.entries[0]!.idempotencyKey).toBeUndefined()
  })

  it('old item retries as stored', () => {
    // As the app before STU-973 stored them: no version, no key on a change.
    const stored = [
      { ...change('edit'), status: 'sending' },
      { ...change('del', { kind: 'delete', targetId: 8, draft: null, request: { method: 'DELETE', url: 'transactions/8' } }), status: 'pending' },
      { ...change('rep', { kind: 'repeat', targetId: 9, idempotencyKey: 'rep', request: { method: 'POST', url: 'transactions/9/repeat', body: { transaction: {}, repeat: {} } } }), status: 'pending' },
    ]
    let s = hydrateOutbox(emptyOutbox, restoreOutbox(JSON.stringify({ v: 1, entries: stored })))
    expect(s.entries.map((e) => e.error)).toEqual(stored.map(() => ({ message: NOT_CONFIRMED, retryable: true, notConfirmed: true })))
    for (const item of stored) {
      s = markSending(retryEntry(s, item.clientId), item.clientId)
      const out = s.entries.find((e) => e.clientId === item.clientId)!
      expect(out.request).toEqual(item.request)
      expect(out.idempotencyKey).toBe(item.idempotencyKey)
      s = succeedEntry(s, item.clientId)
    }
  })

  it('a stale refusal is not retryable and survives a reload with its change', () => {
    expect(isStaleCopy(staleReply)).toBe(true)
    expect(isStaleCopy({ status: 409, data: { detail: 'This transaction already belongs to a recurring entry' } })).toBe(false)
    expect(isStaleCopy({ status: 'FETCH_ERROR' })).toBe(false)
    expect(stale).toMatchObject({ message: STALE_COPY, retryable: false, stale: true })
    const s = failEntry(markSending(enqueueEntry(emptyOutbox, withOpenedVersion(change('a'), { updated_at: V1 })), 'a'), 'a', stale)
    expect(restoreOutbox(persistOutbox(s))).toEqual(s.entries)
  })

  it('every change keeps the version of the copy it was made from, whatever own saves land first', () => {
    let s = enqueueEntry(emptyOutbox, withOpenedVersion(change('a'), { updated_at: V1 }))
    s = enqueueEntry(s, withOpenedVersion(change('b'), { updated_at: V1 }))
    s = markSending(succeedEntry(markSending(s, 'a'), 'a', 7), 'b')
    expect(sentRequest(s, 'b').body).toEqual({ amount: 5, expected_updated_at: V1 })
  })

  it('a retry keeps the version it was first sent with', () => {
    const remove = withOpenedVersion(change('d', { kind: 'delete', request: { method: 'DELETE', url: 'transactions/7' } }), { updated_at: V1 })
    let s = markSending(enqueueEntry(emptyOutbox, remove), 'd')
    s = failEntry(s, 'd', { message: 'offline', retryable: true })
    // An own edit of the row from the same version lands in between.
    s = enqueueEntry(s, withOpenedVersion(change('e'), { updated_at: V1 }))
    s = succeedEntry(markSending(s, 'e'), 'e', 7)
    s = hydrateOutbox(emptyOutbox, restoreOutbox(persistOutbox(s)))
    s = markSending(retryEntry(s, 'd'), 'd')
    expect(sentRequest(s, 'd')).toEqual(remove.request)
    expect(s.entries[0]!.idempotencyKey).toBe('d')
  })

  it('save mine anyway sends the same change against the version read, with a new key', () => {
    let s = failEntry(markSending(enqueueEntry(emptyOutbox, withOpenedVersion(change('a'), { updated_at: V1 })), 'a'), 'a', stale)
    s = resendEntry(s, 'a', V2, 'new-key')
    expect(s.entries).toHaveLength(1)
    expect(s.entries[0]).toMatchObject({ status: 'pending', idempotencyKey: 'new-key', request: { body: { amount: 5, expected_updated_at: V2 } } })
    expect(s.entries[0]!.error).toBeUndefined()
    // Queued already, or refused for another reason: nothing to resend.
    expect(resendEntry(s, 'a', V3, 'other')).toBe(s)
    const refused = failEntry(markSending(s, 'a'), 'a', { message: 'no', retryable: false })
    expect(resendEntry(refused, 'a', V3, 'other')).toBe(refused)
  })

  it('a resend goes out with the version read, even when an own save lands first', () => {
    const remove = withOpenedVersion(change('d', { kind: 'delete', request: { method: 'DELETE', url: 'transactions/7' } }), { updated_at: V1 })
    let s = failEntry(markSending(enqueueEntry(emptyOutbox, remove), 'd'), 'd', stale)
    s = markSending(enqueueEntry(s, withOpenedVersion(change('e'), { updated_at: V2 })), 'e')
    s = resendEntry(s, 'd', V2, 'new-key')
    s = markSending(succeedEntry(s, 'e', 7), 'd')
    const first = sentRequest(s, 'd')
    expect(first).toEqual(withOpenedVersion(remove, { updated_at: V2 }).request)
    s = markSending(retryEntry(failEntry(s, 'd', { message: 'offline', retryable: true }), 'd'), 'd')
    expect(sentRequest(s, 'd')).toEqual(first)
    expect(s.entries[0]!.idempotencyKey).toBe('new-key')
  })

  it('a stale edit a newer save supersedes cannot be saved anyway', () => {
    let s = failEntry(markSending(enqueueEntry(emptyOutbox, withOpenedVersion(change('a'), { updated_at: V1 })), 'a'), 'a', stale)
    s = enqueueEntry(s, withOpenedVersion(change('b'), { updated_at: V2 }))
    expect(s.entries[0]!.error).toEqual({ message: SUPERSEDED, retryable: false, superseded: true, raw: staleReply })
    expect(resendEntry(s, 'a', V3, 'other')).toBe(s)
  })
})
