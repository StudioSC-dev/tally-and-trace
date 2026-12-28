import { describe, expect, it } from 'vitest'
import { listPlace } from './listPlace'

const SEEN = { top: 0, bottom: 800 }
const fieldAt = (top: number) => ({ top, bottom: top + 44 })

describe('listPlace', () => {
  it('opens below when the whole list fits there, even with more room above', () => {
    expect(listPlace(fieldAt(500), SEEN, undefined, 200)).toEqual({ placement: 'bottom start', maxHeight: 244 })
  })
  it('opens above when it does not fit below and there is more room above', () => {
    expect(listPlace(fieldAt(600), SEEN, undefined, 200)).toEqual({ placement: 'top start', maxHeight: 320 })
  })
  it('opens below on a tie', () => {
    expect(listPlace(fieldAt(378), SEEN, undefined, 400).placement).toBe('bottom start')
  })
  it('asks no more than 320 px to fit below', () => {
    expect(listPlace(fieldAt(100), SEEN, undefined, 900)).toEqual({ placement: 'bottom start', maxHeight: 320 })
  })
  it('counts only the room over a Save bar', () => {
    expect(listPlace(fieldAt(600), SEEN, 660, 44)).toEqual({ placement: 'top start', maxHeight: 320 })
  })
  it('counts only what is seen of the window', () => {
    expect(listPlace(fieldAt(300), { top: 80, bottom: 440 }, undefined, 200)).toEqual({ placement: 'top start', maxHeight: 208 })
  })
})
