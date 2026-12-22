import { configureStore } from '@reduxjs/toolkit'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

const sent: Request[] = []

beforeAll(() => {
  vi.stubEnv('VITE_API_URL', 'http://api.test')
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined })
  vi.stubGlobal('fetch', async (input: Request) => {
    sent.push(input)
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
})

afterAll(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

// STU-970 AC5: a refresh on return (`refetchOnMountOrArgChange`, which dispatches with `forceRefetch`) asks the
// browser for the same address in the same cache mode as a normal read, so ETag revalidation still happens.
it('return refreshes preserve browser revalidation', async () => {
  const { accountingApi } = await import('./api')
  const store = configureStore({
    reducer: { [accountingApi.reducerPath]: accountingApi.reducer },
    middleware: (getDefault) => getDefault().concat(accountingApi.middleware),
  })
  const reads = [
    (forceRefetch: boolean) => store.dispatch(accountingApi.endpoints.getAccounts.initiate({ limit: 1000 }, { forceRefetch })),
    (forceRefetch: boolean) => store.dispatch(accountingApi.endpoints.getDashboardSnapshot.initiate(undefined, { forceRefetch })),
    (forceRefetch: boolean) => store.dispatch(accountingApi.endpoints.getTagSummary.initiate(7, { forceRefetch })),
  ]
  for (const read of reads) {
    sent.length = 0
    const first = read(false)
    await first
    first.unsubscribe()
    const again = read(true)
    await again
    again.unsubscribe()

    expect(sent).toHaveLength(2)
    const [normal, onReturn] = sent
    expect(onReturn.url).toBe(normal.url)
    expect(onReturn.method).toBe('GET')
    expect(onReturn.cache).toBe('default')
    expect(onReturn.cache).toBe(normal.cache)
    expect([...onReturn.headers]).toEqual([...normal.headers])
  }
  store.dispatch(accountingApi.util.resetApiState())
})
