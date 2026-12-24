// STU-1004: the one list of times, what in the code may state one, and the Animations setting.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { MOTION } from './motion'

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8')

const STANDARD = 'cubic-bezier(.3,0,.2,1)'
const IN_AND_OUT = 'cubic-bezier(.4,0,.2,1)'

describe('the times', () => {
  it('are the approved ones', () => {
    expect(MOTION).toEqual({
      pulse: { ms: 480, easing: STANDARD, to: 1.05, check: 1.3, peak: 0.4 },
      card: { ms: 480, easing: STANDARD },
      icon: { ms: 360, easing: STANDARD, scale: 0.5, blur: 4 },
      pull: { ms: 640, easing: 'cubic-bezier(.22,1,.36,1)', most: 44 },
      aside: { ms: 360, easing: STANDARD },
      sheetOpen: { ms: 480, easing: STANDARD },
      sheetClose: { ms: 400, easing: STANDARD },
      wipe: { ms: 400, easing: STANDARD },
      fill: { ms: 320, easing: STANDARD },
      account: { ms: 520, easing: STANDARD },
      form: { ms: 400, easing: IN_AND_OUT, rise: 40 },
      formDim: { ms: 300, easing: IN_AND_OUT },
      toast: { ms: 320, easing: STANDARD, rise: 12 },
    })
  })

  it('are the two the stylesheet states', () => {
    const css = read('../assets/index.css')
    const token = (name: string): string | undefined => new RegExp(`^  ${name}: ([^;]+);`, 'm').exec(css)?.[1]
    expect(token('--dur-fill')).toBe(`${MOTION.fill.ms}ms`)
    expect(token('--ease')).toBe(MOTION.fill.easing)
  })

  it('are stated nowhere else', () => {
    const sources = import.meta.glob<string>(['../**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}'], { query: '?raw', import: 'default', eager: true })
    expect(Object.keys(sources).length).toBeGreaterThan(100)
    const moving = Object.entries(sources).filter(([, text]) => text.includes('.animate('))
    // The account box keeps its own 260ms until STU-995 replaces it.
    expect(moving.map(([path]) => path).filter((path) => path !== './motion.ts')).toEqual(['../store/pageMoves.ts'])
    expect(Object.entries(sources).filter(([path, text]) => path !== './motion.ts' && text.includes('cubic-bezier')).map(([path]) => path)).toEqual([])
  })
})
