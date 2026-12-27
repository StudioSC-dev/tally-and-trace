// The bill, its dates and its account as they are now, for a press on Mark paid (STU-1020). Its own file, so that it
// loads with a due row's windows and not with every page.
import type { Account, BudgetEntry, EntryOccurrences } from '@tally-trace/shared'
import type { FreshBill } from '../components/due/onePress'
import { OUTBOX_SEND_TIMEOUT_MS, accountingApi } from './api'

interface BillAndDate {
  entryId: number
  /** The scheduled day, which a list cut short still has. */
  occurrenceDate: string
}

// A mutation, as `readTransactionNow` is: a query would join a read that is already on its way, which may be older.
const { endpoints } = accountingApi.injectEndpoints({
  endpoints: (builder) => ({
    readBillNow: builder.mutation<FreshBill, BillAndDate>({
      queryFn: async ({ entryId, occurrenceDate }, _api, _extra, baseQuery) => {
        const read = (url: string, params?: Record<string, string>) => baseQuery({ url, ...(params && { params }), cache: 'no-store', timeout: OUTBOX_SEND_TIMEOUT_MS })
        const [entryRead, datesRead] = await Promise.all([read(`budget-entries/${entryId}`), read(`budget-entries/${entryId}/occurrences`, { include: occurrenceDate })])
        if (entryRead.error) return { error: entryRead.error }
        if (datesRead.error) return { error: datesRead.error }
        const entry = entryRead.data as BudgetEntry
        const listing = datesRead.data as EntryOccurrences
        if (entry.view === 'limited' || entry.account_id == null) return { data: { entry, listing, account: null } }
        const accountRead = await read(`accounts/${entry.account_id}`)
        return accountRead.error ? { error: accountRead.error } : { data: { entry, listing, account: accountRead.data as Account } }
      },
    }),
  }),
})

export const { readBillNow } = endpoints
