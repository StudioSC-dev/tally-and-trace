import type { PickerGroup, PickerId } from './pickerOptions'

/** Every option id in a group and its nested groups, in list order, each once. */
export function groupOptionIds(group: PickerGroup): PickerId[] {
  const out: PickerId[] = []
  const seen = new Set<PickerId>()
  const walk = (g: PickerGroup): void => {
    for (const o of g.options) {
      if (seen.has(o.id)) continue
      seen.add(o.id)
      out.push(o.id)
    }
    for (const c of g.children ?? []) walk(c)
  }
  walk(group)
  return out
}

/** How many of a group's ids are selected: all of them, some, or none (none for a group with no ids). */
export type GroupCheckState = 'all' | 'some' | 'none'

export function groupCheckState(ids: readonly PickerId[], selected: readonly PickerId[]): GroupCheckState {
  if (ids.length === 0) return 'none'
  const chosen = new Set(selected)
  const n = ids.filter((id) => chosen.has(id)).length
  return n === 0 ? 'none' : n === ids.length ? 'all' : 'some'
}

/**
 * Ticks or clears every id in `ids`. Ticking keeps the selection's order and adds the ids not yet in it after it, in
 * the order given; clearing removes them and keeps the rest in order. Ids outside `ids` never change.
 */
export function setIdsChecked(selected: readonly PickerId[], ids: readonly PickerId[], checked: boolean): PickerId[] {
  if (checked) {
    const have = new Set(selected)
    const added = ids.filter((id) => !have.has(id) && have.add(id) !== undefined)
    return [...selected, ...added]
  }
  const drop = new Set(ids)
  return selected.filter((id) => !drop.has(id))
}

/** Whether two selections hold the same ids in the same order. */
export function sameIds(a: readonly PickerId[], b: readonly PickerId[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i])
}
