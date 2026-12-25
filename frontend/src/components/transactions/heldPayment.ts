// Posting a held payment on Plans (STU-993): what its action dialog reopens with after the post came back.
import { heldDueMarker } from '@tally-trace/shared'
import type { DueChanged, Transaction } from '@tally-trace/shared'
import type { AppDispatch } from '../../store'
import { accountingApi } from '../../store/api'
import type { HeldPaymentDraft } from '../../store/outboxForms'
import { apiErrorMessage, apiErrorStatus } from '../../utils/apiError'
import { readLatestToOpen } from '../../utils/latestRead'

/** Why a held payment's dialog is open again: Edit, or Load the latest, in its message. */
export interface HeldReturn {
  /** What was typed; null when the payment is opened as it is now. */
  posting: HeldPaymentDraft['posting']
  /** It was sent with its row's marker, so it is never sent again without one. */
  checked: boolean
  error: string | null
  changed: DueChanged | null
  /** `read` waits for the row to be classified (a loan's payment is a principal and its interest); `ready` can be posted. */
  phase: 'reading' | 'read' | 'ready'
  /** The due list has a row for it with a marker. */
  marked: boolean
  /** Why it couldn't be read again: nothing can be sent until it is. */
  failure: string | null
  /** It is being read once more after that. */
  retrying: boolean
}

export const heldReturn = (back: Pick<HeldReturn, 'posting' | 'checked' | 'error' | 'changed'>): HeldReturn => ({
  ...back,
  phase: 'reading',
  marked: false,
  failure: null,
  retrying: false,
})

/** Whether the dialog has only Close: nothing is owed, the payment can't be read, or its check has nothing to go by. */
export function onlyCloseLeft(back: HeldReturn): boolean {
  if (back.failure !== null || back.changed?.items.length === 0) return true
  return back.phase !== 'reading' && back.checked && !back.marked
}

/**
 * The payment and its due-list marker as they are now. The marker is read first, so what the dialog shows is never older
 * than what the marker stands for. The list comes in pages of held payments: one that had a marker is looked for in all.
 */
export async function readHeldPayment(
  dispatch: AppDispatch,
  store: Parameters<typeof readLatestToOpen>[1],
  id: number,
  checked: boolean,
): Promise<{ transaction: Transaction; marker: string | null } | { error: string }> {
  let marker: string | null = null
  for (let page = 1, more = true; more && marker === null; page += 1) {
    const list = await dispatch(
      accountingApi.endpoints.getDashboardDue.initiate(page === 1 ? undefined : { unposted_page: page }, { subscribe: false, forceRefetch: true }),
    )
    // An older API has no such list, and no markers.
    if (!checked && list.isError && apiErrorStatus(list.error) === 404) break
    // A failed read still holds the list from before.
    if (list.isError || !list.data) return { error: apiErrorMessage(list.error) || "Couldn't load what is due." }
    marker = heldDueMarker(list.data, id)
    more = checked && list.data.unposted.has_more
  }
  const read = await readLatestToOpen(dispatch, store, id)
  if ('error' in read) return read
  return { transaction: read.transaction, marker }
}
