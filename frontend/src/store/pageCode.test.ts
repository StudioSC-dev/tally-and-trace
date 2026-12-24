import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PAGE_SIGN_MS, PAGE_WAIT_MS, timePageWait } from './pageCode'

describe('a page change that takes a while', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('a sign at 300 ms and the loading state at 1000', () => {
    const reached = vi.fn()
    timePageWait(reached)
    expect([PAGE_SIGN_MS, PAGE_WAIT_MS]).toEqual([300, 1000])
    vi.advanceTimersByTime(299)
    expect(reached).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(reached.mock.calls).toEqual([['signed']])
    vi.advanceTimersByTime(699)
    expect(reached.mock.calls).toEqual([['signed']])
    vi.advanceTimersByTime(1)
    expect(reached.mock.calls).toEqual([['signed'], ['slow']])
  })

  it('says nothing once it has ended', () => {
    const reached = vi.fn()
    const end = timePageWait(reached)
    vi.advanceTimersByTime(250)
    end()
    vi.advanceTimersByTime(2000)
    expect(reached).not.toHaveBeenCalled()
  })
})
