/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_URL?: string
  readonly VITE_SENTRY_DSN?: string
  /** Set for the browser tests' build only. */
  readonly VITE_E2E?: string
  readonly VITE_SENTRY_TRACES_SAMPLE_RATE?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

interface Window {
  /** Browser tests only (utils/sentry.ts). */
  e2eSentryDsn?: string
}
