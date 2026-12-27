import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** The page's own parts that these files listen on, and what waits for the next frame. */
const at = vi.hoisted(() => {
  const frames: (() => void)[] = []
  const page = {
    event: undefined as unknown,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    requestAnimationFrame: (one: () => void) => frames.push(one),
  }
  vi.stubGlobal('window', page)
  vi.stubGlobal('document', { activeElement: null, addEventListener: () => undefined })
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined })
  return { page, frames }
})

import { store } from '../store'
import { accountingApi } from '../store/api'
import { authApi } from '../store/authApi'
import { asFigure, createUnsaved } from './unsaved'

describe('asFigure', () => {
  it('takes one amount written two ways for the same', () => {
    expect(asFigure('1500.00')).toBe(asFigure('1500'))
    expect(asFigure('0')).toBe(0)
  })
  it('keeps what is empty or not a number as it was typed', () => {
    for (const typed of ['', ' ', '12abc', '-']) expect(asFigure(typed)).toBe(typed)
  })
})

// ─── A reply and what the person does (STU-1028) ────────────────────────────────────────────────

/** Everything that is done before the browser goes on to its next task. */
const taskEnds = (): Promise<void> => new Promise((done) => setImmediate(done))
const frameComes = (): void => at.frames.splice(0).forEach((one) => one())
/** A reply to a read, as RTK Query tells the store of it. It changes nothing by itself. */
const reply = (end: 'fulfilled' | 'rejected' = 'fulfilled', { api = accountingApi.reducerPath as string, kind = 'executeQuery', condition = false } = {}): void =>
  void store.dispatch({
    type: `${api}/${kind}/${end}`,
    payload: {},
    error: {},
    meta: { requestId: 'one', condition, fulfilledTimeStamp: 0, baseQueryMeta: {}, arg: { queryCacheKey: 'none', endpointName: api === authApi.reducerPath ? 'getCurrentUser' : 'getAllocations' }, RTK_autoBatch: true },
  })

interface Form {
  /** What its fields show. */
  shown: { typed: string; loaded: string }
  /** How often what it holds was read. */
  reads: () => number
  /**
   * Something the person does in it, in one task, a key pressed if `by` says nothing else: `handler` runs as the control hears of it, `after` once that has
   * returned, and `draw` after both, as React draws.
   */
  use: (parts?: { by?: string; handler?: () => void; after?: () => void; draw?: () => unknown }) => Promise<void>
  /** Whether closing it asks. */
  asks: () => boolean
  close: () => void
}

/** How the browser treats an event: with `window.event` set for the microtasks too, without, or as one that a script made. */
let event: 'named' | 'unnamed' | 'scripted'
const opened: Form[] = []
function openForm(): Form {
  const heard: Record<string, (event: { type: string }) => void> = {}
  const panel = { addEventListener: (name: string, then: () => void) => (heard[name] = then), removeEventListener: () => undefined, contains: () => false }
  let reads = 0
  const confirm = vi.fn(() => Promise.resolve(false))
  const form = { typed: '', loaded: '' }
  const held = createUnsaved(
    {
      current: {
        get values() {
          reads += 1
          return { ...form }
        },
        onClose: () => undefined,
      },
    },
    { current: { confirm, history: undefined } },
  )
  const letGo = held.attach(panel as unknown as HTMLElement)
  const one: Form = {
    shown: form,
    reads: () => reads,
    use: async ({ by = 'keydown', handler, after, draw } = {}) => {
      at.page.event = event === 'named' ? {} : undefined
      heard[by]({ type: by })
      // A browser's own events have this after each listener. Those of a script have it once the script is done.
      if (event !== 'scripted') await taskEnds()
      handler?.()
      queueMicrotask(() => {
        after?.()
        queueMicrotask(() => draw?.())
      })
      await taskEnds()
      at.page.event = undefined
    },
    asks: () => {
      const before = confirm.mock.calls.length
      held.close()
      return confirm.mock.calls.length > before
    },
    close: () => {
      letGo()
      opened.splice(opened.indexOf(one), 1)
    },
  }
  opened.push(one)
  return one
}

beforeEach(() => {
  event = 'named'
  // The later comparison comes when a test says so.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  for (const one of [...opened]) one.close()
  frameComes()
  vi.useRealTimers()
})

