// The read behind Load the latest and Save mine anyway (STU-973): the entry as it is now, or why it can't be read.
import { classifyOutboxError } from '@tally-trace/shared'
import type { Transaction } from '@tally-trace/shared'
import type { AppDispatch } from '../store'
import { accountingApi } from '../store/api'
import { apiErrorMessage, apiErrorStatus } from './apiError'

/** The entry was deleted, or is no longer shared with the reader. */
const ENTRY_UNAVAILABLE = 'This entry is no longer available.'

/** Reads a transaction from the server, never the cache. */
export async function readLatestTransaction(
  dispatch: AppDispatch,
  id: number,
): Promise<{ transaction: Transaction } | { error: string }> {
  try {
    const transaction = await dispatch(
      accountingApi.endpoints.getTransaction.initiate(id, { forceRefetch: true, subscribe: false }),
    ).unwrap()
    return { transaction }
  } catch (error) {
    if (apiErrorStatus(error) === 404) return { error: ENTRY_UNAVAILABLE }
    return { error: `Couldn't load the latest version: ${classifyOutboxError(error, apiErrorMessage(error)).message}` }
  }
}
