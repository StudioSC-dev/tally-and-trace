// What the "Usual spending" window (STU-992) works out: what is chosen in it, what that changes, and its lists.
import type { CurrencyCode, CurrencyEstimateFigures, EstimateChoice, EstimateSettings } from '@tally-trace/shared'

/** The choices the window holds: as saved, or as they stand in its draft. */
export interface Choices {
  /** In percent, from -30 to 30. */
  adjust: number
  /** The categories left out. */
  leftOut: ReadonlySet<number>
  /** The purchases chosen by hand. One that isn't here is up to the server. */
  purchases: ReadonlyMap<number, EstimateChoice>
}

export const choicesIn = ({ adjust, categories_left_out, entries }: EstimateSettings): Choices => ({
  adjust,
  leftOut: new Set(categories_left_out.map((c) => c.category_id)),
  purchases: new Map(entries.map((e) => [e.transaction_id, e.choice])),
})

/** One thing to save. A purchase with a `choice` of null goes back to being up to the server. */
export type Change = { kind: 'purchase'; id: number; choice: EstimateChoice | null } | { kind: 'category'; id: number; leftOut: boolean } | { kind: 'adjust'; adjust: number }

/** Whether two changes are to the same purchase, the same category, or both to the percentage. */
export const sameThing = (a: Change, b: Change): boolean => a.kind === b.kind && (a.kind === 'adjust' || b.kind === 'adjust' || a.id === b.id)

/**
 * What differs between two sets of choices, in the order it is saved: purchases, categories, then the percentage. What
 * `unknown` is about is always there as it is wanted now: whether it was saved isn't known.
 */
export function changesBetween(saved: Choices, wanted: Choices, unknown: readonly Change[] = []): Change[] {
  const ids = (kind: 'purchase' | 'category'): number[] => unknown.flatMap((c) => (c.kind === kind ? [c.id] : []))
  const [purchasesAgain, categoriesAgain] = [ids('purchase'), ids('category')]
  const purchases = [...new Set([...saved.purchases.keys(), ...wanted.purchases.keys(), ...purchasesAgain])]
  const categories = [...new Set([...saved.leftOut, ...wanted.leftOut, ...categoriesAgain])]
  return [
    ...purchases.filter((id) => saved.purchases.get(id) !== wanted.purchases.get(id) || purchasesAgain.includes(id)).map((id): Change => ({ kind: 'purchase', id, choice: wanted.purchases.get(id) ?? null })),
    ...categories.filter((id) => saved.leftOut.has(id) !== wanted.leftOut.has(id) || categoriesAgain.includes(id)).map((id): Change => ({ kind: 'category', id, leftOut: wanted.leftOut.has(id) })),
    ...(saved.adjust === wanted.adjust && !unknown.some((c) => c.kind === 'adjust') ? [] : [{ kind: 'adjust', adjust: wanted.adjust } as const]),
  ]
}

/** `choices` with one of them changed. */
export function withChange(choices: Choices, change: Change): Choices {
  if (change.kind === 'adjust') return { ...choices, adjust: change.adjust }
  if (change.kind === 'category') {
    const leftOut = new Set(choices.leftOut)
    if (change.leftOut) leftOut.add(change.id)
    else leftOut.delete(change.id)
    return { ...choices, leftOut }
  }
  const purchases = new Map(choices.purchases)
  if (change.choice === null) purchases.delete(change.id)
  else purchases.set(change.id, change.choice)
  return { ...choices, purchases }
}

/** The slider at "As usual" and every category on. Purchases stay as chosen. */
export const asUsual = (choices: Choices): Choices => ({ ...choices, adjust: 0, leftOut: new Set() })

export interface CategoryLine {
  key: string
  /** Null: one that can't be left out, since it isn't the person's own. */
  id: number | null
  name: string
  /** A month's part, before the slider. Null for one left out before, which the server sends no figures for. */
  amount: number | null
}

/** Every category once: those counted, the largest first as the server sends them, then those left out before. */
export function categoryLines({ categories }: CurrencyEstimateFigures, { categories_left_out }: EstimateSettings): CategoryLine[] {
  const before = new Set(categories_left_out.map((c) => c.category_id))
  return [
    ...categories
      .filter(({ category_id }) => category_id === null || !before.has(category_id))
      .map(({ category_id, name, everyday, one_offs }, i) => ({ key: `counted/${i}`, id: category_id, name, amount: everyday + one_offs })),
    ...categories_left_out.map(({ category_id, name }) => ({ key: `before/${category_id}`, id: category_id, name, amount: null })),
  ]
}

/** What is usually spent in a month with these choices. One put back adds nothing: its amount isn't known yet. */
export function monthWith(choices: Choices, lines: readonly CategoryLine[], spent: CurrencyEstimateFigures): number {
  const on = lines.filter((line) => line.amount !== null && (line.id === null || !choices.leftOut.has(line.id)))
  // With all that the server counts, it is the server's own total, which its parts may miss by a centavo.
  const usual = on.length === spent.categories.length ? spent.everyday_level + spent.one_off_share : on.reduce((sum, line) => sum + (line.amount ?? 0), 0)
  return usual * (1 + choices.adjust / 100)
}

export interface Purchase {
  id: number
  name: string
  date: string
  amount: number
  currency: CurrencyCode
  /** What follows its date. Unknown ones are left out. */
  about: string[]
}

const newestFirst = (a: Purchase, b: Purchase): number => b.date.localeCompare(a.date) || b.id - a.id
const known = (words: readonly (string | null | undefined)[]): string[] => words.filter((word): word is string => Boolean(word))

/** The one-offs and the monthly repeats that nothing was chosen for, and what was, each the newest first. */
export function purchaseLists({ currency, one_offs, monthly_repeats }: CurrencyEstimateFigures, { entries }: EstimateSettings, accountName: (id: number) => string | undefined) {
  const chosen = new Set(entries.map((e) => e.transaction_id))
  const listOf = (found: CurrencyEstimateFigures['one_offs']): Purchase[] =>
    found
      .filter((e) => !chosen.has(e.transaction_id))
      .map((e) => ({ id: e.transaction_id, name: e.category, date: e.date, amount: e.amount, currency, about: known([e.account_id === null ? null : accountName(e.account_id)]) }))
      .sort(newestFirst)
  return {
    oneOffs: listOf(one_offs),
    repeats: listOf(monthly_repeats),
    // In every currency: a choice made in one that has no figures now could not be taken back otherwise.
    chosen: entries
      .map((e): Purchase => ({
        id: e.transaction_id,
        name: e.description || e.category || 'No category',
        date: e.date,
        amount: e.amount,
        currency: e.currency,
        about: known([e.description ? e.category : null, e.account_name]),
      }))
      .sort(newestFirst),
  }
}
