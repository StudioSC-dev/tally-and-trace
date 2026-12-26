// What the details of Home's due rows say (STU-997), which come with the windows (HomeDueWindows.tsx): nothing of what
// Home itself loads may be imported here, types only.
import { settlementLabel } from '@tally-trace/shared'
import type { BudgetEntry } from '@tally-trace/shared'
import type { DueItem, DueLookups } from '../due/dueItem'
import { entryFacts, missedAmount, missedShows, rowShows } from '../due/dueItemFacts'
import type { HomeDueItem } from './homeDueItem'

type Names = Pick<DueLookups, 'categoryOf'>

function factsOf({ row, amount, dateInFull: due, accountText, what, type }: HomeDueItem, today: string, entry: BudgetEntry | undefined, names: Names): DueItem['facts'] {
  if (row.kind === 'limited') return []
  if (row.kind === 'missed') {
    const { missed } = row
    const facts = entryFacts({ amount: missedAmount(missed, entry, today), due, what, type, kind: missed.recurring_kind, entry, accountText: missed.accountName }, names)
    // What each date costs is the entry's to say where the snapshot has no amounts, not something kept from the reader.
    return entry !== undefined || missed.dates !== null ? facts : facts.filter(([label]) => label !== 'Amount')
  }
  const { overflowName, settlement } = row
  const known: [string, string | null | undefined][] = [['Amount', amount?.text], ['Due', due], ['Kind', what], ['Account', accountText]]
  const facts =
    row.kind === 'budget_entry'
      ? entryFacts({ amount: amount?.text ?? '', due, what, type, kind: row.recurringKind, entry, accountText }, names)
      : known.filter((fact): fact is [string, string] => fact[1] != null)
  if (overflowName !== null) facts.splice(facts.findIndex(([label]) => label === 'Account') + 1, 0, ['Overflow', overflowName])
  if (settlement !== null && !facts.some(([label]) => label === 'Settled by')) facts.push(['Settled by', settlementLabel(settlement)])
  return facts
}

/** A row of Home's "Due next" with what its details say, and how they say the rest once they have read its recurring entry. */
export function withDetails(item: HomeDueItem, today: string): DueItem {
  const { row } = item
  const shows = row.kind === 'missed' ? missedShows(row.missed) : row.kind === 'limited' ? undefined : rowShows(row.day, row)
  const withEntry: DueItem['withEntry'] = (entry, categoryOf) => {
    const read = item.withRead(entry)
    return { ...read, shows, facts: factsOf(read, today, entry, { categoryOf }) }
  }
  return { ...item, shows, facts: factsOf(item, today, undefined, { categoryOf: () => undefined }), ...(item.entryId === null ? {} : { withEntry }) }
}