describe('a reply inside the event', () => {
  for (const [how, made] of [['named', 'with window.event'], ['unnamed', 'without window.event'], ['scripted', 'made by a script after a key']] as const)
    for (const [when, inHandler, after] of [
      ['in the handler', 1, 0],
      ['after the handler', 0, 1],
      ['in the handler and another after it', 1, 1],
      ['after the handler and another after it', 0, 2],
    ] as const)
      it(`asks after a change, the reply ${when}, ${made}`, async () => {
        const form = openForm()
        await form.use()
        event = how
        const replies = (count: number) => () => Array.from({ length: count }).forEach(() => reply())
        await form.use({ handler: replies(inHandler), after: replies(after), draw: () => (form.shown.typed = 'Pet') })
        vi.runAllTimers()
        expect(form.asks(), 'closing asks').toBe(true)
      })
})

describe('a reply between two events', () => {
  for (const [who, first, second] of [
    ['only the first made a change', 'P', 'P'],
    ['only the second made one', '', 'P'],
    ['both made one', 'P', 'Pe'],
    ['neither made one', '', ''],
  ] as const)
    it(`${second === '' ? 'asks nothing' : 'asks'} when ${who}`, async () => {
      const form = openForm()
      await form.use({ draw: () => (form.shown.typed = first) })
      reply()
      form.shown.loaded = '1000'
      await taskEnds()
      await form.use({ draw: () => (form.shown.typed = second) })
      vi.runAllTimers()
      expect(form.asks(), 'closing asks').toBe(second !== '')
    })
})

describe('what counts as a reply', () => {
  const { reducerPath: api } = authApi
  /** Whether what came was looked at before, with a key pressed and nothing changed. */
  const looked = async (come: () => void): Promise<boolean> => {
    const form = openForm()
    await form.use()
    const before = form.reads()
    come()
    return form.reads() > before
  }
  it('takes every end of a request that was sent, of either API', async () => {
    expect(await looked(() => reply())).toBe(true)
    expect(await looked(() => reply('rejected'))).toBe(true)
    expect(await looked(() => reply('fulfilled', { kind: 'executeMutation' }))).toBe(true)
    expect(await looked(() => reply('rejected', { kind: 'executeMutation' }))).toBe(true)
    expect(await looked(() => reply('fulfilled', { api }))).toBe(true)
  })
  it('takes nothing that the page does itself', async () => {
    expect(await looked(() => reply('rejected', { condition: true })), 'a read that was never sent').toBe(false)
    expect(await looked(() => store.dispatch(accountingApi.util.updateQueryData('getAllocations', {}, () => undefined))), 'a change shown ahead of its reply').toBe(false)
    expect(await looked(() => store.dispatch(accountingApi.util.invalidateTags(['Tag']))), 'what is out of date').toBe(false)
  })
})

describe('no form open', () => {
  it('does no work at a reply', async () => {
    const form = openForm()
    await form.use()
    form.close()
    const before = form.reads()
    reply()
    expect(form.reads()).toBe(before)
  })
  it('does no work in a form where nothing was pressed since', async () => {
    const form = openForm()
    await form.use()
    vi.runAllTimers()
    const before = form.reads()
    reply()
    expect(form.reads()).toBe(before)
  })
})

describe('when the page hears of a reply', () => {
  let heard: number
  let leave: () => void
  beforeEach(() => {
    heard = 0
    leave = store.subscribe(() => (heard += 1))
  })
  afterEach(() => leave())

  for (const [when, open] of [['no form open', false], ['a form open', true]] as const)
    it(`is the next frame with ${when}, once for all that came before it`, async () => {
      if (open) openForm()
      reply()
      reply()
      await taskEnds()
      expect([heard, at.frames.length]).toEqual([0, 1])
      frameComes()
      expect(heard).toBe(1)
    })
  it('is a press in an open form, if that comes before the frame', async () => {
    const form = openForm()
    for (const count of [1, 2, 3]) {
      reply()
      await taskEnds()
      expect(heard).toBe(count - 1)
      await form.use()
      expect(heard).toBe(count)
    }
    await form.use()
    frameComes()
    expect(heard, 'with nothing new there is nothing to hear').toBe(3)
  })
  it('is no later part of a press, nor a change of a field', async () => {
    const form = openForm()
    reply()
    for (const by of ['pointerup', 'click', 'keyup', 'input', 'change']) await form.use({ by })
    expect(heard).toBe(0)
    await form.use({ by: 'pointerdown' })
    expect(heard).toBe(1)
  })
  it('is a press too for one that waited for the frame as the form opened', async () => {
    reply()
    const form = openForm()
    await form.use()
    expect(heard).toBe(1)
  })
  it('counts what it brings for no change of that press, nor of the one before', async () => {
    const form = openForm()
    leave = store.subscribe(() => (form.shown.loaded = '1000'))
    // The first press is still looked at later, as its reply came while it was handled.
    await form.use({ handler: () => reply() })
    await form.use()
    vi.runAllTimers()
    expect(form.asks(), 'closing asks').toBe(false)
  })
})
