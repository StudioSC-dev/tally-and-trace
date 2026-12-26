// Which of a person's last expenses the entry form offers to fill in again (STU-996).
import { descriptionKey } from '@tally-trace/shared'
import type { Transaction } from '../../store/api'

export interface RecentEntry {
  description: string
  /** In its account's currency. */
  amount: number
  currency: string
  accountId: number
  /** None when it had none, or one that can't be chosen for an expense now. */
  categoryId?: number
}

const MOST = 3

/** What the form can take now. */
export interface RecentUsable {
  /** The currency of an account the person may add to, by its id. */
  accounts: ReadonlyMap<number, string>
  /** The categories offered for an expense. */
  categories: ReadonlySet<number>
}

/**
 * The first three of `rows`, newest first, that can be entered again: with a description of their own, an amount, no
 * recurring entry, and an account the person may add to. A row they see only part of is never one.
 */
export function recentEntriesOf(rows: readonly Transaction[], { accounts, categories }: RecentUsable): RecentEntry[] {
  const kept: RecentEntry[] = []
  const said = new Set<string>()
  for (const row of rows) {
    if (kept.length === MOST) break
    if (row.view !== 'full' || row.budget_entry_id || !(row.amount > 0)) continue
    const description = row.description?.trim() ?? ''
    const currency = accounts.get(row.account_id)
    // An amount recorded in another currency than the account has now would read as something else.
    if (description === '' || currency === undefined || (row.currency && row.currency !== currency)) continue
    const key = descriptionKey(description)
    if (said.has(key)) continue
    said.add(key)
    const categoryId = row.category_id ?? undefined
    kept.push({
      description,
      amount: row.amount,
      currency,
      accountId: row.account_id,
      ...(categoryId !== undefined && categories.has(categoryId) ? { categoryId } : {}),
    })
  }
  return kept
}
