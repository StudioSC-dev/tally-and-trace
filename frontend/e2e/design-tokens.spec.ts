// STU-675: the Columnar pad design system (docs/design-system.md) and the theme layer that carries it. The API is
// faked in the browser with the shared household fixture; there is no backend.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { shot } from './support/shot'
import { expandDue } from './support/transactions'
import { calmHousehold, emptyHousehold, household, mockHousehold, SHARED_ACCOUNT_IDS, transactionsFor } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { dueOnHome, homeParts } from './support/homeDue'
import type { BudgetEntry, CashflowTimelineEvent, PaginatedResponse, Transaction } from '@tally-trace/shared'
import { switchTheme } from './support/avatarMenu'
import { MOTION } from '../src/utils/motion'

// This spec lives in <repo>/frontend/e2e.
const FRONTEND = fileURLToPath(new URL('..', import.meta.url))
const REPO = path.join(FRONTEND, '..')
const readRepo = (rel: string): string => fs.readFileSync(path.join(REPO, rel), 'utf8')

/** docs/design-system.md, "Palette", light: every token the table names, by its CSS variable. */
const LIGHT: Record<string, string> = {
  paper: '#E4EAE2',
  surface: '#FAFCF9',
  sunken: '#D9E1D6',
  pill: '#FAFCF9',
  line: '#BCC9B8',
  'line-strong': '#748870',
  ink: '#16241C',
  body: '#2D3B33',
  muted: '#4A5950',
  info: '#4A5950',
  accent: '#22483A',
  'on-accent': '#F2F5F0',
  spine: '#22483A',
  'on-spine': '#E8EFE8',
  'on-spine-muted': '#B5CBBE',
  'spine-mark': '#FFFFFF',
  add: '#A9DDBC',
  'on-add': '#0F231A',
  ok: '#2A6440',
  warn: '#875000',
  danger: '#AE2A20',
  scrim: '#0C130F',
}

/** docs/design-system.md, "Palette", dark. */
const DARK: Record<string, string> = {
  paper: '#111915',
  surface: '#1A261F',
  sunken: '#24332A',
  pill: '#3B5246',
  line: '#2E4036',
  'line-strong': '#5C7563',
  ink: '#E5EEE7',
  body: '#C4D1C7',
  muted: '#9BAEA0',
  info: '#9BAEA0',
  accent: '#93CDA9',
  'on-accent': '#111915',
  spine: '#1F3B2D',
  'on-spine': '#E8EFE8',
  'on-spine-muted': '#A9C0B2',
  'spine-mark': '#FFFFFF',
  add: '#93CDA9',
  'on-add': '#111915',
  ok: '#8CC6A0',
  warn: '#E4B062',
  danger: '#F0968C',
  scrim: '#0C130F',
}

/** The iPhone's own values (docs/design-system.md, "iPhone"). */
const IPHONE = ['#E9EEE7', '#0A100D', '#FBFDFA', '#1A241E', '#EEF4EF', '#55655B', '#A0B1A5', '#0F1A14']

/** docs/design-system.md, "Library names": each name shadcn's parts use, and ours. */
const LIBRARY_NAMES: [string, string][] = [
  ['`background`', '`paper`'],
  ['`foreground`, `card-foreground`, `popover-foreground`, `secondary-foreground`, `accent-foreground`', '`ink`'],
  ['`card`, `popover`', '`surface`'],
  ['`primary`, `ring`', '`accent`'],
  ['`primary-foreground`', '`on-accent`'],
  ['`secondary`, `muted`, `accent`', '`sunken`'],
  ['`muted-foreground`', '`muted`'],
  ['`destructive`', '`danger`'],
  ['`border`', '`line`'],
  ['`input`', '`line-strong`'],
]

