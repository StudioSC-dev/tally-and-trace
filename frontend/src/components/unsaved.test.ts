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
   * Something the person does in it, in one task: `handler` runs as the control hears of it, `after` once that has
   * returned, and `draw` after both, as React draws.
   */
  use: (parts?: { handler?: () => void; after?: () => void; draw?: () => unknown }) => Promise<void>
  /** Whether closing it asks. */
  asks: () => boolean
  close: () => void
}

/** How the browser treats an event: with `window.event` set for the microtasks too, without, or as one that a script made. */
let event: 'named' | 'unnamed' | 'scripted'
const opened: Form[] = []
function openForm(): Form {
  const heard: (() => void)[] = []
  const panel = { addEventListener: (name: string, then: () => void) => name === 'keydown' && heard.push(then), removeEventListener: () => undefined, contains: () => false }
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
    use: async ({ handler, after, draw } = {}) => {
      at.page.event = event === 'named' ? {} : undefined
      heard.forEach((hear) => hear())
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
  it('is no press in an open form', async () => {
    const form = openForm()
    reply()
    await form.use()
    vi.runAllTimers()
    expect(heard).toBe(0)
  })
})

describe('a press while a reply waits for the frame', () => {
  /** What waits is drawn as the page is told. */
  const drawsWhatCame = (form: Form): void => void store.subscribe(() => (form.shown.loaded = '1000'))
  it('is no change by what the reply brings', async () => {
    const form = openForm()
    drawsWhatCame(form)
    for (let press = 0; press < 2; press += 1) {
      reply()
      await form.use()
      frameComes()
      expect(form.shown.loaded).toBe('1000')
      vi.runAllTimers()
      expect(form.asks(), 'closing asks').toBe(false)
      form.shown.loaded = ''
    }
  })
  it('is one by what it changed itself', async () => {
    const form = openForm()
    drawsWhatCame(form)
    reply()
    await form.use({ draw: () => (form.shown.typed = 'P') })
    frameComes()
    vi.runAllTimers()
    expect(form.asks(), 'closing asks').toBe(true)
  })
  it('is looked at by a form that opened after the reply came', async () => {
    reply()
    const form = openForm()
    drawsWhatCame(form)
    await form.use()
    frameComes()
    vi.runAllTimers()
    expect(form.asks(), 'closing asks').toBe(false)
  })
})
