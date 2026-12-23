import * as Sentry from '@sentry/react'

/**
 * Sentry wiring for the web app.
 *
 * No-op unless VITE_SENTRY_DSN is set at build time, so `pnpm dev` and CI
 * builds stay offline and only the deployed site spends free-tier quota.
 *
 * PII policy mirrors the API (see backend/app/core/observability.py): this is a
 * finance app, so sendDefaultPii stays off and beforeSend strips anything that
 * could carry balances or tokens. No Session Replay — it would capture the
 * user's actual account figures on screen.
 */

// The browser tests' build alone (playwright.config.ts) lets a spec name the DSN, so it can see what is reported.
// Every other build drops that half.
const DSN = (import.meta.env.VITE_E2E ? window.e2eSentryDsn : undefined) ?? import.meta.env.VITE_SENTRY_DSN
const ENVIRONMENT = import.meta.env.MODE

// A query or a fragment can carry a token (the verification link does), and dates and filters: no address leaves with one.
// A value that is an address in whole loses everything from the first ? or #.
const WHOLE_ADDRESS = /^((?:https?:\/\/|\/)[^\s?#]*)[?#][\s\S]*$/
// In longer text an address ends at the next whitespace: a closing quote may go with it, and that is better than a leak.
const ADDRESS = /((?:https?:\/\/|\/)[^\s?#]*)[?#]\S*/g
/** Where a trace holds them apart from the address. */
const ADDRESS_PARTS = ['http.query', 'http.fragment', 'url.query', 'url.fragment']

/** `value` with every address in it, at any depth, cut before its query or fragment. */
function scrub<T>(value: T): T {
  if (typeof value === 'string') return value.replace(WHOLE_ADDRESS, '$1').replace(ADDRESS, '$1') as T
  if (Array.isArray(value)) return value.map(scrub) as T
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(Object.entries(value).flatMap(([key, held]) => (ADDRESS_PARTS.includes(key) ? [] : [[key, scrub(held)]]))) as T
}

/** The parts of an event, error or trace, that can name an address. */
export function scrubEvent<T extends Sentry.Event>(event: T): T {
  if (event.request) {
    // Bodies of failed fetches would contain transaction amounts.
    delete event.request.data
    delete event.request.query_string
    event.request = scrub(event.request)
  }
  // A thrown string is reported here, and a trace is named after its page.
  event.message = scrub(event.message)
  event.transaction = scrub(event.transaction)
  event.breadcrumbs = scrub(event.breadcrumbs)
  event.contexts = scrub(event.contexts)
  event.spans = scrub(event.spans)
  event.exception = scrub(event.exception)
  event.extra = scrub(event.extra)
  return event
}

export function initSentry(): boolean {
  if (!DSN) return false

  Sentry.init({
    dsn: DSN,
    environment: ENVIRONMENT,
    sendDefaultPii: false,
    integrations: [Sentry.browserTracingIntegration()],
    // Every trace in the browser tests, so a spec can read one.
    tracesSampleRate: import.meta.env.VITE_E2E ? 1 : Number(import.meta.env.VITE_SENTRY_TRACES_SAMPLE_RATE ?? 0.1),
    beforeSend: scrubEvent,
    beforeSendTransaction: scrubEvent,
    beforeBreadcrumb(breadcrumb) {
      // Typed input on this app is money and account names — drop it.
      if (breadcrumb.category === 'ui.input') return null
      return breadcrumb
    },
  })

  return true
}

export { Sentry }
