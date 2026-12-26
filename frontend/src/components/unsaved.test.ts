import { describe, expect, it } from 'vitest'
import { asFigure } from './unsaved'

describe('asFigure', () => {
  it('takes one amount written two ways for the same', () => {
    expect(asFigure('1500.00')).toBe(asFigure('1500'))
    expect(asFigure('0')).toBe(0)
  })
  it('keeps what is empty or not a number as it was typed', () => {
    for (const typed of ['', ' ', '12abc', '-']) expect(asFigure(typed)).toBe(typed)
  })
})
