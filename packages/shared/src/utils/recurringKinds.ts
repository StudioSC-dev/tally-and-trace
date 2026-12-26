import type { AccountType, BillingKind, BudgetEntry, Settlement } from '../types/api'

/** How an entry reads where it names its settlement: null names none, so it reads Scheduled. */
export function settlementLabel(settlement: Settlement | null | undefined): string {
  if (settlement === 'autopay') return 'Auto-pay'
  return settlement === 'manual' ? 'Manual' : 'Scheduled'
}

/** The groups of the recurring-entries list. */
export type KindGroupKey = 'income' | 'bills' | 'subscriptions' | 'cards' | 'shared'

/** The order groups appear in. */
export const KIND_ORDER: readonly KindGroupKey[] = ['income', 'bills', 'subscriptions', 'cards', 'shared']

export const KIND_LABELS: Record<KindGroupKey, string> = {
  income: 'Income',
  bills: 'Bills',
  subscriptions: 'Subscriptions',
  cards: 'Cards and loans',
  shared: 'Shared with you',
}

export interface KindGroup<T extends BudgetEntry = BudgetEntry> {
  key: KindGroupKey
  label: string
  entries: T[]
}

/**
 * Whether an entry is a subscription, whatever pays it: one charged to a card, which has that kind, or an open-ended
 * one paid from a bank account and marked as one, as the server's `plan_kind` has it.
 */
function isSubscription(entry: Exclude<BudgetEntry, { view: 'limited' }>): boolean {
  return entry.kind === 'subscription' || (entry.kind === 'cash' && entry.billing_kind === 'subscription' && entry.end_mode === 'indefinite')
}

/**
 * Whether each payment of an entry has its own amount, so that the person who pays it enters it (STU-1020): a bill on a
 * card, or one on a bank account that is marked as varying. `kind` is null for income and transfers, which the mark says
 * nothing of.
 */
export function billVaries(entry: { kind?: string | null | undefined; billing_kind?: BillingKind | null | undefined }): boolean {
  return entry.kind === 'bill' || (entry.kind === 'cash' && entry.billing_kind === 'bill')
}

/** The one group an entry is in. `accountTypeOf` tells a transfer into a card or a loan from any other. */
export function kindGroupOf(entry: BudgetEntry, accountTypeOf: (id: number) => AccountType | undefined): KindGroupKey {
  if (entry.view === 'limited') return 'shared'
  if (entry.transfer_to_account_id != null) {
    const into = accountTypeOf(entry.transfer_to_account_id)
    return into === 'credit' || into === 'loan' ? 'cards' : 'bills'
  }
  if (entry.entry_type === 'income') return 'income'
  if (entry.kind === 'installment') return 'cards'
  return isSubscription(entry) ? 'subscriptions' : 'bills'
}

/** Entries split into `KIND_ORDER` groups, empty ones dropped. Order within a group is kept. */
export function groupByKind<T extends BudgetEntry>(entries: readonly T[], accountTypeOf: (id: number) => AccountType | undefined): KindGroup<T>[] {
  const buckets = new Map<KindGroupKey, T[]>()
  for (const entry of entries) {
    const key = kindGroupOf(entry, accountTypeOf)
    const bucket = buckets.get(key)
    if (bucket) bucket.push(entry)
    else buckets.set(key, [entry])
  }
  return KIND_ORDER.flatMap((key) => {
    const bucket = buckets.get(key)
    return bucket ? [{ key, label: KIND_LABELS[key], entries: bucket }] : []
  })
}

/**
 * One option of the card-expense kind select. `billingKind` is what to send:
 * undefined sends nothing (the server derives it), null clears a stored override.
 */
export interface BillingKindChoice {
  id: 'automatic' | 'subscription' | 'bill' | 'installment'
  label: string
  billingKind: BillingKind | null | undefined
}

/**
 * The kind select for a card expense. Open-ended: Automatic (Utilities bills,
 * the rest subscribe) / Subscription / Bill. Capped: Installment (clears the
 * override) / Bill (amount varies).
 */
export function billingKindChoices(capped: boolean): BillingKindChoice[] {
  if (capped) {
    return [
      { id: 'installment', label: 'Installment', billingKind: null },
      { id: 'bill', label: 'Bill (amount varies)', billingKind: 'bill' },
    ]
  }
  return [
    { id: 'automatic', label: 'Automatic (Utilities to bill)', billingKind: undefined },
    { id: 'subscription', label: 'Subscription', billingKind: 'subscription' },
    { id: 'bill', label: 'Bill', billingKind: 'bill' },
  ]
}

/** Whether an entry is capped, as the server's `is_capped`: it ends after a number of runs that is set. */
export function isCappedEnd(endMode: string | null | undefined, maxOccurrences: number | null | undefined): boolean {
  return endMode === 'after_occurrences' && maxOccurrences != null
}

/**
 * The pick a card expense opens on. A capped one is an installment unless it is a bill;
 * a stored 'subscription' on it shows as Installment, because the server derives it so.
 */
export function kindChoiceFor(capped: boolean, billingKind: BillingKind | null | undefined): BillingKindChoice['id'] {
  if (billingKind === 'bill') return 'bill'
  if (capped) return 'installment'
  return billingKind === 'subscription' ? 'subscription' : 'automatic'
}

/**
 * Automatic cannot undo a stored kind, so it is offered only to an entry with no stored
 * non-null `billing_kind`: a new one, or one stored null.
 */
export function automaticOffered(storedBillingKind: BillingKind | null | undefined): boolean {
  return storedBillingKind == null
}

/** `billingKindChoices`, minus Automatic when `automaticOffered` is false. */
export function offeredKindChoices(capped: boolean, offerAutomatic: boolean): BillingKindChoice[] {
  return billingKindChoices(capped).filter((choice) => choice.id !== 'automatic' || offerAutomatic)
}

/**
 * The pick that stands after the Ends choice (or anything else) changes: always one of
 * `offeredKindChoices(capped, offerAutomatic)`. A bill stays a bill; a capped entry is an
 * installment; an open-ended one keeps a subscription and otherwise falls to Automatic,
 * or to Subscription where Automatic is not offered.
 */
export function settleKindChoice(
  capped: boolean,
  choice: BillingKindChoice['id'],
  offerAutomatic: boolean,
): BillingKindChoice['id'] {
  if (choice === 'bill') return 'bill'
  if (capped) return 'installment'
  if (choice === 'subscription') return 'subscription'
  return offerAutomatic ? 'automatic' : 'subscription'
}
