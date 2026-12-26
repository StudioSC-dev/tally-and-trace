// STU-991: the forecast chart's steps, its dates and the place of the low label.
import { describe, expect, it } from 'vitest'
import { LABEL_GAP, dateMarks, dayAt, placeLabel, roundScale, roundStep, shortAmount, threeStepScale } from './chartScale'
import type { Box, LabelSpace, Point } from './chartScale'

const days = (count: number, from = '2026-03-12'): string[] =>
  Array.from({ length: count }, (_, i) => new Date(Date.parse(from) + i * 86_400_000).toISOString().slice(0, 10))
/** Every character as wide as the next. */
const widthOf = (text: string): number => text.length * 7

describe('the steps', () => {
  it.each([
    ['90', [90], [0, 25, 50, 75]],
    ['9,000', [9_000, 1_200], [0, 2_500, 5_000, 7_500]],
    ['9 million', [9_000_000], [0, 2_500_000, 5_000_000, 7_500_000]],
    ['from −4,000 to 60,000', [-4_000, 60_000], [0, 20_000, 40_000, 60_000]],
    ['from −60,000 to 4,000', [-60_000, 4_000], [-60_000, -40_000, -20_000, 0]],
  ])('are round for %s', (_, values, steps) => {
    expect(roundScale(values, 4).steps).toEqual(steps)
  })

  it('are 1, 2, 2.5 or 5 times a power of ten, with zero, room to spare, and about as many as asked', () => {
    for (let size = 1; size < 1e13; size *= 1.37) {
      for (const values of [[size], [-size, size / 7], [-size, -size / 3], [size, size * 1.01]]) {
        for (const most of [3, 4, 5]) {
          const { low, high, steps } = roundScale(values, most)
          const step = steps[1] - steps[0]
          const lead = Number((step / 10 ** Math.floor(Math.log10(step) + 1e-9)).toPrecision(6))
          expect([1, 2, 2.5, 5], `${values} in ${most}: ${step}`).toContain(lead)
          expect(steps.length).toBeGreaterThanOrEqual(2)
          expect(steps.length).toBeLessThanOrEqual(most + 2)
          expect(steps).toContain(0)
          for (const value of values) expect(value > low && value < high, `${value} has room`).toBe(true)
        }
      }
    }
  })

  it('have a height for a single figure and for nothing at all', () => {
    for (const values of [[0], [0.5], [-0.5], [5_000]]) {
      const { low, high, steps } = roundScale(values, 4)
      expect(high - low, String(values)).toBeGreaterThan(1)
      expect(steps.length).toBeGreaterThanOrEqual(2)
    }
    expect(roundStep(0)).toBe(1)
  })

  it('are written short', () => {
    expect([0, 250, 2_500, 12_500, 1_250_000, 4e9, 2e12, -4_000].map((n) => shortAmount(n, 'PHP'))).toEqual(['₱0', '₱250', '₱2.5k', '₱12.5k', '₱1.25M', '₱4B', '₱2T', '−₱4k'])
    expect(shortAmount(-2_500, 'EUR')).toBe('−2,5k €')
  })
})

describe('three steps', () => {
  it.each([
    ['above zero', [0, 57_500], [0, 25_000, 50_000]],
    ['far above it', [9_000, 118_000], [0, 50_000, 100_000]],
    ['on both sides of it', [-17_299, 88_000], [0, 40_000, 80_000]],
    ['below it', [-60_000, -4_000], [-50_000, -25_000, 0]],
    ['for nothing at all', [0], [0, 40, 80]],
  ])('are round %s', (_, values, steps) => {
    expect(threeStepScale(values).steps).toEqual(steps)
  })

  it('are three whatever the values, evenly apart, with zero, and with room for every value', () => {
    for (let size = 1; size < 1e13; size *= 1.07) {
      for (const values of [[size], [-size, size / 7], [-size / 7, size], [-size, size], [-size, -size / 3], [size, size * 1.01]]) {
        const { low, high, steps } = threeStepScale(values)
        expect(steps, String(values)).toHaveLength(3)
        expect(steps[2] - steps[1]).toBeCloseTo(steps[1] - steps[0], 6)
        expect(steps).toContain(0)
        expect(steps[0] >= low && steps[2] <= high, `${values}: inside`).toBe(true)
        for (const value of values) expect(value > low && value < high, `${value} has room`).toBe(true)
      }
    }
  })
})

