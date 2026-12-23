import { describe, expect, it } from 'vitest'
import { scrubEvent } from './sentry'

describe('scrubbing what Sentry is sent', () => {
  it('cuts the query off an address in a thrown string', () => {
    expect(scrubEvent({ message: 'could not open /verify-email?token=made-up here' }).message).toBe('could not open /verify-email here')
  })

  it('cuts everything from the first ? or # off a value that is an address, quotes and all', () => {
    const event = scrubEvent({ request: { url: "https://app.invalid/verify-email#'made-up" }, transaction: '/verify-email?next="a b"#made-up' })
    expect(event.request?.url).toBe('https://app.invalid/verify-email')
    expect(event.transaction).toBe('/verify-email')
  })

  it('cuts a quoted fragment off an address in longer text', () => {
    expect(scrubEvent({ message: "at /verify-email#'made-up" }).message).toBe('at /verify-email')
  })
})
