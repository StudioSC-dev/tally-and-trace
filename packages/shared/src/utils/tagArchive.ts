import type { Tag, TagCreate, TagKind, TagUpdate } from '../types/api'

/**
 * Temporary tags (STU-903): the archive rules the Settings form, the tag picker, the chips and the
 * filter share. The server decides what is archived; these helpers only read its answer and build
 * the request body.
 */

/** How a temporary tag ends: when a person archives it, or on its own the day after an end date. */
export type TagArchiveMode = 'manual' | 'end_date'

/** The Settings tag form. The date fields are `YYYY-MM-DD` or empty. */
export interface TagFormValues {
  name: string
  color: string
  kind: TagKind
  mode: TagArchiveMode
  starts_on: string
  ends_on: string
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/

/** A `YYYY-MM-DD` string that names a real calendar day, as a UTC date. Otherwise null. */
function parseDay(day: string): Date | null {
  const m = DAY.exec(day)
  if (!m) return null
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return date.toISOString().slice(0, 10) === day ? date : null
}

/** The calendar day after `day` (`YYYY-MM-DD`), by UTC date arithmetic so no time zone shifts it. */
export function dayAfter(day: string): string {
  const date = parseDay(day)
  if (!date) throw new Error(`Not a YYYY-MM-DD day: ${day}`)
  date.setUTCDate(date.getUTCDate() + 1)
  return date.toISOString().slice(0, 10)
}

/**
 * A `YYYY-MM-DD` day as "Feb 11, 2027". It formats in UTC: `formatDate` reads the string as UTC
 * midnight and formats it in local time, which shows the day before west of UTC.
 */
export function formatTagDay(day: string): string {
  const date = parseDay(day)
  if (!date) return day
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

/** The kind badge text: "Long-lived · system" for Household, "Long-lived" or "Temporary". */
export function tagKindLabel(tag: Pick<Tag, 'kind' | 'is_system'>): string {
  if (tag.kind === 'temporary') return 'Temporary'
  return tag.is_system ? 'Long-lived · system' : 'Long-lived'
}

/**
 * Whether a tag may be put on a record today (`today` is the Manila day). The cached `archived` flag can be a day
 * old, so a dated tag past its end date counts as archived too, unless its owner kept it (`archive_state` 'kept').
 */
export function tagOffered(tag: Pick<Tag, 'archived' | 'ends_on' | 'archive_state'>, today: string): boolean {
  if (tag.archived) return false
  return !(tag.ends_on !== null && tag.archive_state === null && tag.ends_on < today)
}

/** Splits tags into the active ones and the archived ones, each in the order the API gave. */
export function splitArchivedTags<T extends { archived?: boolean }>(tags: readonly T[]): { active: T[]; archived: T[] } {
  const active: T[] = []
  const archived: T[] = []
  for (const tag of tags) (tag.archived ? archived : active).push(tag)
  return { active, archived }
}

/**
 * The tags a picker offers: every active tag, plus an archived one that is selected in the open form
 * (`value`) or already on the saved record (`linkedIds`), so it can be shown, removed and picked again.
 */
export function pickerTags<T extends { id: number; archived?: boolean }>(
  tags: readonly T[],
  value: readonly number[],
  linkedIds: readonly number[],
): T[] {
  return tags.filter((tag) => !tag.archived || value.includes(tag.id) || linkedIds.includes(tag.id))
}

/**
 * The day a tag archives itself, for the form's preview ("archives itself Feb 12, 2027"). Only when the form is
 * temporary, in end-date mode, with a real Ends date, and saving would leave `archive_state` NULL: a hand-archived
 * tag stays archived, and a kept tag whose Ends date is unchanged stays kept.
 */
export function autoArchivePreview(
  tag: Pick<Tag, 'archive_state' | 'ends_on'> | null,
  form: Pick<TagFormValues, 'kind' | 'mode' | 'ends_on'>,
): string | null {
  if (form.kind !== 'temporary' || form.mode !== 'end_date' || !parseDay(form.ends_on)) return null
  if (tag?.archive_state === 'archived') return null
  if (tag?.archive_state === 'kept' && tag.ends_on === form.ends_on) return null
  return dayAfter(form.ends_on)
}

/**
 * True when a refused save names an archived tag: a 400 whose `detail` is `Tag "<name>" is archived`.
 * It matches the prefix and suffix rather than a pattern, because a tag name may hold line breaks.
 */
export function isArchivedTagRefusal(status: unknown, detail: unknown): boolean {
  if (status !== 400 || typeof detail !== 'string') return false
  const prefix = 'Tag "'
  const suffix = '" is archived'
  return detail.length > prefix.length + suffix.length && detail.startsWith(prefix) && detail.endsWith(suffix)
}

/**
 * The POST or PUT body for the tag form. A long-lived create stays `{ name, color }`. An edit sends `kind` and the
 * dates only when they differ from the stored tag, so a long-lived tag's body is what it was before STU-903.
 * Manual archive on a dated tag sends null dates, and long-lived sends `kind` alone (the server clears the dates).
 * The Household tag sends its colour only.
 */
export function tagFormBody(tag: null, form: TagFormValues): TagCreate
export function tagFormBody(tag: Tag, form: TagFormValues): TagUpdate
export function tagFormBody(tag: Tag | null, form: TagFormValues): TagCreate | TagUpdate {
  if (tag?.is_system) return { color: form.color }
  const dated = form.kind === 'temporary' && form.mode === 'end_date'
  const ends = dated ? form.ends_on || null : null
  const starts = dated ? form.starts_on || null : null
  if (!tag) {
    const create: TagCreate = { name: form.name, color: form.color }
    if (form.kind === 'temporary') create.kind = 'temporary'
    if (ends) create.ends_on = ends
    if (starts) create.starts_on = starts
    return create
  }
  const update: TagUpdate = { name: form.name, color: form.color }
  if (form.kind !== tag.kind) update.kind = form.kind
  if (form.kind === 'temporary') {
    if (ends !== tag.ends_on) update.ends_on = ends
    if (starts !== tag.starts_on) update.starts_on = starts
  }
  return update
}
