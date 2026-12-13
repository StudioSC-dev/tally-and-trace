import { useCallback, useMemo, useRef, useState } from 'react'
import { isLimited } from '@tally-trace/shared'
import { useLazyGetAccountQuery } from '../../store/api'
import type { Account, Transaction } from '../../store/api'
import type { LoanPaymentStatus } from './useTransactionDialogs'

/**
 * What a lookup for a card network logo (STU-813) failed under: no answer of the Due card's read. The first answer the
 * Due card checks that account under, as a transfer's destination, takes the failure as its own and asks no more, so
 * an account is asked for once until the Due card's next answer (or the lists' refresh).
 */
const LOGO_LOOKUP: unique symbol = Symbol('logo lookup')
type LookupAnswer = string | undefined | typeof LOGO_LOOKUP

/**
 * A page's one account lookup by id (the Transactions page's, and the account page's): the accounts a transfer's
 * destination, a Due row or a logo names when `accounts` lacks them, and whether a row is a loan payment, which locks
 * editing, posting and reverting it until it is classified. `accounts` is the accounts list the page has (`loaded`
 * once it has answered); a lookup waits for it.
 */
export function useAccountLookups(accounts: Account[], loaded: boolean) {
  // Accounts looked up by id because they are not in `accounts` (inactive, or past its first 100); null when the
  // lookup found no such account. A transfer's destination is looked up to classify its row (STU-811), and any
  // account a listed row or a Due statement names for its card network logo (STU-813): all through `lookUpAccount`,
  // one lookup for the page, so an account is asked for once whichever needs it first.
  const [triggerAccount] = useLazyGetAccountQuery()
  const [resolvedDestinations, setResolvedDestinations] = useState<Record<number, Account | null>>({})
  // Accounts asked for since the lists were last refreshed: in flight, answered or not found. One whose lookup failed
  // otherwise is dropped, so it can be asked for again under the rule below.
  const destinationLookups = useRef(new Set<number>())
  // Accounts whose lookup failed for a reason other than a 404, each with the Due card's answer it failed under
  // (the request that answer came from; undefined for the action modal's lookup; `LOGO_LOOKUP` for a logo's lookup,
  // until the Due card takes it as its current answer's). The Due card asks for one again only once another answer of
  // its read has arrived, or the lists are refreshed, so its rows, which check on every render, retry at most once
  // per answer, never without limit (STU-811); a logo's lookup is not tried again until the lists are refreshed.
  const failedDestinations = useRef(new Map<number, LookupAnswer>())
  // The accounts answered since the lists were last refreshed, which alone give a logo (STU-813): a lookup never
  // outlives the lists it was asked for, so after a refresh each logo waits for its account's new answer, and shows
  // none once the caller may not read the account (a 404 or 403: deactivated, or no longer shared); null then.
  const [freshAccounts, setFreshAccounts] = useState<Record<number, Account | null>>({})
  // Counts the lists' refreshes, so an answer to a lookup asked before the latest one is not taken as fresh.
  const lookupRound = useRef(0)
  const accountsById = useMemo(() => new Map(accounts.map((account) => [account.id, account])), [accounts])

  // The lists are being fetched again: every account is asked for again, once, as the rows and the Due card next
  // need it (STU-813).
  const resetLookups = useCallback(() => {
    failedDestinations.current.clear()
    lookupRound.current += 1
    destinationLookups.current.clear()
    setFreshAccounts({})
  }, [])

  // A stored row is a loan payment when the server marked it one; an unmarked
  // (legacy) transfer is one when its destination is a loan, looked up by id
  // when it is not in `accounts`.
  const loanPaymentStatus = useCallback(
    (transaction: Transaction): LoanPaymentStatus => {
      // A Limited row can't be edited, posted or reverted, so it is never classified.
      if (isLimited(transaction)) {
        return 'not_loan'
      }
      if (transaction.loan_payment_kind) {
        return 'loan'
      }
      const destinationId = transaction.transfer_to_account_id
      if (transaction.transaction_type !== 'transfer' || destinationId == null) {
        return 'not_loan'
      }
      const destination =
        accounts.find((account) => account.id === destinationId) ?? resolvedDestinations[destinationId]
      if (destination === null) {
        return 'unavailable'
      }
      if (destination === undefined) {
        return 'pending'
      }
      return destination.account_type === 'loan' ? 'loan' : 'not_loan'
    },
    [accounts, resolvedDestinations]
  )

  // Looks an account up by id, once until the lists are refreshed: the page's one lookup (see `resolvedDestinations`). `answer` is the
  // Due card's answer a failure is remembered under. It always asks the API, never a cached answer, so a lookup after
  // a refresh hears whether the caller may still read the account.
  const lookUpAccount = useCallback(
    (accountId: number, answer: LookupAnswer) => {
      if (destinationLookups.current.has(accountId)) {
        return
      }
      const round = lookupRound.current
      destinationLookups.current.add(accountId)
      triggerAccount(accountId)
        .unwrap()
        .then((account) => {
          setResolvedDestinations((prev) => ({ ...prev, [accountId]: account }))
          if (round !== lookupRound.current) return
          failedDestinations.current.delete(accountId)
          setFreshAccounts((prev) => ({ ...prev, [accountId]: account }))
        })
        .catch((error: unknown) => {
          const status = (error as { status?: unknown } | undefined)?.status
          if (status === 404) {
            setResolvedDestinations((prev) => ({ ...prev, [accountId]: null }))
          }
          if (round !== lookupRound.current) return
          if (status === 404 || status === 403) {
            setFreshAccounts((prev) => ({ ...prev, [accountId]: null }))
          }
          if (status !== 404) {
            failedDestinations.current.set(accountId, answer)
          }
          // Any other failure frees the account to be asked for again; an answer, or a 404, holds until the lists
          // are refreshed.
          if (status !== 404) {
            destinationLookups.current.delete(accountId)
          }
        })
    },
    [triggerAccount]
  )

  // Looks a transfer's destination up by id when it is not in `accounts`, so the row can be classified.
  const lookUpDestination = useCallback(
    (transaction: Transaction, answer?: LookupAnswer) => {
      if (!loaded) {
        return
      }
      const destinationId = !isLimited(transaction) ? transaction.transfer_to_account_id : undefined
      if (destinationId == null || loanPaymentStatus(transaction) !== 'pending') {
        return
      }
      lookUpAccount(destinationId, answer)
    },
    [loaded, loanPaymentStatus, lookUpAccount]
  )

  // The Due card's lookup: a destination whose lookup failed is not asked for again until another successful answer
  // of the card's read arrives (`answer`; undefined while it refetches) or the lists are refreshed, and its row keeps
  // a plain title meanwhile. A failure of a logo's lookup (`LOGO_LOOKUP`) is taken as the current answer's.
  const lookUpDueDestination = useCallback(
    (transaction: Transaction, answer: string | undefined) => {
      const destinationId = !isLimited(transaction) ? transaction.transfer_to_account_id : undefined
      if (destinationId != null && failedDestinations.current.has(destinationId)) {
        const failedUnder = failedDestinations.current.get(destinationId)
        if (answer === undefined || failedUnder === answer) {
          return
        }
        if (failedUnder === LOGO_LOOKUP) {
          failedDestinations.current.set(destinationId, answer)
          return
        }
      }
      lookUpDestination(transaction, answer)
    },
    [lookUpDestination]
  )

  // An account a listed row or a Due statement names, for its logo (STU-813): looked up when `accounts` lacks it, once
  // until the lists are refreshed. One already answered, being asked for or failed since then is not asked for again,
  // so a render never asks; a transfer's row is classified from the same answer.
  const lookUpLogoAccount = useCallback(
    (accountId: number) => {
      if (!loaded || accountsById.has(accountId) || accountId in freshAccounts || failedDestinations.current.has(accountId)) {
        return
      }
      lookUpAccount(accountId, LOGO_LOOKUP)
    },
    [accountsById, loaded, freshAccounts, lookUpAccount]
  )

  return {
    resolvedDestinations,
    freshAccounts,
    resetLookups,
    loanPaymentStatus,
    lookUpDestination,
    lookUpDueDestination,
    lookUpLogoAccount,
  }
}