describe('the dates', () => {
  it.each([30, 60, 90, 184, 365])('never touch and never pass the end, over %i days', (count) => {
    const dates = days(count)
    for (const width of [180, 240, 330, 700, 1_300]) {
      const marks = dateMarks(dates, width, widthOf)
      expect(marks.length, `${count} days in ${width}`).toBeGreaterThanOrEqual(2)
      const edges = marks.map(({ day, text }) => ({ at: ((day + 0.5) / count) * width, half: widthOf(text) / 2 }))
      edges.forEach(({ at, half }, i) => {
        expect(at + half).toBeLessThanOrEqual(width)
        if (i > 0) expect(at - half, `${marks[i - 1].text} and ${marks[i].text}`).toBeGreaterThan(edges[i - 1].at + edges[i - 1].half)
      })
    }
  })

  it('are months over a long period', () => {
    expect(dateMarks(days(184), 1_300, widthOf).map((m) => m.text)).toEqual(['Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep'])
    expect(dateMarks(days(90), 1_300, widthOf)[0], 'ninety days are not long').toEqual({ day: 0, text: 'Mar 12' })
    expect(dateMarks(days(91), 1_300, widthOf)).toEqual([{ day: 20, text: 'Apr' }, { day: 50, text: 'May' }, { day: 81, text: 'Jun' }])
  })

  it('are none without days or room', () => {
    expect([dateMarks([], 300, widthOf), dateMarks(days(30), 0, widthOf)]).toEqual([[], []])
  })
})

it('the nearest day is under the pointer, past both ends too', () => {
  expect([-20, 0, 9.9, 10, 295, 300, 900].map((x) => dayAt(x, 300, 30))).toEqual([0, 0, 0, 1, 29, 29, 29])
})

describe('the low label', () => {
  const size = { width: 140, height: 18 }
  const within: Box = { x: 50, y: 0, width: 400, height: 240 }
  const space = (dot: Point, paths: LabelSpace['paths'] = []): LabelSpace => ({ dot, radius: 6, size, within, paths })
  const side = (dot: Point, box: Box | null): string =>
    box === null ? 'none' : box.y + box.height <= dot.y - 6 ? 'above' : box.y >= dot.y + 6 ? 'below' : box.x + box.width <= dot.x - 6 ? 'left' : box.x >= dot.x + 6 ? 'right' : 'on the dot'

  const dot = { x: 250, y: 120 }
  const over: Point[] = [{ x: 0, y: 100 }, { x: 500, y: 100 }]
  const under: Point[] = [{ x: 0, y: 140 }, { x: 500, y: 140 }]
  const toTheLeft: Point[] = [{ x: 200, y: 0 }, { x: 200, y: 240 }]

  it('goes above, below, left or right, the first that is free', () => {
    expect(side(dot, placeLabel(space(dot)))).toBe('above')
    expect(side(dot, placeLabel(space(dot, [over])))).toBe('below')
    expect(side(dot, placeLabel(space(dot, [over, under])))).toBe('left')
    expect(side(dot, placeLabel(space(dot, [over, under, toTheLeft])))).toBe('right')
  })

  it('no free place', () => {
    const toTheRight: Point[] = [{ x: 300, y: 0 }, { x: 300, y: 240 }]
    expect(placeLabel(space(dot, [over, under, toTheLeft, toTheRight]))).toBeNull()
    expect(placeLabel({ ...space(dot), within: { x: 200, y: 0, width: 100, height: 240 } }), 'wider than the chart').toBeNull()
  })

  it('keeps clear of the edge, the dot and every line, wherever the low is', () => {
    for (let x = within.x; x <= within.x + within.width; x += 25) {
      for (let y = 10; y <= 230; y += 20) {
        const scheduled = [{ x: 50, y: 20 }, { x, y: 20 }, { x, y }, { x: x + 30, y }, { x: x + 30, y: 60 }, { x: 450, y: 60 }]
        // The balance with usual spending, under it (STU-992).
        const usual = [{ x: 50, y: 30 }, { x: x - 60, y: 30 }, { x: x - 60, y: y + 15 }, { x: x + 30, y: y + 15 }, { x: x + 30, y: 90 }, { x: 450, y: 90 }]
        const lines = [scheduled, usual]
        const box = placeLabel(space({ x, y }, lines))
        if (!box) continue
        expect(box.x >= within.x + LABEL_GAP && box.x + box.width <= within.x + within.width - LABEL_GAP, `${x},${y}: sideways`).toBe(true)
        expect(box.y >= LABEL_GAP && box.y + box.height <= within.height - LABEL_GAP, `${x},${y}: up and down`).toBe(true)
        expect(side({ x, y }, box)).not.toBe('on the dot')
        for (const [i, [from, to]] of lines.flatMap((line) => line.slice(1).map((next, n) => [line[n], next] as const)).entries()) {
          for (let n = 0; n <= 200; n += 1) {
            const at = { x: from.x + ((to.x - from.x) * n) / 200, y: from.y + ((to.y - from.y) * n) / 200 }
            const touched = at.x >= box.x && at.x <= box.x + box.width && at.y >= box.y && at.y <= box.y + box.height
            expect(touched, `${x},${y}: line ${i} at ${at.x},${at.y}`).toBe(false)
          }
        }
      }
    }
  })
})