const channelsOf = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
/** The token's value as CSS holds it: space-separated RGB channels. */
const channels = (hex: string): string => channelsOf(hex).join(' ')
/** The token's colour as getComputedStyle reports it. */
const rgb = (hex: string): string => `rgb(${channelsOf(hex).join(', ')})`
/** WCAG contrast ratio between two token values. */
const contrast = (a: string, b: string): number => {
  const luminance = (value: string): number => {
    const [r, g, bl] = value.split(' ').map((c) => {
      const s = Number(c) / 255
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [x, y] = [luminance(a), luminance(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}
const squash = (s: string): string => s.replace(/\s+/g, ' ').trim()

/** The panel shadow in light, as Tailwind's utility draws it: after layers that draw nothing. */
const PANEL_SHADOW = /^(?:rgba\(0, 0, 0, 0\) 0px 0px 0px 0px, )*rgba\(12, 19, 15, 0\.14\) 0px 1px 2px 0px$/

const token = (page: Page, name: string): Promise<string> =>
  page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), `--${name}`)
const style = (el: Locator, prop: string): Promise<string> => el.evaluate((e, p) => getComputedStyle(e).getPropertyValue(p), prop)

/**
 * A detached element carrying `className`, appended to #root so the app's cascade applies. Used for the classes no
 * markup on these pages uses yet (`.stat-card`, `.button-danger`).
 */
async function probe(page: Page, className: string): Promise<Locator> {
  await page.evaluate((c) => {
    // A button variant (STU-678) sits on the shared `.button` footprint, as `Button` renders it.
    const el = document.createElement(c.startsWith('button-') ? 'button' : 'div')
    el.className = c.startsWith('button-') ? `button ${c}` : c
    el.dataset.probe = c
    el.textContent = 'Probe'
    document.getElementById('root')?.appendChild(el)
  }, className)
  const el = page.locator(`[data-probe="${className}"]`)
  await expect(el).toBeAttached()
  return el
}

async function openDashboard(page: Page, data: HouseholdData = household): Promise<void> {
  await mockHousehold(page, data)
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
  await page.waitForLoadState('networkidle')
}

/** The first primary button on Accounts, in the page itself. */
async function primaryOnAccounts(page: Page): Promise<Locator> {
  await page.goto('/accounts')
  const primary = page.locator('main [data-variant="primary"]:visible').first()
  await expect(primary).toBeVisible()
  return primary
}

/** Dark, set the way a reader does: the avatar menu's theme switch writes `data-theme` on <html>. */
async function toggleDark(page: Page): Promise<void> {
  await switchTheme(page, 'dark')
}

test.describe('Columnar pad design tokens (STU-675)', () => {
  test('design system doc adopts Columnar pad only', async ({ page }) => {
    const doc = readRepo('docs/design-system.md')
    for (const required of ['Columnar pad', 'IBM Plex Sans', 'Phosphor', 'spine']) {
      expect.soft(doc, `doc contains "${required}"`).toContain(required)
    }
    for (const banned of ['Manila folder', 'Direction A', 'Source Sans', 'Lucide']) {
      expect.soft(doc, `doc does not contain "${banned}"`).not.toContain(banned)
    }
    expect.soft(doc.toLowerCase(), 'doc does not mention "manila" in any case').not.toContain('manila')
    // No plan/critique method section, and no two-direction framing.
    expect.soft(doc, 'no method heading').not.toMatch(/^#+ .*(method|critique|plan, critique)/im)
    expect.soft(doc, 'no "Plan 1" step').not.toMatch(/plan 1/i)
    expect.soft(doc, 'no second direction').not.toMatch(/two directions|direction b\b/i)

    const sections = ['The one file', 'Brief', 'Shared rules', 'Palette', 'Type', 'Spacing', 'Radius', 'Elevation', 'Icons', 'Motion', 'Components', 'Layout concept']
    for (const replaced of ['encode level', 'Dialogs only', 'ban 4', 'tailwind.config', 'radius-sm', 'radius-md', 'radius-lg', 'rounded-sm', 'rounded-md', 'rounded-lg', 'elev-dialog', 'shadow-dialog', '-18px', '#D6DED3', '#17211B', '#29382F', '#93A598', '#1C3428', '#A5BCAE']) {
      expect.soft(doc, `doc no longer says "${replaced}"`).not.toContain(replaced)
    }
    for (const heading of sections) {
      expect.soft(doc, `doc has a "## ${heading}" section`).toMatch(new RegExp(`^## ${heading}$`, 'm'))
    }
    expect.soft(doc, 'light palette table').toMatch(/^### Light$/m)
    expect.soft(doc, 'dark palette table').toMatch(/^### Dark$/m)
    const rules = [
      'Tokens only',
      'Amounts',
      'Selection is not an action',
      'Labels are sentence case',
      'One radius',
      'Lists are one surface with ruled rows',
      'Motion answers an action',
      'One icon set',
      'Touch targets',
      'One face',
      'Glow only on the primary action',
      'The key number leads',
      'Every page handles empty, loading and error',
    ]
    for (const rule of rules) expect.soft(doc, `shared rule "${rule}"`).toMatch(new RegExp(`^\\d+\\. \\*\\*${rule}`, 'm'))

    const hexes = new Set([...Object.values(LIGHT), ...Object.values(DARK)])
    for (const hex of [...hexes, ...IPHONE]) expect.soft(doc.toUpperCase(), `${hex} appears`).toContain(hex)
    // Each value sits on its own token's row, not only somewhere in the file.
    const palette = (theme: string): string => doc.slice(doc.indexOf(`\n### ${theme}\n`), doc.indexOf('\n### ', doc.indexOf(`\n### ${theme}\n`) + 5))
    for (const [token, light, dark] of [['surface', LIGHT.surface, DARK.surface], ['sunken', LIGHT.sunken, DARK.sunken], ['pill', LIGHT.pill, DARK.pill], ['on-spine', LIGHT['on-spine'], DARK['on-spine']], ['spine-mark', LIGHT['spine-mark'], DARK['spine-mark']], ['add', LIGHT.add, DARK.add]]) {
      expect.soft(palette('Light').split('\n').find((l) => l.includes(`\`${token}\``)), `the light row of ${token}`).toContain(light)
      expect.soft(palette('Dark').split('\n').find((l) => new RegExp(`\\b${token}\\b`).test(l)), `the dark row of ${token}`).toContain(dark)
    }
    for (const [library, ours] of LIBRARY_NAMES) expect.soft(doc, `library name ${library}`).toContain(`| ${library} | ${ours} |`)
    const oneFile = doc.slice(doc.indexOf('\n## The one file\n'), doc.indexOf('\n## Brief\n'))
    for (const named of ['packages/shared/src/tokens/tokens.ts', 'pnpm --filter @tally-trace/shared tokens', 'frontend/src/assets/tokens.css', 'packages/shared/ios/Colors.xcassets']) {
      expect.soft(oneFile, `"The one file" names ${named}`).toContain(named)
      if (!named.startsWith('pnpm')) expect.soft(fs.existsSync(path.join(REPO, named)), `${named} exists`).toBe(true)
    }
    expect.soft(JSON.parse(readRepo('packages/shared/package.json')).scripts, 'the script it names exists').toHaveProperty('tokens')

    for (const step of ['12 / 16', '14 / 20', '15 / 24', '18 / 26', '21 / 28', '24 / 32', '32 / 40']) {
      expect.soft(doc, `type scale step ${step}`).toContain(step)
    }
    expect.soft(doc, 'weights').toMatch(/400 body, 500 labels, 600 titles/)
    expect.soft(doc, 'spacing base').toMatch(/4px base/)
    expect.soft(doc, 'rows 56/64').toMatch(/56px \(desktop\) and 64px \(phone\)/)
    expect.soft(doc, 'the one radius').toContain('One radius: `--radius`, 12px, the utility `rounded`.')
    expect.soft(doc, 'the tiles are the exception').toMatch(/bank and cash tiles keep their own 4px/)
    for (const shadow of ['0 1px 2px rgb(12 19 15 / .14)', '0 1px 2px rgb(0 0 0 / .4)', '0 12px 40px rgb(12 19 15 / .28)', '0 12px 40px rgb(0 0 0 / .6)', '0 0 18px -4px']) {
      expect.soft(doc, `shadow ${shadow}`).toContain(shadow)
    }
    expect.soft(doc, 'icon size').toMatch(/Phosphor.*Regular weight, 20px/)
    expect.soft(doc, 'motion').toContain('cubic-bezier(.3,0,.2,1)')
    expect.soft(doc, 'motion durations').toMatch(/100ms[\s\S]*160ms/)
    // Tab pages don't move (STU-1004). An account does (STU-972, STU-995): the rule allows it, and the table has its time.
    const motion = doc.slice(doc.indexOf('\n## Motion\n'), doc.indexOf('\n## Focus\n')).replace(/\s+/g, ' ')
    expect.soft(doc, 'rule 7 allows the one move').toMatch(/^7\. \*\*Motion answers an action\.\*\* Going to another page is instant[^*]*account's row turns into its page/m)
    expect.soft(motion, 'tabs are instant').toContain('Changing tab is instant')
    expect.soft(motion, 'the time of the account').toContain(`| An account's row turning into its page, and back | ${MOTION.account.ms}ms | standard |`)

    for (const name of ['Button', 'SegmentedControl` / `Tabs', 'ListSheet` and `Row', 'StatusText', 'EmptyState', 'Icon']) {
      const line = doc.split('\n').find((l) => l.startsWith(`| \`${name}\``))
      // STU-678 built the Button, STU-681 landed ListSheet and Row, STU-692 StatusText and EmptyState and STU-690 built
      // the Icon. STU-989 drew the selection rule's parts with the library.
      const status =
        name === 'ListSheet` and `Row'
          ? /\| landed \(STU-681\) \|/
          : name === 'StatusText' || name === 'EmptyState'
            ? /\| landed \(STU-692\) \|/
            : /\| built \|/
      expect.soft(line, `component inventory row for ${name}`).toMatch(status)
    }

    await page.setContent(`<pre style="font: 13px/1.4 monospace; padding: 16px; white-space: pre-wrap"></pre>`)
    await page.locator('pre').evaluate((el, text) => {
      el.textContent = text
    }, doc)
    expect(fs.existsSync(await shot(page, 'design-system-doc'))).toBe(true)
  })

  test('light tokens match Columnar pad', async ({ page }) => {
    // With something overdue and something missed: a row on a phone doesn't say how soon it is due.
    await openDashboard(page, dueOnHome(homeParts))
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    for (const [name, hex] of Object.entries(LIGHT)) {
      expect.soft(await token(page, name), `--${name} is ${hex}`).toBe(channels(hex))
    }

    expect.soft(await style(page.locator('body'), 'background-color'), 'body background is paper').toBe(rgb(LIGHT.paper))
    expect.soft(await style(await probe(page, 'stat-card'), 'background-color'), '.stat-card background is surface').toBe(rgb(LIGHT.surface))
    const h1 = page.getByRole('heading', { level: 1, name: 'Home' })
    expect.soft(await style(h1, 'color'), 'dashboard h1 is ink').toBe(rgb(LIGHT.ink))
    for (const status of ['ok', 'warn', 'danger'] as const) {
      const text = page.locator(`.text-${status}:visible`).first()
      await expect(text, `a visible .text-${status} on the dashboard`).toBeVisible()
      expect.soft(await style(text, 'color'), `${status} text`).toBe(rgb(LIGHT[status]))
    }

    const lightMeta = page.locator('meta[name="theme-color"][media="(prefers-color-scheme: light)"]')
    const darkMeta = page.locator('meta[name="theme-color"][media="(prefers-color-scheme: dark)"]')
    expect.soft((await lightMeta.getAttribute('content'))?.toUpperCase(), 'light theme-color is the light paper').toBe(LIGHT.paper)
    expect.soft((await darkMeta.getAttribute('content'))?.toUpperCase(), 'dark theme-color is the spine').toBe(DARK.spine)
    await shot(page, 'light-dashboard')

    // The dashboard has no .card; the Transactions list sits on a sheet that looks the same (STU-996).
    await page.goto('/transactions')
    const card = page.locator('main').getByTestId('list-sheet')
    await expect(card).toBeVisible()
    expect.soft(await style(card, 'background-color'), 'the list is on the surface').toBe(rgb(LIGHT.surface))
    const secondary = page.locator('[data-variant="secondary"]:visible').first()
    await expect(secondary).toBeVisible()
    expect.soft(await style(secondary, 'border-top-color'), 'a secondary button border is line-strong').toBe(rgb(LIGHT['line-strong']))
    await shot(page, 'light-transactions')

    // Activity's own primary went to the bar as Add (STU-990); Accounts has one.
    const primary = await primaryOnAccounts(page)
    expect.soft(await style(primary, 'background-color'), 'a primary button background is accent').toBe(rgb(LIGHT.accent))
    expect.soft(await style(primary, 'color'), 'a primary button text is on-accent').toBe('rgb(242, 245, 240)')
  })

  test('dark tokens match Columnar pad', async ({ page }) => {
    await openDashboard(page)
    await toggleDark(page)
    for (const [name, hex] of Object.entries(DARK)) {
      expect.soft(await token(page, name), `--${name} is ${hex}`).toBe(channels(hex))
    }
    expect.soft(await style(page.locator('body'), 'background-color'), 'body background').toBe('rgb(17, 25, 21)')
    expect.soft(await style(page.getByRole('heading', { level: 1, name: 'Home' }), 'color'), 'h1 colour').toBe('rgb(229, 238, 231)')
    await shot(page, 'dark-dashboard')

    // The toggle stored the choice, so the next page opens dark too.
    await page.goto('/transactions')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    const card = page.locator('main').getByTestId('list-sheet')
    await expect(card).toBeVisible()
    expect.soft(await style(card, 'background-color'), 'the list background').toBe('rgb(26, 38, 31)')
    await shot(page, 'dark-transactions')

    const primary = await primaryOnAccounts(page)
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    expect.soft(await style(primary, 'background-color'), 'a primary button background').toBe('rgb(147, 205, 169)')
  })

  test('text contrast', async ({ page }) => {
    await openDashboard(page)
    const surfaces = ['paper', 'surface', 'sunken']
    const pairs: [string, string][] = [
      ...['ink', 'body', 'muted', 'info', 'ok', 'warn', 'danger', 'accent'].flatMap((text) => surfaces.map((on): [string, string] => [text, on])),
      ['ink', 'pill'],
      ['on-accent', 'accent'],
      ['on-spine', 'spine'],
      ['on-spine-muted', 'spine'],
      ['on-add', 'add'],
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((n): [string, string] => ['ink', `swatch-${n}`]),
    ]
    expect(contrast('0 0 0', '255 255 255'), 'the measure itself').toBeCloseTo(21, 5)
    for (const theme of ['light', 'dark']) {
      if (theme === 'dark') await toggleDark(page)
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      for (const [text, on] of pairs) {
        const [a, b] = [await token(page, text), await token(page, on)]
        for (const value of [a, b]) expect(value, `${text} on ${on} in ${theme} are colours`).toMatch(/^\d+ \d+ \d+$/)
        expect.soft(contrast(a, b), `${text} on ${on} in ${theme}`).toBeGreaterThanOrEqual(4.5)
      }
    }
    await shot(page, 'text-contrast')
  })

  test('paper texture is gone', async ({ page }) => {
    await openDashboard(page)
    for (const pseudo of ['::before', '::after']) {
      const read = await page.evaluate((p) => {
        const s = getComputedStyle(document.body, p)
        return { content: s.content, backgroundImage: s.backgroundImage }
      }, pseudo)
      expect.soft(['none', 'normal'], `body${pseudo} content (${read.content})`).toContain(read.content)
      expect.soft(read.backgroundImage, `body${pseudo} background-image`).toBe('none')
    }
    const css = readRepo('frontend/src/assets/index.css')
    expect.soft(css, 'no grain opacity token').not.toContain('--grain-opacity')
    expect.soft(css, 'no mottle opacity token').not.toContain('--mottle-opacity')
    expect.soft(css, 'no noise texture').not.toContain('feTurbulence')
    expect.soft(await token(page, 'grain-opacity'), 'no grain token at runtime').toBe('')
    expect.soft(await token(page, 'mottle-opacity'), 'no mottle token at runtime').toBe('')
    await shot(page, 'no-texture')
  })

  test('radius and elevation', async ({ page }, testInfo) => {
    await openDashboard(page)
    const statCard = await probe(page, 'stat-card')
    expect.soft(await style(statCard, 'border-radius'), '.stat-card radius').toBe('12px')
    expect.soft(await style(statCard, 'box-shadow'), '.stat-card shadow').toMatch(PANEL_SHADOW)

    // Every .button-* variant class the stylesheets define, read from the CSSOM, so a new variant is covered too.
    const variants = await page.evaluate(() => {
      const found = new Set<string>()
      const walk = (rules: CSSRuleList) => {
        for (const rule of Array.from(rules)) {
          if (rule instanceof CSSStyleRule) for (const m of rule.selectorText.matchAll(/\.(button-[a-z-]+)/g)) found.add(m[1])
          if ('cssRules' in rule) walk((rule as CSSGroupingRule).cssRules)
        }
      }
      for (const sheet of Array.from(document.styleSheets)) {
        // The web-font sheet is cross-origin and unreadable; every app rule is same-origin.
        if (sheet.href && new URL(sheet.href).origin !== location.origin) continue
        walk(sheet.cssRules)
      }
      return [...found].sort()
    })
    expect.soft(variants, 'the button variants').toEqual(['button-danger', 'button-primary', 'button-quiet', 'button-secondary'])
    for (const variant of variants) {
      expect.soft(await style(await probe(page, variant), 'border-radius'), `.${variant} radius`).toBe('12px')
    }
    await shot(page, 'shape-dashboard')

    await page.goto('/transactions')
    const card = page.locator('main').getByTestId('list-sheet')
    await expect(card).toBeVisible()
    expect.soft(await style(card, 'border-radius'), 'the list radius').toBe('12px')
    expect.soft(await style(card, 'box-shadow'), 'the list shadow').toMatch(PANEL_SHADOW)
    const secondary = page.locator('[data-variant="secondary"]:visible').first()
    await expect(secondary).toBeVisible()
    expect.soft(await style(secondary, 'border-radius'), 'a rendered secondary button radius').toBe('12px')
    // STU-687 and STU-993: the due list is on Plans and opens collapsed; its ruled rows show once it is expanded.
    await expandDue(page)
    const row = page.locator('[data-testid="due-row"]:visible').first()
    await expect(row).toBeVisible()
    expect.soft(await style(row, 'border-radius'), 'a ruled list row is square').toBe('0px')
    await shot(page, 'shape-transactions')

    const primary = await primaryOnAccounts(page)
    expect.soft(await style(primary, 'border-radius'), 'a rendered primary button radius').toBe('12px')
    await page.getByRole('button', { name: 'Add account', exact: true }).click()
    const panel = page.locator('.fixed.inset-0.overflow-y-auto.bg-scrim\\/60 > .min-h-full > *').last()
    await expect(panel).toBeVisible()
    await expect(panel.getByRole('heading', { name: 'Create account' })).toBeVisible()
    // STU-998: on a phone it is a sheet, held by the bottom of the screen, so only its top corners are round.
    expect.soft(await style(panel, 'border-radius'), 'dialog radius').toBe(testInfo.project.name === 'phone' ? '12px 12px 0px 0px' : '12px')
    const shadow = await style(panel, 'box-shadow')
    expect.soft(shadow, 'dialog shadow is the overlay shadow').toBe('rgba(12, 19, 15, 0.28) 0px 12px 40px 0px')
    // The dialog is a fixed overlay: a viewport screenshot, saved under shot()'s naming.
    const info = test.info()
    await page.screenshot({ path: path.join(info.project.outputDir, 'screens', `design-tokens-shape-dialog-${info.project.name}.png`), animations: 'disabled' })
  })

  test('type scale and mappings match Columnar pad', async ({ page }) => {
    await openDashboard(page)
    const body = page.locator('body')
    expect.soft(await style(body, 'font-size'), 'body font-size').toBe('15px')
    expect.soft(await style(body, 'line-height'), 'body line-height').toBe('24px')

    // As the build writes them: 100ms and 160ms, and rgb(12 19 15 / .28) as a hex colour.
    const tokens: Record<string, string> = {
      radius: '12px',
      'tile-radius': '4px',
      spacing: '.25rem',
      'shadow-panel': '0 1px 2px #0c130f24',
      'shadow-overlay': '0 12px 40px #0c130f47',
      'dur-fast': '.1s',
      'dur-base': '.16s',
      ease: 'cubic-bezier(.3,0,.2,1)',
    }
    for (const [name, value] of Object.entries(tokens)) {
      expect.soft(squash(await token(page, name)), `--${name}`).toBe(value)
    }
    // The glow is in Add's colour, which the browser has filled in by the time it is read.
    const glow = async (): Promise<string> => squash(await token(page, 'shadow-glow'))
    expect.soft(await glow(), '--shadow-glow, light').toBe(`0 0 18px -4px rgb(${channels(LIGHT.add)})`)
    await toggleDark(page)
    expect.soft(await glow(), '--shadow-glow, dark').toBe(`0 0 18px -4px rgb(${channels(DARK.add)})`)

    // The utilities' names and values: the `@theme` blocks of index.css and the generated tokens.css.
    const block = ['index.css', 'tokens.css'].map((f) => /@theme inline reference \{([\s\S]*?)\n\}/.exec(readRepo(`frontend/src/assets/${f}`))?.[1] ?? '').join('\n')
    const theme = Object.fromEntries([...block.matchAll(/^\s*--([\w-]+):\s*([^;]+);/gm)].map((m) => [m[1], m[2]]))
    const px = (rem: string): number => parseFloat(rem) * 16
    const scale: Record<string, [number, number]> = {
      xs: [12, 16],
      sm: [14, 20],
      base: [15, 24],
      lg: [18, 26],
      xl: [21, 28],
      '2xl': [24, 32],
      '3xl': [32, 40],
    }
    for (const [step, [size, lineHeight]] of Object.entries(scale)) {
      expect.soft([px(theme[`text-${step}`]), px(theme[`text-${step}--line-height`])], `text-${step} is ${size} / ${lineHeight}`).toEqual([size, lineHeight])
    }
    for (const color of ['accent', 'on-accent', 'spine', 'on-spine', 'on-spine-muted', 'add', 'on-add', 'scrim']) {
      expect.soft(theme[`color-${color}`], `colour ${color}`).toBe(`rgb(var(--${color}))`)
    }
    expect.soft(Object.keys(theme).filter((name) => /^(radius|shadow)/.test(name)).sort(), 'one radius, and three shadows').toEqual(['radius', 'radius-full', 'shadow-glow', 'shadow-overlay', 'shadow-panel'])
    expect.soft(theme.radius, 'rounded').toBe('var(--radius)')
    for (const name of ['shadow-panel', 'shadow-overlay', 'shadow-glow']) expect.soft(theme[name], name).toBe(`var(--${name})`)
    expect.soft(theme['transition-duration-fast'], 'duration-fast').toBe('var(--dur-fast)')
    expect.soft(theme['transition-duration-base'], 'duration-base').toBe('var(--dur-base)')
    expect.soft(theme['ease-standard'], 'ease-standard').toBe('var(--ease)')
    await shot(page, 'type-scale')
  })

  test('no render shims and deferred changes untouched', async ({ page }) => {
    await openDashboard(page)
    const rules = await page.evaluate(() => {
      const out: { selector: string; css: string }[] = []
      const walk = (list: CSSRuleList) => {
        for (const rule of Array.from(list)) {
          if (rule instanceof CSSStyleRule) out.push({ selector: rule.selectorText, css: rule.style.cssText })
          if ('cssRules' in rule) walk((rule as CSSGroupingRule).cssRules)
        }
      }
      for (const sheet of Array.from(document.styleSheets)) {
        // The web-font sheet is cross-origin and unreadable; every app rule is same-origin.
        if (sheet.href && new URL(sheet.href).origin !== location.origin) continue
        walk(sheet.cssRules)
      }
      return out
    })
    expect(rules.length, 'stylesheet rules were read').toBeGreaterThan(100)
    // Quotes and whitespace around combinators do not change a selector.
    const norm = (s: string): string => s.replace(/["']/g, '').replace(/\s*([>+~,])\s*/g, '$1').replace(/\s+/g, ' ').trim()
    const lastCompound = (s: string): string => s.split(/[ >+~]/).pop() ?? ''
    const complexes = rules.flatMap((r) => norm(r.selector).split(',').map((selector) => ({ selector, css: r.css })))
    const shims: Record<string, (c: { selector: string; css: string }) => boolean> = {
      ':has(> article.card)': (c) => c.selector.includes(':has(>article.card)'),
      '.uppercase override': (c) => c.selector === '.uppercase' && !c.css.includes('text-transform: uppercase'),
      '.tracking-wide override': (c) => c.selector === '.tracking-wide' && !c.css.includes('letter-spacing: 0.025em'),
      "bare [aria-pressed='true']": (c) => lastCompound(c.selector).includes('[aria-pressed=true]') && !lastCompound(c.selector).includes('.'),
      "bare [role='tab'][aria-selected='true']": (c) =>
        lastCompound(c.selector).includes('[role=tab][aria-selected=true]') && !lastCompound(c.selector).includes('.'),
      'nav.safe-area-top .bg-surface': (c) => c.selector.includes('nav.safe-area-top .bg-surface'),
      'article .text-lg.font-bold.text-danger': (c) => c.selector.includes('article .text-lg.font-bold.text-danger'),
      "[aria-current='page']": (c) => c.selector.includes('[aria-current=page]'),
    }
    for (const [name, matches] of Object.entries(shims)) {
      expect.soft(complexes.filter(matches).map((c) => c.selector), `no rule for the ${name} shim`).toEqual([])
    }
    await shot(page, 'no-shims')
  })

  test('no render shims and deferred changes untouched: deferred files match the PR base', async ({ page }) => {
    const git = (args: string[]) => spawnSync('git', args, { cwd: REPO, encoding: 'utf8' })
    const branch = process.env.GITHUB_BASE_REF || 'main'
    const ref = `origin/${branch}`
    if (git(['rev-parse', '--verify', '--quiet', ref]).status !== 0) {
      // A CI checkout is shallow and has only the merge commit: fetch the base branch tip.
      const fetched = git(['fetch', '--no-tags', '--depth=1', 'origin', `+refs/heads/${branch}:refs/remotes/${ref}`])
      expect(fetched.status, `fetch ${ref}: ${fetched.stderr}`).toBe(0)
    }
    const mergeBase = git(['merge-base', 'HEAD', ref])
    const base = mergeBase.status === 0 ? mergeBase.stdout.trim() : ref
    const SPEC = 'frontend/e2e/design-tokens.spec.ts'
    // These checks bind the PR that adds this spec (STU-675). Later tickets own the deferred files, so once the spec
    // is on the base branch the check has nothing to guard.
    test.skip(git(['cat-file', '-e', `${base}:${SPEC}`]).status === 0, `${SPEC} is already on ${ref}`)

    const atBase = (rel: string): string => {
      const shown = git(['show', `${base}:${rel}`])
      expect(shown.status, `read ${rel} at ${base}: ${shown.stderr}`).toBe(0)
      return shown.stdout
    }
    const lines = (text: string, pattern: RegExp): string[] => text.split('\n').filter((l) => pattern.test(l)).map((l) => l.trim())

    // Components and the top bar's markup: nothing under frontend/src changes but the token sheet.
    const changed = git(['diff', '--name-only', base, '--', 'frontend/src'])
    const added = git(['ls-files', '--others', '--exclude-standard', '--', 'frontend/src'])
    expect(changed.status, changed.stderr).toBe(0)
    const touched = [...changed.stdout.split('\n'), ...added.stdout.split('\n')].filter((f) => f && f !== 'frontend/src/assets/index.css')
    expect.soft(touched, 'component, route and top bar files are unchanged').toEqual([])
    // The evidence page: every comparison below, as checked.
    const evidence: string[] = [`base ${base} (${ref})`, `frontend/src changed besides index.css: ${JSON.stringify(touched)}`]

    // Fonts (STU-676): every font-family declaration and font source, in all four places they live.
    const fontLine = /font-family|--font-(sans|serif|mono)|fontFamily|(sans|serif|mono): \[|fonts\.g|@fontsource/
    for (const file of ['frontend/src/assets/index.css', 'frontend/tailwind.config.js', 'frontend/index.html', 'frontend/package.json']) {
      const now = lines(readRepo(file), fontLine)
      const before = lines(atBase(file), fontLine)
      expect.soft(now, `font declarations in ${file}`).toEqual(before)
      evidence.push(`${file}: ${now.length} font lines, ${JSON.stringify(now) === JSON.stringify(before) ? 'same as base' : 'CHANGED'}`)
    }

    // The top bar (STU-684): no rule for the nav or its safe-area band changes.
    const navLine = /\bnav\b|safe-area-top/
    const css = readRepo('frontend/src/assets/index.css')
    const baseCss = atBase('frontend/src/assets/index.css')
    expect.soft(lines(css, navLine), 'top bar rules in index.css').toEqual(lines(baseCss, navLine))
    evidence.push(`top bar lines in index.css: ${JSON.stringify(lines(css, navLine))}`)

    // The .card hover (STU-692): the hover and transition utilities on .card and .stat-card stay as they were.
    const hoverOf = (text: string, cls: string): string[] => {
      const block = text.match(new RegExp(`\\n\\s*\\.${cls} \\{([^}]*)\\}`))?.[1] ?? ''
      return block.split(/\s+/).filter((t) => /^(hover:|transition|duration-)/.test(t))
    }
    for (const cls of ['card', 'stat-card']) {
      const before = hoverOf(baseCss, cls)
      expect.soft(before.length, `.${cls} had hover rules at the base`).toBeGreaterThan(0)
      expect.soft(hoverOf(css, cls), `.${cls} hover rules`).toEqual(before)
      evidence.push(`.${cls} hover at base ${JSON.stringify(before)}, now ${JSON.stringify(hoverOf(css, cls))}`)
    }
    await page.setContent(`<pre style="font: 13px/1.4 monospace; padding: 16px; white-space: pre-wrap"></pre>`)
    await page.locator('pre').evaluate((el, text) => (el.textContent = text), evidence.join('\n'))
    await shot(page, 'deferred-files')
  })

  const pages = [
    { name: 'dashboard', path: '/', heading: 'Home' },
    { name: 'transactions', path: '/transactions', heading: 'Activity' },
    { name: 'allocations', path: '/allocations', heading: 'Plans' },
  ]
  const variants: [string, HouseholdData][] = [
    ['household', household],
    ['calmHousehold', calmHousehold],
    ['emptyHousehold', emptyHousehold],
  ]
  for (const [variant, data] of variants) {
    for (const p of pages) {
      test(`household fixtures render and satisfy their data contracts: ${p.name} (${variant})`, async ({ page }) => {
        const errors: string[] = []
        page.on('console', (m) => {
          if (m.type() === 'error') errors.push(m.text())
        })
        page.on('pageerror', (e) => errors.push(e.message))
        const answers: Promise<{ url: URL; body: unknown }>[] = []
        page.on('response', (r) => {
          if (r.url().includes('/api/v1/')) answers.push(r.json().then((body: unknown) => ({ url: new URL(r.url()), body })))
        })
        const api = await mockHousehold(page, data)
        await page.goto(p.path)
        await expect(page.getByRole('heading', { level: 1, name: p.heading })).toBeVisible()
        await page.waitForLoadState('networkidle')
        const answered = await Promise.all(answers)
        const answer = <T>(apiPath: string, param: string, value: string): T | undefined =>
          answered.find((a) => a.url.pathname === `/api/v1${apiPath}` && a.url.searchParams.get(param) === value)?.body as T | undefined
        if (p.name === 'transactions') {
          // The list asks for this month so far: the answer holds those days only, and its total agrees.
          const month = answer<PaginatedResponse<Transaction>>('/transactions/', 'start_date', '2026-03-01T00:00:00Z')
          const inMonth = data.transactions.filter((t) => t.view !== 'limited' && t.transaction_date.slice(0, 10) >= '2026-03-01')
          const days = (month?.items ?? []).map((t) => (t.view === 'limited' ? t.date : t.transaction_date).slice(0, 10))
          expect.soft(days.filter((d) => d < '2026-03-01' || d > '2026-03-12'), 'no row outside 1–12 March').toEqual([])
          expect.soft(month?.total, 'the total counts March rows only').toBe(inMonth.length)
          expect.soft(month?.items.length, 'one page of them').toBe(Math.min(25, inMonth.length))
          await expect.soft(page.getByText('Payroll, February 1–15'), 'no February row on the March view').toHaveCount(0)
          if (inMonth.length) await expect.soft(page.getByText('Puregold weekly groceries').first(), 'a March row is shown').toBeVisible()
        }
        if (p.name === 'transactions') {
          // The API's order is date then id, newest first or oldest first (`order=asc`). Checked on every answer the
          // page got, and on the whole variant in both directions (the page's ascending call is a future window).
          const keyOf = (t: Transaction): string => `${t.view === 'limited' ? t.date : t.transaction_date}#${String(t.id).padStart(6, '0')}`
          const inOrder = (items: Transaction[], order: string): string[] => {
            const sorted = items.map(keyOf).sort()
            return order === 'asc' ? sorted : sorted.reverse()
          }
          const lists = answered.filter((a) => a.url.pathname === '/api/v1/transactions/')
          expect.soft(lists.length, 'the page listed transactions').toBeGreaterThan(0)
          for (const a of lists) {
            const order = a.url.searchParams.get('order') ?? 'desc'
            const items = (a.body as PaginatedResponse<Transaction>).items
            expect.soft(items.map(keyOf), `${a.url.search} is in ${order} order`).toEqual(inOrder(items, order))
          }
          for (const order of ['desc', 'asc']) {
            const all = transactionsFor(data, new URLSearchParams({ order, limit: '100', offset: '0' }))
            expect.soft(all.items.map(keyOf), `every row in ${order} order by date then id`).toEqual(inOrder(data.transactions, order))
          }
        }
        if (p.name === 'allocations') {
          // Recurring (the default tab) pages through every entry in one cursor series: ascending by id, no entry type.
          const idsOf = (list?: PaginatedResponse<BudgetEntry>): number[] => (list?.items ?? []).map((e) => e.id)
          const first = answer<PaginatedResponse<BudgetEntry>>('/budget-entries/', 'after_id', '0')
          const wanted = data.entries.map((e) => e.id).sort((x, y) => x - y)
          expect.soft(idsOf(first), 'the cursor list holds every entry in id order').toEqual(wanted)
          expect.soft(first?.has_more, 'one page was enough').toBe(false)
          expect.soft(api.count('GET', '/budget-entries/'), 'the list went through the counted mock once for the tab, and once for the due list above it').toBe(2)
        }
        expect(api.requests().length, 'the page called the faked API').toBeGreaterThan(0)
        // mockApi soft-fails any unmocked call; this names the calls in the report as well.
        expect(api.requests().filter((r) => !r.startsWith('GET ')), 'only reads on load').toEqual([])
        expect(errors, 'no console errors').toEqual([])
        await shot(page, `${p.name}-${variant}`)
      })
    }
  }

  /** Opens the variant's dashboard so each data case has a page to show; returns once the page has settled. */
  async function dashboardFor(page: Page, data: HouseholdData): Promise<void> {
    await mockHousehold(page, data)
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
    await page.waitForLoadState('networkidle')
  }

  /** The timeline's events with every field: the fixture has no limited ones. */
  const eventsOf = (data: HouseholdData): CashflowTimelineEvent[] =>
    data.timeline.events.filter((e): e is CashflowTimelineEvent => e.view !== 'limited')

  /** The timeline's running balances, lowest and closing figures follow from its opening balance and events. */
  function expectTimelineAddsUp(data: HouseholdData): void {
    const t = data.timeline
    expect.soft(eventsOf(data).length, 'every event is a full one').toBe(t.events.length)
    let running = t.opening_balance
    for (const e of eventsOf(data)) {
      running = Math.round((running + e.amount) * 100) / 100
      expect.soft(e.running_balance, `running balance after ${e.name} on ${e.date}`).toBe(running)
    }
    expect.soft(t.closing_balance, 'closing balance').toBe(running)
    expect.soft(t.lowest_balance, 'lowest balance').toBe(Math.min(t.opening_balance, ...t.events.map((e) => e.running_balance)))
    expect.soft([...t.events].sort((a, b) => a.date.localeCompare(b.date)), 'events in date order').toEqual(t.events)
  }

  test('household fixtures render and satisfy their data contracts: household data', async ({ page }) => {
    await dashboardFor(page, household)
    const shared = household.transactions.filter((t) => t.view !== 'limited' && SHARED_ACCOUNT_IDS.includes(t.account_id))
    expect.soft(shared.length, 'shared-account transactions').toBeGreaterThanOrEqual(3)
    expect.soft(shared.some((t) => t.view === 'shared_full'), 'someone else entered a shared row').toBe(true)
    const days = household.transactions.map((t) => (t.view === 'limited' ? t.date : t.transaction_date).slice(0, 10)).sort()
    const span = (Date.parse(days[days.length - 1]) - Date.parse(days[0])) / 86_400_000
    expect.soft(span, 'transactions span a month').toBeGreaterThanOrEqual(28)
    expect.soft(household.entries.length, 'recurring entries').toBeGreaterThan(0)
    expect.soft(household.payables.filter((p) => p.overdue).length, 'an overdue payable').toBe(1)
    const cards = household.accounts.filter((a) => a.account_type === 'credit')
    const withStatement = cards.filter((a) => household.snapshot.card_statements_due.some((s) => s.account_id === a.id))
    expect.soft(withStatement.length, 'a card with a statement').toBe(1)
    expect.soft(household.due.card_statements_due, 'the Due card sees the statement').toEqual(household.snapshot.card_statements_due)
    expect.soft(household.occurrences.length, 'upcoming occurrences').toBe(18)
    const listed = household.due.upcoming_occurrences.items.length + household.due.subscription_occurrences.items.length
    expect.soft(listed, 'the Due card lists all 18').toBe(18)
    expect.soft(household.quickBalances.tiles.length, 'quick balances').toBeGreaterThan(0)

    // Monthly figures, worked by hand from the recurring entries (joint account included, weekly × 52/12,
    // semi-monthly × 2): income is payroll twice; expenses are the nine monthly bills on payroll and the card
    // (42,756), the weekly palengke run (1,300 × 52/12) and the yaya twice (9,000).
    const monthly = household.snapshot.monthly_summary
    expect.soft(monthly.monthly_income, 'monthly income').toBe(82500)
    expect.soft(monthly.monthly_expenses, 'monthly expenses').toBe(57389.33)
    expect.soft(monthly.monthly_disposable, 'monthly disposable').toBe(25110.67)
    expect.soft(monthly.by_currency, 'the PHP row matches').toEqual([
      { currency: 'PHP', monthly_income: 82500, monthly_expenses: 57389.33, moved_in: 0, moved_out: 0, monthly_disposable: 25110.67 },
    ])

    // Both statement payments leave the card's funding account (payroll, 11) on their due days.
    const card = household.accounts.find((a) => a.account_type === 'credit')
    const fundedBy = card?.payment_account_id
    expect.soft(fundedBy, 'the card is paid from payroll').toBe(11)
    const statementEvents = eventsOf(household)
      .filter((e) => e.source === 'statement')
      .map((e) => ({ date: e.date, amount: e.amount, source_id: e.source_id, account_id: e.accounts?.[0]?.account_id }))
    expect.soft(statementEvents, 'the closed statement and the next statement are cash events').toEqual([
      { date: '2026-03-13', amount: -12480.55, source_id: card?.id, account_id: fundedBy },
      { date: '2026-04-09', amount: -6261.75, source_id: card?.id, account_id: fundedBy },
    ])
    const [closed] = household.cardStatements
    expect.soft(closed.due_date, 'the closed statement is due on the 13th').toBe('2026-03-13')
    expect.soft(closed.clear_through, 'the closed statement amount').toBe(12480.55)
    const nextStatement = household.payables.find((p) => p.source === 'statement')
    expect.soft(nextStatement?.amount, 'the next statement does not repeat the closed one').toBe(Math.round((-(card?.balance ?? 0) - closed.clear_through) * 100) / 100)
    // Card spending reaches cash through the statements only: no card occurrence is a cash event of its own.
    const cardEntryIds = household.occurrences.filter((o) => o.account_name === card?.name).map((o) => o.entry_id)
    expect.soft(cardEntryIds.length, 'the card has occurrences').toBe(2)
    expect.soft(eventsOf(household).filter((e) => e.source === 'budget_entry' && cardEntryIds.includes(e.source_id ?? -1)), 'no card occurrence in the cash timeline').toEqual([])
    expectTimelineAddsUp(household)
    await shot(page, 'data-household')
  })

  test('household fixtures render and satisfy their data contracts: calmHousehold data', async ({ page }) => {
    await dashboardFor(page, calmHousehold)
    const calm = calmHousehold
    expect.soft(calm.payables.filter((p) => p.overdue), 'no overdue payable').toEqual([])
    expect.soft(calm.snapshot.payables.filter((p) => p.overdue), 'no overdue payable on the dashboard').toEqual([])
    expect.soft(calm.cardStatements.filter((s) => s.overdue), 'no overdue statement').toEqual([])
    expect.soft(calm.snapshot.missed, 'nothing missed').toEqual([])
    expect.soft(calm.accounts.filter((a) => a.balance < 0).map((a) => a.name), 'no negative balance').toEqual([])
    expect.soft(calm.quickBalances.tiles.filter((t) => t.balance < 0).map((t) => t.name), 'no negative tile').toEqual([])
    expect.soft(calm.summary.summary.net_flow, 'net flow').toBeGreaterThanOrEqual(0)
    expect.soft(calm.snapshot.monthly_summary.monthly_disposable, 'disposable').toBeGreaterThanOrEqual(0)
    expect.soft(calm.timeline.shortfall, 'no shortfall').toBe(false)
    expect.soft(calm.timeline.lowest_balance, 'lowest projected balance').toBeGreaterThanOrEqual(0)
    expect.soft(calm.occurrences.filter((o) => o.auto_post === 'blocked'), 'nothing failed to auto-post').toEqual([])
    expect.soft(calm.snapshot.installment_auto_post, 'no auto-post problems').toEqual([])
    // The same recurring entries as the busy month, so the same monthly figures; the paid-off card owes nothing.
    expect.soft(calm.snapshot.monthly_summary, 'monthly figures reconcile with the busy month').toEqual(household.snapshot.monthly_summary)
    expect.soft(eventsOf(calm).filter((e) => e.source === 'statement'), 'no statement to pay').toEqual([])
    expectTimelineAddsUp(calm)
    await shot(page, 'data-calmHousehold')
  })

  test('household fixtures render and satisfy their data contracts: emptyHousehold data', async ({ page }) => {
    await dashboardFor(page, emptyHousehold)
    expect.soft(emptyHousehold.transactions, 'no transactions').toEqual([])
    expect.soft(emptyHousehold.entries, 'no recurring entries').toEqual([])
    expect.soft(emptyHousehold.occurrences, 'no occurrences').toEqual([])
    expect.soft(emptyHousehold.accounts.length, 'the accounts are still there').toBeGreaterThan(0)
    const monthly = emptyHousehold.snapshot.monthly_summary
    expect.soft([monthly.monthly_income, monthly.monthly_expenses, monthly.monthly_disposable], 'no recurring totals').toEqual([0, 0, 0])
    expect.soft(emptyHousehold.timeline.events, 'nothing on the timeline').toEqual([])
    await shot(page, 'data-emptyHousehold')
  })
})
