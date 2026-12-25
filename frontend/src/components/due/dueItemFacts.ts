// What a due item's details say of it, whichever page lists it. A file of its own, so that a page can load it with the
// details (STU-997).
import { formatScheduleLabel, settlementLabel, shortDay } from '@tally-trace/shared'
import type { BudgetEntry, DueMissedRow } from '@tally-trace/shared'
import { formatAmount } from '../../utils/amount'
import type { AmountKind } from '../../utils/amount'
import type { CurrencyCode } from '../../utils/currency'
import { estimateText } from '../../utils/fx'
import type { DueItem, DueLookups } from './dueItem'

/** Whether the entry's amount is only a guess at the next one: a bill and an income are asked for theirs each time. */
const varies = (type: string | null, kind: string | null): boolean => type === 'income' || kind === 'bill'

interface FactsOf {
  amount: string
  due: string | null
  what: string
  type: string | null
  kind: string | null
  entry: BudgetEntry | undefined
  accountText: string | null
}

export function entryFacts({ amount, due, what, type, kind, entry, accountText }: FactsOf, { categoryOf }: Pick<DueLookups, 'categoryOf'>): DueItem['facts'] {
  const full = entry !== undefined && entry.view !== 'limited' ? entry : undefined
  const category = full === undefined ? undefined : full.view === 'full' ? (full.category_id != null ? categoryOf(full.category_id) : undefined) : full.category_name
  const facts: [string, string | null | undefined][] = [
    ['Amount', amount],
    ['Due', due],
    ['Kind', what],
    ['Repeats', full && formatScheduleLabel(full.cadence, full)],
    ['Account', accountText],
    ['Category', category],
    ['Settled by', full && settlementLabel(full.settlement)],
    ['Fixed or estimate', varies(type, kind) ? 'Estimate' : 'Fixed'],
    ['Tags', full && full.tags.length > 0 ? full.tags.map((tag) => (tag.archived ? `${tag.name} (archived)` : tag.name)).join(', ') : null],
  ]
  return facts.filter((fact): fact is [string, string] => typeof fact[1] === 'string' && fact[1] !== '')
}

/** The entry's own amount for its next date, for a row that has none. */
export function entryAmount(entry: BudgetEntry | undefined): string | null {
  if (entry === undefined || entry.view === 'limited') return null
  const kind: AmountKind = entry.entry_type === 'income' ? 'in' : 'out'
  return formatAmount(kind, entry.next_occurrence_amount ?? entry.amount, entry.currency as CurrencyCode)
}

/** What each missed date costs: the payables' own amounts where the row has them, or else the entry's. */
export function missedAmount(row: DueMissedRow, entry: BudgetEntry | undefined, today: string): string {
  const days = new Map<string, string[]>()
  for (const { amount, currency, estimate, effectiveDate } of row.dates ?? []) {
    if (currency === null) continue
    const text = estimateText(amount, currency, estimate)
    days.set(text, [...(days.get(text) ?? []), shortDay(effectiveDate, today)])
  }
  if (days.size > 1) return [...days].map(([text, of]) => `${text} for ${of.length === 1 ? of[0] : `each of ${of.length} dates`}`).join(', ')
  const each = [...days.keys()][0] ?? entryAmount(entry)
  return each === null ? 'Not shown to you' : row.count > 1 ? `${each} for each date` : each
}
