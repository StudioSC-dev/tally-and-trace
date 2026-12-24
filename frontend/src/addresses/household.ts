import { monthParam, oneOf, positiveId } from '../utils/search'

/** The choices the Household address carries: whose, which tab, and the Monthly range (STU-971). */
export function readHousehold(raw: Record<string, unknown>): { sharer?: number; tab?: Exclude<Tab, 'dashboard'>; from?: string; to?: string } {
  return {
    sharer: positiveId(raw.sharer),
    tab: oneOf(raw.tab, ['transactions', 'upcoming', 'monthly'] as const),
    from: monthParam(raw.from),
    to: monthParam(raw.to),
  }
}

export type Tab = 'dashboard' | 'transactions' | 'upcoming' | 'monthly'
