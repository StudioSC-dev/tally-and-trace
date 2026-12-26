import { describe, expect, it } from 'vitest'
import { closesAt, speedDown } from './sheetDrag'

describe('when a sheet that is let go of closes', () => {
  it('goes by how far down it is once the finger is still', () => {
    expect(closesAt(130, 0)).toBe(false)
    expect(closesAt(131, 0)).toBe(true)
  })

  it('goes by how fast it was, from a little way down', () => {
    expect(closesAt(25, 0.6), 'not faster').toBe(false)
    expect(closesAt(25, 0.61)).toBe(true)
    expect(closesAt(24, 5), 'not far enough').toBe(false)
    expect(closesAt(25, 5)).toBe(true)
    expect(closesAt(129, -5), 'on its way up').toBe(false)
    expect(closesAt(131, -5), 'far enough, whichever way it goes').toBe(true)
    expect(closesAt(-44, 5), 'pulled up').toBe(false)
  })

  it('takes the speed of the last movement', () => {
    expect(speedDown({ y: 100, ms: 1000 }, { y: 112, ms: 1016 }, 1016)).toBe(0.75)
    expect(speedDown({ y: 112, ms: 1000 }, { y: 100, ms: 1016 }, 1016)).toBe(-0.75)
  })

  it('has none once that is over 80 ms ago', () => {
    const [from, to] = [{ y: 100, ms: 1000 }, { y: 112, ms: 1016 }]
    expect(speedDown(from, to, 1096)).toBe(0.75)
    expect(speedDown(from, to, 1097)).toBe(0)
  })

  it('has none for two movements at one time, or for none', () => {
    expect(speedDown({ y: 100, ms: 1000 }, { y: 112, ms: 1000 }, 1000)).toBe(0)
    expect(speedDown({ y: 100, ms: 1000 }, { y: 100, ms: 1000 }, 1000)).toBe(0)
  })
})
