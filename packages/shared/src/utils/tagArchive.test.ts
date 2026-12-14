import { describe, expect, it } from 'vitest'
import type { Tag } from '../types/api'
import {
  autoArchivePreview,
  dayAfter,
  formatTagDay,
  isArchivedTagRefusal,
  pickerTags,
  splitArchivedTags,
  tagOffered,
  tagFormBody,
  tagKindLabel,
} from './tagArchive'
import type { TagFormValues } from './tagArchive'

const tag = (over: Partial<Tag> = {}): Tag => ({
  id: 1, name: 'Trip', color: '#2563eb', is_system: false, created_at: '2026-01-01T00:00:00',
  kind: 'long_lived', starts_on: null, ends_on: null, archive_state: null, archived: false, archived_on: null,
  ...over,
})
const form = (over: Partial<TagFormValues> = {}): TagFormValues => ({
  name: 'Trip', color: '#2563eb', kind: 'long_lived', mode: 'manual', starts_on: '', ends_on: '', ...over,
})

describe('dayAfter and formatTagDay', () => {
  it('adds one calendar day across month, year and leap boundaries', () => {
    expect(dayAfter('2027-02-11')).toBe('2027-02-12')
    expect(dayAfter('2027-02-28')).toBe('2027-03-01')
    expect(dayAfter('2028-02-28')).toBe('2028-02-29')
    expect(dayAfter('2026-12-31')).toBe('2027-01-01')
  })
  it('refuses a string that is not a real day', () => {
    expect(() => dayAfter('2027-02-30')).toThrow()
    expect(() => dayAfter('nope')).toThrow()
  })
  it('formats the day as written, not shifted by the local time zone', () => {
    expect(formatTagDay('2027-02-11')).toBe('Feb 11, 2027')
    expect(formatTagDay('2027-01-01')).toBe('Jan 1, 2027')
  })
})

describe('tagKindLabel', () => {
  it('names the three badges', () => {
    expect(tagKindLabel({ kind: 'long_lived', is_system: true })).toBe('Long-lived · system')
    expect(tagKindLabel({ kind: 'long_lived', is_system: false })).toBe('Long-lived')
    expect(tagKindLabel({ kind: 'temporary', is_system: false })).toBe('Temporary')
  })
})

describe('splitArchivedTags and pickerTags', () => {
  const tags = [tag({ id: 1 }), tag({ id: 2, archived: true }), tag({ id: 3 }), tag({ id: 4, archived: true })]
  it('splits in API order and treats a missing flag as active', () => {
    const withMissingFlag: { id: number; archived?: boolean }[] = [...tags, { id: 5 }]
    const split = splitArchivedTags(withMissingFlag)
    expect(split.active.map((t) => t.id)).toEqual([1, 3, 5])
    expect(split.archived.map((t) => t.id)).toEqual([2, 4])
  })
  it('offers active tags and only the archived ones selected or already on the record', () => {
    expect(pickerTags(tags, [], []).map((t) => t.id)).toEqual([1, 3])
    expect(pickerTags(tags, [2], []).map((t) => t.id)).toEqual([1, 2, 3])
    expect(pickerTags(tags, [], [4]).map((t) => t.id)).toEqual([1, 3, 4])
    expect(pickerTags(tags, [2], [4]).map((t) => t.id)).toEqual([1, 2, 3, 4])
  })
})

describe('autoArchivePreview', () => {
  const dated = form({ kind: 'temporary', mode: 'end_date', ends_on: '2027-02-11' })
  it('previews the day after Ends for a new or never-archived tag', () => {
    expect(autoArchivePreview(null, dated)).toBe('2027-02-12')
    expect(autoArchivePreview(tag({ kind: 'temporary' }), dated)).toBe('2027-02-12')
  })
  it('shows nothing for a long-lived form, manual mode or no valid Ends date', () => {
    expect(autoArchivePreview(null, { ...dated, kind: 'long_lived' })).toBeNull()
    expect(autoArchivePreview(null, { ...dated, mode: 'manual' })).toBeNull()
    expect(autoArchivePreview(null, { ...dated, ends_on: '' })).toBeNull()
    expect(autoArchivePreview(null, { ...dated, ends_on: '2027-02-31' })).toBeNull()
  })
  it('shows nothing for a hand-archived tag, even after the date changes', () => {
    const archived = tag({ kind: 'temporary', ends_on: '2027-02-01', archive_state: 'archived', archived: true })
    expect(autoArchivePreview(archived, dated)).toBeNull()
  })
  it('shows a kept tag the preview only once its Ends date changes', () => {
    const kept = tag({ kind: 'temporary', ends_on: '2027-02-11', archive_state: 'kept' })
    expect(autoArchivePreview(kept, dated)).toBeNull()
    expect(autoArchivePreview(kept, { ...dated, ends_on: '2027-03-01' })).toBe('2027-03-02')
  })
})

