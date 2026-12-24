import { positiveId } from '../utils/search'

/** The choice the Accounts address carries (STU-971). */
export const readAccounts = (raw: Record<string, unknown>): { tag?: number } => ({ tag: positiveId(raw.tag) })
