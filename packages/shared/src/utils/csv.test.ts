import { describe, expect, it } from 'vitest'
import { csvField, toCsv } from './csv'

describe('csvField', () => {
  it('leaves a plain value unchanged', () => {
    expect(csvField('Lunch')).toBe('Lunch')
  })

  it('leaves an empty field empty', () => {
    expect(csvField('')).toBe('')
  })

  it('quotes a value with a comma', () => {
    expect(csvField('Food, drink')).toBe('"Food, drink"')
  })

  it('doubles inner quotes', () => {
    expect(csvField('The "big" one')).toBe('"The ""big"" one"')
  })

  it('quotes a value with a line break', () => {
    expect(csvField('a\nb')).toBe('"a\nb"')
    expect(csvField('a\r\nb')).toBe('"a\r\nb"')
  })
})

describe('toCsv', () => {
  it('joins lines with CRLF and keeps embedded newlines inside quotes', () => {
    const text = toCsv(['Date', 'Description'], [['2026-12-14', 'a\nb'], ['2026-12-13', '']])
    expect(text).toBe('Date,Description\r\n2026-12-14,"a\nb"\r\n2026-12-13,')
  })

  it('writes only the header when there are no rows', () => {
    expect(toCsv(['A', 'B'], [])).toBe('A,B')
  })
})