describe('isArchivedTagRefusal', () => {
  it('matches the 400 that names an archived tag', () => {
    expect(isArchivedTagRefusal(400, 'Tag "Taiwan Trip" is archived')).toBe(true)
  })
  it('matches a tag name with a line break', () => {
    expect(isArchivedTagRefusal(400, 'Tag "Taiwan\nTrip" is archived')).toBe(true)
  })
  it('refuses another status, a non-string detail or a detail that only looks similar', () => {
    expect(isArchivedTagRefusal(409, 'Tag "Trip" is archived')).toBe(false)
    expect(isArchivedTagRefusal(400, [{ msg: 'Tag "Trip" is archived' }])).toBe(false)
    expect(isArchivedTagRefusal(400, undefined)).toBe(false)
    expect(isArchivedTagRefusal(400, 'Tag not found')).toBe(false)
    expect(isArchivedTagRefusal(400, 'Tag" is archived')).toBe(false)
    expect(isArchivedTagRefusal(400, 'Tag "" is archived')).toBe(false)
  })
})

describe('tagFormBody', () => {
  it('keeps a long-lived create and rename to name and colour', () => {
    expect(tagFormBody(null, form())).toEqual({ name: 'Trip', color: '#2563eb' })
    expect(tagFormBody(tag(), form({ name: 'Trip 2' }))).toEqual({ name: 'Trip 2', color: '#2563eb' })
  })
  it('creates a temporary tag with and without dates', () => {
    expect(tagFormBody(null, form({ kind: 'temporary' }))).toEqual({ name: 'Trip', color: '#2563eb', kind: 'temporary' })
    expect(tagFormBody(null, form({ kind: 'temporary', mode: 'end_date', ends_on: '2027-02-11' })))
      .toEqual({ name: 'Trip', color: '#2563eb', kind: 'temporary', ends_on: '2027-02-11' })
    expect(tagFormBody(null, form({ kind: 'temporary', mode: 'end_date', starts_on: '2027-02-01', ends_on: '2027-02-11' })))
      .toEqual({ name: 'Trip', color: '#2563eb', kind: 'temporary', starts_on: '2027-02-01', ends_on: '2027-02-11' })
  })
  it('ignores dates left in the form when the mode is manual or the kind long-lived', () => {
    expect(tagFormBody(null, form({ kind: 'temporary', ends_on: '2027-02-11' })))
      .toEqual({ name: 'Trip', color: '#2563eb', kind: 'temporary' })
    expect(tagFormBody(null, form({ mode: 'end_date', ends_on: '2027-02-11' }))).toEqual({ name: 'Trip', color: '#2563eb' })
  })
  it('sends only what differs on an edit', () => {
    const stored = tag({ kind: 'temporary', starts_on: '2027-02-01', ends_on: '2027-02-11' })
    const same = form({ kind: 'temporary', mode: 'end_date', starts_on: '2027-02-01', ends_on: '2027-02-11' })
    expect(tagFormBody(stored, same)).toEqual({ name: 'Trip', color: '#2563eb' })
    expect(tagFormBody(stored, { ...same, ends_on: '2027-02-20' })).toEqual({ name: 'Trip', color: '#2563eb', ends_on: '2027-02-20' })
  })
  it('clears both dates when a dated tag goes to manual archive', () => {
    const stored = tag({ kind: 'temporary', starts_on: '2027-02-01', ends_on: '2027-02-11' })
    expect(tagFormBody(stored, form({ kind: 'temporary', mode: 'manual' })))
      .toEqual({ name: 'Trip', color: '#2563eb', starts_on: null, ends_on: null })
  })
  it('sends kind alone to switch to long-lived, and kind with dates to switch to temporary', () => {
    const stored = tag({ kind: 'temporary', ends_on: '2027-02-11' })
    expect(tagFormBody(stored, form({ kind: 'long_lived', mode: 'end_date', ends_on: '2027-02-11' })))
      .toEqual({ name: 'Trip', color: '#2563eb', kind: 'long_lived' })
    expect(tagFormBody(tag(), form({ kind: 'temporary', mode: 'end_date', ends_on: '2027-02-11' })))
      .toEqual({ name: 'Trip', color: '#2563eb', kind: 'temporary', ends_on: '2027-02-11' })
  })
  it('sends the Household tag colour only', () => {
    expect(tagFormBody(tag({ is_system: true }), form({ name: 'Other', color: '#111111' }))).toEqual({ color: '#111111' })
  })
})

describe('tagOffered', () => {
  it('rules out an archived tag and a dated tag past its end date, but not a kept one', () => {
    expect(tagOffered(tag(), '2026-03-13')).toBe(true)
    expect(tagOffered(tag({ archived: true, archive_state: 'archived' }), '2026-03-13')).toBe(false)
    expect(tagOffered(tag({ kind: 'temporary', ends_on: '2026-03-12' }), '2026-03-12')).toBe(true)
    expect(tagOffered(tag({ kind: 'temporary', ends_on: '2026-03-12' }), '2026-03-13')).toBe(false)
    expect(tagOffered(tag({ kind: 'temporary', ends_on: '2026-03-12', archive_state: 'kept' }), '2026-03-13')).toBe(true)
  })
})
