// The app with React's development copy, as the development server runs it (STU-1005): StrictMode then runs every effect
// of a new component twice. It is built beside the app under test (playwright.config.ts), so no page waits for files to
// be transformed.
import fs from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'

/** Where the run on this port keeps it. */
export const strictAppDir = (port: number | string): string => `node_modules/.e2e-dist/${port}-strict`

/** Has the page load that app instead of the one under test. For the start of a test: a later route goes first. */
export async function useStrictApp(page: Page, baseURL: string | undefined): Promise<void> {
  const dir = path.resolve(strictAppDir(new URL(baseURL ?? '').port))
  const scripts = fs.readdirSync(path.join(dir, 'assets')).filter((name) => name.endsWith('.js'))
  if (!scripts.some((name) => fs.readFileSync(path.join(dir, 'assets', name), 'utf8').includes('doubleInvokeEffects'))) throw new Error("this is not React's development copy")
  await page.route(
    (url) => !url.pathname.startsWith('/api/'),
    (route) => {
      const file = route.request().isNavigationRequest() ? 'index.html' : new URL(route.request().url()).pathname
      return route.fulfill({ path: path.join(dir, file) })
    },
  )
}
