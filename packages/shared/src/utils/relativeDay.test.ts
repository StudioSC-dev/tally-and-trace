import { describe, expect, it } from 'vitest'
import { relativeEntryDay } from './relativeDay'

describe('relativeEntryDay', () => {
  const today = '2026-10-16'

  it('labels today, yesterday and tomorrow by wall day', () => {
    expect(relativeEntryDay('2026-10-16T16:45:00Z', today)).toBe('Today')
    expect(relativeEntryDay('2026-10-15T00:00:00Z', today)).toBe('Yesterday')
    expect(relativeEntryDay('2026-10-17T23:00:00Z', today)).toBe('Tomorrow')
  })

  it('counts the days to any other day, over the end of a month or a year', () => {
    expect(relativeEntryDay('2026-10-13T00:00:00Z', today)).toBe('3 days ago')
    expect(relativeEntryDay('2026-10-14T23:59:00Z', today)).toBe('2 days ago')
    expect(relativeEntryDay('2026-10-18T00:00:00Z', today)).toBe('In 2 days')
    expect(relativeEntryDay('2026-11-01T00:00:00Z', today)).toBe('In 16 days')
    expect(relativeEntryDay('2025-10-16T00:00:00Z', today)).toBe('365 days ago')
  })
})
