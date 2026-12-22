// Reading the choices an address carries (STU-971). Each reader returns undefined for a missing or unknown value, so
// the control keeps its default and the other values still apply.

export const positiveId = (value: unknown): number | undefined => {
  const id = Number(value)
  return Number.isInteger(id) && id > 0 ? id : undefined
}

export const oneOf = <T extends string | number | boolean>(value: unknown, allowed: readonly T[]): T | undefined =>
  allowed.find((option) => option === value)

/** Typed text. The router reads `?q=123` as a number, so a number or boolean is taken back as its text. */
export const textParam = (value: unknown): string | undefined =>
  (typeof value === 'string' && value !== '') || typeof value === 'number' || typeof value === 'boolean' ? String(value) : undefined

/** The distinct values of a list that `read` accepts, or undefined for none. */
export function listParam<T>(value: unknown, read: (item: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items = [...new Set(value.map(read).filter((item): item is T => item !== undefined))]
  return items.length > 0 ? items : undefined
}

/** A real calendar day, YYYY-MM-DD. The year may run long while it is being typed into a date input. */
export const dayParam = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined
  const parts = /^(\d{4,6})-(\d{2})-(\d{2})$/.exec(value)
  if (!parts) return undefined
  const [year, month, day] = [Number(parts[1]), Number(parts[2]), Number(parts[3])]
  const date = new Date(Date.UTC(2000, 0, 1))
  date.setUTCFullYear(year, month - 1, day)
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? value : undefined
}

export const monthParam = (value: unknown): string | undefined =>
  typeof value === 'string' && /^\d{4,6}-(0[1-9]|1[0-2])$/.test(value) ? value : undefined

/**
 * The search without the days or months (`keys`) whose year is not four digits within `first` to `last`, each dropped on
 * its own, or undefined when all are. For an address being arrived at: a year still being typed may not be one yet.
 */
export function withoutYearsOutside<S extends object>(search: S, keys: readonly (keyof S)[], first: number, last: number): S | undefined {
  const outside = keys.filter((key) => {
    const value: unknown = search[key]
    if (typeof value !== 'string') return false
    const year = value.split('-')[0] ?? ''
    return year.length !== 4 || Number(year) < first || Number(year) > last
  })
  if (outside.length === 0) return undefined
  const kept = { ...search }
  for (const key of outside) delete kept[key]
  return kept
}
