import { describe, it, expect } from 'vitest'
import { postingDateField } from './postingDate'

const DAY = '2026-11-21'
const NOW = new Date('2026-11-24T10:15:52.580Z')
const STORED = '2026-11-22T00:00:00Z'

describe('postingDateField', () => {
  it('sends the transaction day on a create posted with no date', () => {
    expect(postingDateField(true, undefined, null, DAY, NOW)).toBe('2026-11-21T00:00:00.000Z')
  })

  it('sends a typed date on a create as UTC midnight', () => {
    expect(postingDateField(true, '2026-11-20', null, DAY, NOW)).toBe('2026-11-20T00:00:00.000Z')
  })

  it('leaves a create not posted without one', () => {
    expect(postingDateField(false, undefined, null, DAY, NOW)).toBeUndefined()
  })

  it('omits a blank date on an edit of a posted row that has none', () => {
    expect(postingDateField(true, undefined, { isPosted: true, postingDate: null }, DAY, NOW)).toBeUndefined()
    expect(postingDateField(true, undefined, { isPosted: true }, DAY, NOW)).toBeUndefined()
  })

  it('sends the same day on an edit of a posted row whose date is untouched', () => {
    expect(postingDateField(true, '2026-11-22', { isPosted: true, postingDate: STORED }, DAY, NOW)).toBe('2026-11-22T00:00:00.000Z')
  })

  it('clears the date on an edit of a posted row when the user empties it', () => {
    expect(postingDateField(true, undefined, { isPosted: true, postingDate: STORED }, DAY, NOW)).toBeNull()
  })

  it('sends the transaction day on an edit that posts a pending row with the date cleared', () => {
    expect(postingDateField(true, undefined, { isPosted: false, postingDate: null }, DAY, NOW)).toBe('2026-11-21T00:00:00.000Z')
    expect(postingDateField(true, undefined, { isPosted: false, postingDate: STORED }, DAY, NOW)).toBe('2026-11-21T00:00:00.000Z')
  })

  it('a blank posting date on a row being posted is its transaction day', () => {
    // UTC midnight of the transaction day, as a typed day is sent, never the moment of saving.
    for (const editing of [null, { isPosted: false, postingDate: null }, { isPosted: false, postingDate: STORED }]) {
      expect(postingDateField(true, undefined, editing, '2026-11-21')).toBe('2026-11-21T00:00:00.000Z')
      expect(postingDateField(true, undefined, editing, '2026-12-25')).toBe('2026-12-25T00:00:00.000Z')
    }
    // The rules for a row that was already posted stay (STU-784).
    expect(postingDateField(true, undefined, { isPosted: true, postingDate: null }, '2026-11-21')).toBeUndefined()
    expect(postingDateField(true, undefined, { isPosted: true, postingDate: STORED }, '2026-11-21')).toBeNull()
  })

  it('stamps now when no transaction day is passed', () => {
    expect(postingDateField(true, undefined, null, undefined, NOW)).toBe('2026-11-24T10:15:52.580Z')
  })

  it('sends a typed date on an edit as UTC midnight', () => {
    expect(postingDateField(true, '2026-11-23', { isPosted: true, postingDate: null }, DAY, NOW)).toBe('2026-11-23T00:00:00.000Z')
  })

  it('clears the stored date when an edit unposts the row', () => {
    expect(postingDateField(false, undefined, { isPosted: true, postingDate: STORED }, DAY, NOW)).toBeNull()
  })

  it('omits the date when an edit unposts a row that has none, or keeps a row pending', () => {
    expect(postingDateField(false, undefined, { isPosted: true, postingDate: null }, DAY, NOW)).toBeUndefined()
    expect(postingDateField(false, undefined, { isPosted: false, postingDate: STORED }, DAY, NOW)).toBeUndefined()
  })
})
