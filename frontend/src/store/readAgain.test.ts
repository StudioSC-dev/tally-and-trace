import { configureStore } from '@reduxjs/toolkit'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'

// STU-1006: a read that a save's tags could not start, because the same one was out, is made when that one ends.

/** The reads sent, oldest first: each is answered by the test. */
const reads: { path: string; answer: (status?: number) => Promise<void> }[] = []
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
const json = (status: number): Response => new Response('{}', { status, headers: { 'Content-Type': 'application/json' } })

beforeAll(() => {
  vi.stubEnv('VITE_API_URL', 'http://api.test')
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined })
  vi.stubGlobal('fetch', (input: Request) => {
    if (input.method !== 'GET') return Promise.resolve(json(200))
    return new Promise<Response>((resolve) => {
      reads.push({
        path: new URL(input.url).pathname,
        answer: async (status = 200) => {
          resolve(json(status))
          await settled()
        },
      })
    })
  })
})

beforeEach(() => {
  reads.length = 0
})

afterAll(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

/** A store with one tag's page open and read. */
async function openTag() {
  const { accountingApi } = await import('./api')
  const { readAgain } = await import('./readAgain')
  const store = configureStore({
    reducer: { [accountingApi.reducerPath]: accountingApi.reducer },
    middleware: (getDefault) => getDefault().concat(readAgain, accountingApi.middleware),
  })
  const open = () => store.dispatch(accountingApi.endpoints.getTagSummary.initiate(7))
  const page = open()
  await settled()
  await reads[0].answer()
  return {
    page,
    open,
    entry: () => accountingApi.endpoints.getTagSummary.select(7)(store.getState()),
    save: async () => {
      store.dispatch(accountingApi.util.invalidateTags(['Transaction']))
      await settled()
    },
    rename: async () => {
      await store.dispatch(accountingApi.endpoints.updateTag.initiate({ id: 7, data: { name: 'Trip' } }))
      await settled()
    },
  }
}

it('a save alone is read for once', async () => {
  const { save } = await openTag()
  await save()
  expect(reads).toHaveLength(2)
  await reads[1].answer()
  expect(reads).toHaveLength(2)
})

for (const status of [200, 500]) {
  it(`saves during a read are read for once, after it ends with ${status}`, async () => {
    const { save, entry } = await openTag()
    await save()
    await save()
    await save()
    expect(reads, 'one at a time').toHaveLength(2)
    await reads[1].answer(status)
    expect(reads, 'one for the other two').toHaveLength(3)
    await save()
    await reads[2].answer()
    expect(reads, 'and again for one that missed that').toHaveLength(4)
    await reads[3].answer()
    expect(reads).toHaveLength(4)
    expect(entry().isSuccess).toBe(true)
  })
}

it('a change saved from its own form counts too', async () => {
  const { rename } = await openTag()
  await rename()
  await rename()
  await reads[1].answer()
  expect(reads).toHaveLength(3)
})

it('Try again during a read joins it', async () => {
  const { save, page } = await openTag()
  await save()
  void page.refetch()
  await settled()
  await reads[1].answer()
  expect(reads).toHaveLength(2)
})

it('with nobody left to read for, nothing is read, and a return asks anew', async () => {
  const { save, page, entry, open } = await openTag()
  await save()
  await save()
  page.unsubscribe()
  await reads[1].answer()
  expect(reads).toHaveLength(2)
  expect(entry().isUninitialized, 'the answer from before the save is not kept').toBe(true)
  void open()
  await settled()
  expect(reads).toHaveLength(3)
})
