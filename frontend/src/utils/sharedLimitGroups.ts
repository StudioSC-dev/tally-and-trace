import type { Account } from '../store/api'

type Linkable = Pick<Account, 'id' | 'account_type' | 'shares_limit_with_account_id'>

/** One entry of a type group on the Accounts page: a card on its own, or the cards that share one credit limit. */
export type LimitEntry<T> = { kind: 'account'; account: T } | { kind: 'group'; holder: T; members: T[] }

/**
 * A type group's accounts, in their order, with each shared credit limit gathered at its holder's place: a credit card
 * that uses no other card's limit, followed by the credit cards in `accounts` that point at it, in the list's order. A
 * holder with no member in `accounts` stays a card on its own, as does a member whose holder is not in `accounts` (it
 * is in the other section, filtered out, or not shown to the caller) and a card whose link the API does not show.
 * Every account appears exactly once.
 */
export function limitEntries<T extends Linkable>(accounts: readonly T[]): LimitEntry<T>[] {
  const holderIds = new Set(
    accounts.filter((a) => a.account_type === 'credit' && a.shares_limit_with_account_id == null).map((a) => a.id),
  )
  const membersOf = new Map<number, T[]>()
  for (const a of accounts) {
    const holderId = a.account_type === 'credit' ? a.shares_limit_with_account_id : null
    if (holderId != null && holderIds.has(holderId)) membersOf.set(holderId, [...(membersOf.get(holderId) ?? []), a])
  }
  const grouped = new Set([...membersOf.values()].flat().map((a) => a.id))
  const out: LimitEntry<T>[] = []
  for (const a of accounts) {
    if (grouped.has(a.id)) continue
    const members = membersOf.get(a.id)
    out.push(members ? { kind: 'group', holder: a, members } : { kind: 'account', account: a })
  }
  return out
}
