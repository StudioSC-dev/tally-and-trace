// The read behind Load the latest and Save mine anyway (STU-973): the entry as it is now, or why it can't be read.
import { classifyOutboxError, latestOwnVersion, pendingTargets } from '@tally-trace/shared'
import type { Transaction } from '@tally-trace/shared'
import type { AppDispatch, RootState } from '../store'
import { accountingApi } from '../store/api'
import { apiErrorMessage, apiErrorStatus } from './apiError'

/** The entry was deleted, or is no longer shared with the reader. */
const ENTRY_UNAVAILABLE = 'This entry is no longer available.'

/** Reads a transaction from the server with a request of its own: never the cache, nor an older read on its way. */
export async function readLatestTransaction(
  dispatch: AppDispatch,
  id: number,
): Promise<{ transaction: Transaction } | { error: string }> {
  try {
    const transaction = await dispatch(accountingApi.endpoints.readTransactionNow.initiate(id, { track: false })).unwrap()
    return { transaction }
  } catch (error) {
    if (apiErrorStatus(error) === 404) return { error: ENTRY_UNAVAILABLE }
    return { error: `Couldn't load the latest version: ${classifyOutboxError(error, apiErrorMessage(error)).message}` }
  }
}

interface OutboxStore {
  getState: () => RootState
  subscribe: (listener: () => void) => () => void
}

/** Whether a change of the row from this tab is on its way, in the queue or outside it (`lockedRows`). */
export const ownChangePending = ({ outbox }: RootState, id: number): boolean =>
  outbox.lockedRows.includes(id) || pendingTargets(outbox, 'transaction').has(id)

/** Waits until no change of the row from this tab is on its way. Says whether it had to wait. */
function ownSavesSettled(store: OutboxStore, id: number): Promise<boolean> {
  const settled = () => !ownChangePending(store.getState(), id)
  if (settled()) return Promise.resolve(false)
  return new Promise((resolve) => {
    const stop = store.subscribe(() => {
      if (!settled()) return
      stop()
      resolve(true)
    })
  })
}

const MAX_READS = 5

/**
 * Load the latest: the row to open. A save from this tab that lands while the row is being read makes what was read
 * outdated, and the next save from it would undo that one without a warning, so the row is read again. A delete leaves
 * no version to compare, so a finished one is looked for too.
 */
export async function readLatestToOpen(
  dispatch: AppDispatch,
  store: OutboxStore,
  id: number,
): Promise<{ transaction: Transaction } | { error: string }> {
  for (let reads = 0; reads < MAX_READS; reads += 1) {
    const before = new Set(store.getState().outbox.completions.map((c) => c.clientId))
    const read = await readLatestTransaction(dispatch, id)
    if ('error' in read) return read
    if (await ownSavesSettled(store, id)) continue
    const { completions } = store.getState().outbox
    if (completions.some((c) => c.kind === 'delete' && c.targetId === id && !before.has(c.clientId))) continue
    const version = read.transaction.updated_at
    if (latestOwnVersion(store.getState().outbox, 'transaction', id, version) === version) return read
  }
  return { error: "Couldn't load the latest version: it kept changing. Try again." }
}

/** Whether two JSON values are the same, whatever the order of their keys. */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].every((key) => sameJson(left[key], right[key]))
}

/**
 * Whether a row read after a receipt upload is the copy that was open but for the receipt and the version, which
 * the upload itself changes. When it is not, someone changed the row too, and the open copy is outdated.
 */
export function onlyReceiptChanged(opened: Transaction, latest: Transaction): boolean {
  const rest = (transaction: Transaction) => ({ ...transaction, receipt_url: undefined, updated_at: undefined })
  return sameJson(rest(opened), rest(latest))
}
