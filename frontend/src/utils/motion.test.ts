// STU-1004: the one list of times, what in the code may state one, and the Animations setting.
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ANIMATIONS_STORAGE_KEY, MOTION, animationsOn, hasPressed, mayMove, pullBehind, pullPast, setAnimations, subscribeToMotion, watchMotion, wipeIn } from './motion'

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
      account: { ms: 520, easing: STANDARD, opening: { rest: 0.3, colour: 0.65 }, closing: { rest: 0.6, colour: 0.3 } },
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
    expect(moving.map(([path]) => path).filter((path) => path !== './motion.ts')).toEqual([])
    expect(Object.entries(sources).filter(([path, text]) => path !== './motion.ts' && text.includes('cubic-bezier')).map(([path]) => path)).toEqual([])
  })
})

/** A browser just big enough for the setting: `<html>`'s attributes, local storage, the device's wish and the events. */
function browser({ stored, blocked = false, reduce = false }: { stored?: string; blocked?: boolean; reduce?: boolean } = {}) {
  const attributes = new Map<string, string>()
  const saved = new Map<string, string>(stored === undefined ? [] : [[ANIMATIONS_STORAGE_KEY, stored]])
  const refuse = (): void => {
    if (blocked) throw new Error('storage is blocked')
  }
  const query = Object.assign(new EventTarget(), { matches: reduce })
  const finished: string[] = []
  const animation = (name: string, endTime: number) => ({ effect: { getComputedTiming: () => ({ endTime }) }, finish: () => finished.push(name) })
  const page = Object.assign(new EventTarget(), {
    hidden: false,
    documentElement: {
      getAttribute: (name: string) => attributes.get(name) ?? null,
      setAttribute: (name: string, value: string) => void attributes.set(name, value),
    },
    getAnimations: () => [animation('move', 400), animation('spinner', Infinity)],
  })
  vi.stubGlobal('document', page)
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => (refuse(), saved.get(key) ?? null),
    setItem: (key: string, value: string) => (refuse(), void saved.set(key, value)),
  })
  vi.stubGlobal('window', Object.assign(new EventTarget(), { matchMedia: () => query }))
  /** Runs the page's own first script for the setting, as a load does. */
  const load = (): void => {
    const script = [...read('../../index.html').matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).filter((text) => text.includes('data-animations'))
    expect(script, 'one script sets it').toHaveLength(1)
    new Function(script[0])()
  }
  return {
    load,
    saved,
    finished,
    attribute: () => attributes.get('data-animations'),
    asks: (matches: boolean) => {
      query.matches = matches
      query.dispatchEvent(new Event('change'))
    },
    hide: (hidden: boolean) => {
      page.hidden = hidden
      page.dispatchEvent(new Event('visibilitychange'))
    },
  }
}

describe('the Animations setting', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('is on unless this device said off', () => {
    for (const [stored, on] of [[undefined, true], ['on', true], ['off', false], ['OFF', true], ['', true], ['{"a":1}', true]] as const) {
      const device = browser({ stored })
      device.load()
      expect(device.attribute(), `stored: ${stored}`).toBe(on ? 'on' : 'off')
      expect(animationsOn()).toBe(on)
      expect(mayMove()).toBe(on)
    }
  })

  it('is kept, and tells who listens', () => {
    const device = browser()
    device.load()
    const heard = vi.fn()
    const stop = subscribeToMotion(heard)
    setAnimations(false)
    expect([animationsOn(), device.saved.get(ANIMATIONS_STORAGE_KEY), heard.mock.calls.length]).toEqual([false, 'off', 1])
    device.load()
    expect(animationsOn(), 'after a reload').toBe(false)
    setAnimations(true)
    expect([animationsOn(), device.saved.get(ANIMATIONS_STORAGE_KEY), heard.mock.calls.length]).toEqual([true, 'on', 2])
    stop()
    setAnimations(false)
    device.asks(true)
    expect(heard).toHaveBeenCalledTimes(2)
  })

  it('holds for the page when storage is blocked', () => {
    const device = browser({ blocked: true })
    device.load()
    expect(animationsOn()).toBe(true)
    setAnimations(false)
    expect(animationsOn()).toBe(false)
    device.load()
    expect(animationsOn(), 'the next load is on again').toBe(true)
  })

  it('gives way to the device, which gives it back', () => {
    const device = browser({ reduce: true })
    device.load()
    const heard = vi.fn()
    subscribeToMotion(heard)
    expect([animationsOn(), mayMove()]).toEqual([true, false])
    device.asks(false)
    expect([mayMove(), heard.mock.calls.length]).toEqual([true, 1])
    setAnimations(false)
    device.asks(true)
    device.asks(false)
    expect(mayMove(), 'the switch counts again').toBe(false)
  })

  it('lets the wipe run from left to right for its time, or not at all', () => {
    const device = browser()
    device.load()
    const animate = vi.fn()
    const element = { animate } as unknown as Element
    wipeIn(element)
    expect(animate.mock.calls).toEqual([[[{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0)' }], { duration: MOTION.wipe.ms, easing: MOTION.wipe.easing, fill: 'none' }]])
    setAnimations(false)
    wipeIn(element)
    setAnimations(true)
    device.asks(true)
    wipeIn(element)
    expect(animate, 'switched off, and on a device that asks for less').toHaveBeenCalledTimes(1)
  })

  it('lets a pull past the end be followed less and less, up to 44 px, or not at all', () => {
    const device = browser()
    device.load()
    const pulls = [0, 1, 10, 40, 80, 200, 1000, 100_000]
    const followed = pulls.map(pullPast)
    expect(followed[0]).toBe(0)
    for (let at = 1; at < pulls.length; at += 1) {
      expect(followed[at], `${pulls[at]} px`).toBeGreaterThan(followed[at - 1])
      expect(followed[at] / pulls[at], `${pulls[at]} px, less than before`).toBeLessThan(at === 1 ? 1 : followed[at - 1] / pulls[at - 1])
      expect(followed[at], `${pulls[at]} px`).toBeLessThan(MOTION.pull.most)
      expect(pullPast(-pulls[at]), 'the other way').toBe(-followed[at])
    }
    expect(followed[followed.length - 1]).toBeCloseTo(44, 1)
    // Caught on its way back, it goes on from where it is.
    for (const offset of [-43, -20, 0, 5, 30, 43]) expect(pullPast(pullBehind(offset)), `${offset} px out`).toBeCloseTo(offset, 6)
    setAnimations(false)
    expect(pullPast(200)).toBe(0)
    setAnimations(true)
    device.asks(true)
    expect(pullPast(200), 'on a device that asks for less').toBe(0)
  })

  it('knows a press from a load', () => {
    browser().load()
    watchMotion()
    expect(hasPressed()).toBe(false)
    window.dispatchEvent(new Event('pointerdown'))
    expect(hasPressed()).toBe(true)
  })

  it('ends what is moving once nothing may move', () => {
    const device = browser()
    device.load()
    watchMotion()
    setAnimations(true)
    device.asks(false)
    device.hide(false)
    expect(device.finished, 'things may still move').toEqual([])
    setAnimations(false)
    expect(device.finished, 'a spinner has no end').toEqual(['move'])
    setAnimations(true)
    device.asks(true)
    device.asks(false)
    device.hide(true)
    expect(mayMove(), 'nor in a tab out of sight').toBe(false)
    expect(device.finished).toEqual(['move', 'move', 'move'])
  })
})
