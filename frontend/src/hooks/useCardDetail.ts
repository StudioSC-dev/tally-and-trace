import type { CardCreditDetail, CardStatementsResponse } from '@tally-trace/shared'
import { useGetAccountStatementsQuery, useGetCardCreditQuery } from '../store/api'
import type { Account } from '../store/api'
import { accountViews } from '../store/visitCache'
import { useKept } from './useKept'
import type { Kept } from './useKept'
import { useManilaDay } from './useManilaDay'

export interface CardDetail {
  /** Manila's day, which decides what is closed and what is overdue. */
  today: string
  /** The limit, the statements with their minimums and Pay: for the card's owner and admins. */
  credit: Kept<CardCreditDetail>
  /** Each statement's charges: for everyone who may see the card's details. */
  charges: Kept<CardStatementsResponse>
  /** Whether the caller manages the card. Not when the server refuses its credit: the card then reads as to an editor. */
  manages: boolean
}

/** A card's two replies, kept while its page is refreshed or returned to (STU-970). What isn't the caller's isn't asked for. */
export function useCardDetail(account: Account): CardDetail {
  const mayManage = account.permissions.can_edit_settings
  const maySee = account.permissions.can_view_details
  // A statement is overdue from a day on, which its reply works out: a new day asks again. The credit names its day.
  const today = useManilaDay(() => {
    if (maySee) void chargesQuery.refetch()
  })
  const prefix = accountViews(account.id)
  const creditQuery = useGetCardCreditQuery({ accountId: account.id, manilaDay: today }, { skip: !mayManage, refetchOnMountOrArgChange: true })
  const credit = useKept(`${prefix}credit:${today}`, creditQuery, { dropPrefix: prefix, repeats: false })
  const chargesQuery = useGetAccountStatementsQuery(account.id, { skip: !maySee, refetchOnMountOrArgChange: true })
  const charges = useKept(`${prefix}statements`, chargesQuery)
  const manages = mayManage && !credit.refused
  return {
    today,
    // Figures kept from when the caller still managed the card don't show.
    credit: manages ? credit : { ...credit, data: undefined },
    charges: maySee ? charges : { ...charges, data: undefined },
    manages,
  }
}
