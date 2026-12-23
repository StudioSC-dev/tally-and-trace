// The read behind Load the latest and Save mine anyway (STU-973): the entry as it is now, or why it can't be read.
import { classifyOutboxError } from '@tally-trace/shared'
import type { Transaction } from '@tally-trace/shared'
import type { AppDispatch } from '../store'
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
