// STU-990: the one bar. From 768px it is a band on top (`Navigation`), below that a band at the bottom (`BottomNav`),
// both the spine (docs/design-system.md, "The bar (the spine)"). Home, Accounts, Activity, Plans and Forecast in both;
// a soft fill marks the current one. The avatar menu is in the top bar, or on the page's title line on a phone. The
// API is faked in the browser with the shared household fixture; there is no backend.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { chooseAccount } from './support/accountSelect'
import { avatarButton, openAvatarMenu, switchTheme } from './support/avatarMenu'
import { EVERY_PAGE, mockEveryPage } from './support/everyPage'
import type { EveryPage } from './support/everyPage'
import { DIALOGS, openCase } from './support/dialogs'
import { household, mockHousehold, wishlistRoutes } from './support/fixtures/household'
import type { HouseholdData } from './support/fixtures/household'
import { addRoutes, apiRoute } from './support/mockApi'
import { slowReplies } from './support/saves'

// This spec lives in <repo>/frontend/e2e.
const FRONTEND = fileURLToPath(new URL('..', import.meta.url))
const read = (rel: string): string => fs.readFileSync(path.join(FRONTEND, rel), 'utf8')

type Theme = 'light' | 'dark'

// Design-system tokens (docs/design-system.md, Palette) as getComputedStyle reports them.
const TOKENS = {
  light: { spine: 'rgb(34, 72, 58)', onSpine: 'rgb(232, 239, 232)', onSpineMuted: 'rgb(181, 203, 190)', surface: 'rgb(250, 252, 249)', ink: 'rgb(22, 36, 28)', body: 'rgb(45, 59, 51)', muted: 'rgb(74, 89, 80)', line: 'rgb(188, 201, 184)' },
  dark: { spine: 'rgb(31, 59, 45)', onSpine: 'rgb(232, 239, 232)', onSpineMuted: 'rgb(169, 192, 178)', surface: 'rgb(26, 38, 31)', ink: 'rgb(229, 238, 231)', body: 'rgb(196, 209, 199)', muted: 'rgb(155, 174, 160)', line: 'rgb(46, 64, 54)' },
} as const

/** The five pages both bars carry, in order, with each tab's icon and the page's title. */
const DESTINATIONS = [
  { path: '/', icon: 'home', title: 'Home' },
  { path: '/accounts', icon: 'accounts', title: 'Accounts' },
  { path: '/transactions', icon: 'transactions', title: 'Activity' },
  { path: '/allocations', icon: 'allocations', title: 'Plans' },
  { path: '/forecast', icon: 'forecast', title: 'Forecast' },
] as const

/**
 * The tab bar's height on the PR base (main b307b3d): `/`, light, Chromium, 390x844, the household fixture, after
 * fonts load (h-16 and its 1px top rule, which the spine band does without). Recorded with this spec's own measurement before the change.
 */
const BASE_TAB_BAR_HEIGHT = 65

const topBar = (page: Page): Locator => page.locator('nav.safe-area-top')
const tabBar = (page: Page): Locator => page.locator('nav.safe-area-bottom')
/** The bar on screen at this width, and the one that is not. */
const barsAt = (page: Page, width: number): { bar: Locator; other: Locator } =>
  width >= 768 ? { bar: topBar(page), other: tabBar(page) } : { bar: tabBar(page), other: topBar(page) }
/** The widths each project checks: its own side of the switch point, up to the point itself. */
const widthsOf = (project: string): readonly number[] => (project === 'phone' ? [360, 390, 767] : [768, 1440])
const at = (page: Page, width: number): Promise<void> => page.setViewportSize({ width, height: width < 640 ? 800 : 900 })

/** A viewport screenshot (a full-page one draws a fixed layer at the scroll offset), saved like `shot()`. */
async function viewportShot(page: Page, name: string): Promise<void> {
  const info = test.info()
  const spec = path.basename(info.file).replace(/\.spec\.ts$/, '')
  await page.screenshot({ path: path.join(info.project.outputDir, 'screens', `${spec}-${name}-${info.project.name}.png`), animations: 'disabled' })
}

/** Opens `url` signed in as the household's user, once the page's title is up and the data has settled. */
async function open(page: Page, url: string): Promise<void> {
  await mockHousehold(page)
  await page.goto(url)
  await expect(page.locator('main h1').first()).toBeVisible()
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)
}

const css = (el: Locator, prop: string): Promise<string> => el.evaluate((e, p) => getComputedStyle(e).getPropertyValue(p), prop)

/** The WCAG contrast ratio of two `rgb(r, g, b)` colours, worked out here so the test does not trust the doc's figures. */
function contrast(a: string, b: string): number {
  const luminance = (c: string): number => {
    const [r, g, bl] = (c.match(/\d+/g) ?? []).slice(0, 3).map((v) => {
      const s = Number(v) / 255
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** White at `alpha` over an `rgb()` colour, which is what the current tab's fill and edge are over the spine. */
const whiteOver = (colour: string, alpha: number): string =>
  `rgb(${(colour.match(/\d+/g) ?? []).slice(0, 3).map((v) => Math.round(255 * alpha + Number(v) * (1 - alpha))).join(', ')})`

interface Mark {
  background: string
  edges: string[]
  widths: string[]
  shadow: string
}
const FILL = 'rgba(255, 255, 255, 0.17)'
const EDGE = 'rgba(255, 255, 255, 0.28)'
const CLEAR = 'rgba(0, 0, 0, 0)'
/** The same edge all round, so none of them is an underline, and no shadow. */
const mark = (background: string, edge: string): Mark => ({ background, edges: [edge], widths: ['1px'], shadow: 'none' })
const markOf = (el: Locator): Promise<Mark> =>
  el.evaluate((e) => {
    const s = getComputedStyle(e)
    const once = (all: string[]): string[] => [...new Set(all)]
    return {
      background: s.backgroundColor,
      edges: once([s.borderTopColor, s.borderRightColor, s.borderBottomColor, s.borderLeftColor]),
      widths: once([s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth]),
      shadow: s.boxShadow,
    }
  })
/** The box of a tab that takes the fill: the whole tab on top, the one behind the icon on a phone. */
const fillOf = (tab: Locator, phone: boolean): Locator => (phone ? tab.locator('.tab-mark') : tab)

async function openEveryPage(page: Page, p: EveryPage): Promise<void> {
  await page.goto(p.url)
  await expect(page.locator('main h1').first()).toBeVisible()
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)
}

/** What of the page's own words and controls the avatar's button covers, at the top of the page. */
const underAvatar = (page: Page): Promise<string[]> =>
  avatarButton(page).evaluate((avatar) => {
    const a = avatar.getBoundingClientRect()
    const covered: string[] = []
    const check = (r: DOMRect, what: string) => {
      if (r.width > 1 && r.height > 1 && r.left < a.right && r.right > a.left && r.top < a.bottom && r.bottom > a.top) covered.push(what)
    }
    const root = document.getElementById('main-content')
    if (!root) throw new Error('no page area')
    for (const e of root.querySelectorAll('button, a, input, select, textarea, svg, img')) check(e.getBoundingClientRect(), `${e.tagName} ${(e.textContent ?? '').trim().slice(0, 40)}`)
    const words = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let n = words.nextNode(); n; n = words.nextNode()) {
      if (!n.textContent?.trim()) continue
      const range = document.createRange()
      range.selectNodeContents(n)
      for (const r of range.getClientRects()) check(r, `"${n.textContent.trim().slice(0, 40)}"`)
    }
    return covered
  })

// ─────────────────────────────────────────────────────────────────────────────────────────────

for (const theme of ['light', 'dark'] as const satisfies readonly Theme[]) {
  test(`the bar is the spine band: ${theme}`, async ({ page }, testInfo) => {
    await open(page, '/')
    if (theme === 'dark') await switchTheme(page, 'dark')
    const phone = testInfo.project.name === 'phone'
    const bar = phone ? tabBar(page) : topBar(page)
    const t = TOKENS[theme]
    const background = await css(bar, 'background-color')
    expect(background, `the bar is the ${theme} spine`).toBe(t.spine)
    const links = bar.locator('a:visible')
    expect(await links.count(), 'the five tabs, and the wordmark on top').toBe(phone ? 5 : 6)
    const colours = await links.evaluateAll((all) => all.map((e) => `${(e.textContent ?? '').trim()}: ${getComputedStyle(e).color}`))
    const lit = phone ? ['Home'] : ['₱Tally & Trace', 'Home']
    const names = await links.evaluateAll((all) => all.map((e) => (e.textContent ?? '').trim()))
    expect(colours, 'the wordmark and the current tab are on-spine, the others on-spine muted').toEqual(names.map((n) => `${n}: ${lit.includes(n) ? t.onSpine : t.onSpineMuted}`))
    const ratio = contrast(t.onSpineMuted, background)
    testInfo.annotations.push({ type: 'contrast', description: `${t.onSpineMuted} on ${background}: ${ratio.toFixed(2)}:1` })
    expect(ratio, `a quiet tab is at least 4.5:1 (${ratio.toFixed(2)})`).toBeGreaterThanOrEqual(4.5)
    await viewportShot(page, `spine-${theme}`)
  })
}

/** Add is whole, inside the bar at its end, a fingertip both ways, and touches no tab. */
async function addIsInReach(page: Page, width: number, where: string): Promise<void> {
  const { bar } = barsAt(page, width)
  const phone = width < 768
  const add = bar.getByRole('button', { name: phone ? 'Add entry' : 'Add', exact: true })
  const found = await add.evaluate((el) => {
    const nav = el.closest('nav')
    if (!nav) throw new Error('Add is not in a bar')
    const box = (e: Element) => {
      const { left, right, top, bottom, width: w, height: h } = e.getBoundingClientRect()
      return { left, right, top, bottom, width: w, height: h }
    }
    const { left, top, width: w, height: h } = el.getBoundingClientRect()
    return {
      add: box(el),
      bar: box(nav),
      tabs: [...nav.querySelectorAll('a')].filter((a) => a.querySelector('.nav-label')).map(box),
      avatar: [...nav.querySelectorAll('button')].filter((b) => b !== el).map(box),
      onTop: el.contains(document.elementFromPoint(left + w / 2, top + h / 2)),
    }
  })
  expect(found.onTop, `nothing covers Add ${where}`).toBe(true)
  expect(found.add.left, `Add is after the tabs ${where}`).toBeGreaterThanOrEqual(Math.max(...found.tabs.map((t) => t.right)))
  expect(found.add.top, `Add is inside the bar ${where}`).toBeGreaterThanOrEqual(found.bar.top)
  expect(found.add.bottom, `Add is inside the bar ${where}`).toBeLessThanOrEqual(found.bar.bottom)
  if (phone) {
    expect([found.add.width, found.add.height], `Add's size ${where}`).toEqual([48, 48])
    expect(width - found.add.right, `Add is at the right end ${where}`).toBe(8)
  } else {
    expect(found.avatar, `the avatar is in the bar ${where}`).toHaveLength(1)
    expect(found.add.right, `Add is before the avatar ${where}`).toBeLessThanOrEqual(found.avatar[0].left)
    expect(found.add.height, `Add's height ${where}`).toBe(44)
    expect(found.add.width, `Add's width ${where}`).toBeGreaterThanOrEqual(44)
  }
}

test('add within reach', async ({ page }, testInfo) => {
  await mockEveryPage(page)
  for (const width of widthsOf(testInfo.project.name)) {
    await at(page, width)
    await openEveryPage(page, EVERY_PAGE[0])
    await addIsInReach(page, width, `at ${width}px`)
    // As far down the page as it goes, the bar and Add stay.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    await addIsInReach(page, width, `at ${width}px, scrolled to the end`)
  }
})

test('add on every page', async ({ page }, testInfo) => {
  test.setTimeout(180_000)
  const phone = testInfo.project.name === 'phone'
  await mockEveryPage(page)
  /** Everything drawn with a coloured or wide shadow of its own: the panels' and the overlays' are black or the ink. */
  const glowing = (): Promise<string[]> =>
    page.evaluate(() =>
      [...document.querySelectorAll('body *')]
        .filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).boxShadow.includes('18px -4px'))
        .map((el) => `${el.getAttribute('aria-label') ?? el.textContent ?? ''}: ${getComputedStyle(el).boxShadow.replace(/rgba\(0, 0, 0, 0\) 0px 0px 0px 0px(, )?/g, '')}`),
    )
  const name = phone ? 'Add entry' : 'Add'
  const isThere = async (where: string) => {
    const add = page.getByRole('button', { name, exact: true })
    await expect(add, `${where}: one Add`).toHaveCount(1)
    await expect(add, where).toBeInViewport({ ratio: 1 })
    await expect(add.locator('svg'), where).toHaveAttribute('data-icon', 'add')
    const box = await add.boundingBox()
    if (!box) throw new Error(`${where}: Add has no place`)
    return box
  }
  for (const p of EVERY_PAGE) {
    await test.step(p.name, async () => {
      await openEveryPage(page, p)
      const place = await isThere(p.name)
      for (const [theme, colour, text] of [['light', 'rgb(169, 221, 188)', 'rgb(15, 35, 26)'], ['dark', 'rgb(147, 205, 169)', 'rgb(17, 25, 21)']] as const) {
        await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
        await expect.poll(glowing, `${p.name}: only Add glows, ${theme}`).toEqual([`${name}: ${colour} 0px 0px 18px -4px`])
        const add = page.getByRole('button', { name, exact: true })
        await expect(add).toHaveCSS('background-color', colour)
        await expect(add).toHaveCSS('color', text)
        expect(contrast(colour, text)).toBeGreaterThanOrEqual(4.5)
        await viewportShot(page, `add-${p.name.replace(/ /g, '-')}-${theme}`)
      }
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
      // From the first paint, before any answer from the server but who this is, and nothing moves when they come.
      let release: () => void = () => undefined
      const held = new Promise<void>((resolve) => (release = resolve))
      const data = (url: URL): boolean => url.pathname.startsWith('/api/v1/') && !url.pathname.endsWith('/auth/me')
      await page.route(data, async (route) => {
        await held
        await route.fallback()
      })
      await page.goto(p.url)
      await expect(avatarButton(page)).toBeVisible()
      expect(await isThere(`${p.name} while it loads`)).toEqual(place)
      release()
      await expect(page.locator('main h1').first()).toBeVisible()
      await page.waitForLoadState('networkidle')
      expect(await isThere(`${p.name} once it has loaded`)).toEqual(place)
      await page.unroute(data)
    })
  }
})

test('add keeps its glow and shows its ring with the keyboard', async ({ page }) => {
  await open(page, '/')
  const add = page.locator('[data-add-entry]').filter({ visible: true })
  await add.focus()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Tab')
  await expect(add).toBeFocused()
  await expect(add).toHaveCSS('outline-style', 'solid')
  expect(await css(add, 'box-shadow')).toBe('rgb(232, 239, 232) 0px 0px 0px 2px, rgb(169, 221, 188) 0px 0px 18px -4px')
})

test('five tabs', async ({ page }, testInfo) => {
  test.setTimeout(90_000)
  await open(page, '/')
  /** The bar's tabs at this width: name, icon, whether anything is cut or wrapped, and the size of each. */
  const tabsOf = (bar: Locator) =>
    bar.evaluate((nav) => ({
      strip: [...nav.querySelectorAll('*')].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== 'visible' && !e.closest('button')).map((e) => e.className),
      tabs: [...nav.querySelectorAll('a')]
        .filter((a) => a.querySelector('.nav-label'))
        .map((a) => {
          const label = a.querySelector('.nav-label')
          if (!label) throw new Error('no label')
          const range = document.createRange()
          range.selectNodeContents(label)
          const text = range.getBoundingClientRect()
          const box = a.getBoundingClientRect()
          const row = nav.getBoundingClientRect()
          return {
            name: label.textContent ?? '',
            icon: a.querySelector('svg')?.getAttribute('data-icon') ?? 'none',
            whole: range.getClientRects().length === 1 && text.left >= box.left - 0.5 && text.right <= box.right + 0.5 && box.left >= row.left && box.right <= row.right,
            top: Math.round(box.top),
            width: Math.round(box.width * 100) / 100,
            height: Math.round(box.height * 100) / 100,
            text: Math.round(text.width * 100) / 100,
          }
        }),
    }))
  const expected = DESTINATIONS.map((d) => ({ name: d.title, icon: d.icon, whole: true }))
  for (const width of widthsOf(testInfo.project.name)) {
    await at(page, width)
    const { bar, other } = barsAt(page, width)
    await expect(bar, `the bar at ${width}px`).toBeVisible()
    await expect(other, `the only bar at ${width}px`).toBeHidden()
    // Home is current here, so the boldest name of each is not always drawn: measure on every page.
    for (const d of DESTINATIONS) {
      await bar.getByRole('link', { name: d.title, exact: true }).click()
      await expect(page.locator('main h1'), `${d.title} opens its page at ${width}px`).toHaveText(d.title)
      expect(new URL(page.url()).pathname).toBe(d.path)
      const found = await tabsOf(bar)
      expect(found.tabs.map(({ name, icon, whole }) => ({ name, icon, whole })), `the tabs at ${width}px on ${d.title}`).toEqual(expected)
      expect(found.strip, `nothing in the bar scrolls sideways at ${width}px`).toEqual([])
      expect(new Set(found.tabs.map((t) => t.top)).size, 'the tabs are on one row').toBe(1)
      for (const t of found.tabs) {
        expect(t.width, `${t.name} is a fingertip wide at ${width}px`).toBeGreaterThanOrEqual(44)
        expect(t.height, `${t.name} is a fingertip tall at ${width}px`).toBeGreaterThanOrEqual(44)
      }
      if (d.path === '/') testInfo.annotations.push({ type: `tabs at ${width}px`, description: JSON.stringify(found.tabs.map((t) => [t.name, t.width, t.height, t.text])) })
    }
    await viewportShot(page, `five-tabs-${width}`)
  }
  if (testInfo.project.name !== 'phone') return
  await at(page, 360)
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
  const large = await tabsOf(tabBar(page))
  testInfo.annotations.push({ type: 'tabs at 360px, text doubled', description: JSON.stringify(large.tabs.map((t) => [t.name, t.width, t.height, t.text])) })
  expect(large.tabs.map(({ name, icon, whole }) => ({ name, icon, whole })), 'with the text doubled').toEqual(expected)
  expect(large.strip, 'and nothing scrolls sideways').toEqual([])
  expect(new Set(large.tabs.map((t) => t.top)).size, 'and still one row').toBe(1)
  expect(large.tabs.filter((t) => t.width < 44 || t.height < 44), 'and every tab a fingertip').toEqual([])
  await addIsInReach(page, 360, 'with the text doubled')
  await viewportShot(page, 'five-tabs-360-large-text')
})

// ─────────────────────────────────────────────────────────────────────────────────────────────

for (const theme of ['light', 'dark'] as const satisfies readonly Theme[]) {
  test(`current page: ${theme}`, async ({ page }, testInfo) => {
    test.setTimeout(90_000)
    const phone = testInfo.project.name === 'phone'
    await mockEveryPage(page)
    await page.goto('/')
    if (theme === 'dark') await switchTheme(page, 'dark')
    const t = TOKENS[theme]
    const bar = phone ? tabBar(page) : topBar(page)
    for (const p of EVERY_PAGE) {
      await openEveryPage(page, p)
      const tab = DESTINATIONS.find((d) => d.title === p.marked)
      const current = bar.locator('a[aria-current="page"]')
      expect(await current.evaluateAll((all) => all.map((e) => e.textContent)), `${p.name}: the current link`).toEqual(tab ? [tab.title] : [])
      await expect(page.locator('a[aria-current="page"]:visible'), `${p.name}: never more than one on screen`).toHaveCount(tab ? 1 : 0)
      await expect(bar.locator('[role="tab"]'), 'the tabs are links').toHaveCount(0)
      for (const d of DESTINATIONS) {
        const link = bar.getByRole('link', { name: d.title, exact: true })
        const on = d.title === p.marked
        const where = `${p.name}: ${d.title}`
        const box = fillOf(link, phone)
        expect(await markOf(box), `${where}: its own box is clear`).toEqual(mark(CLEAR, CLEAR))
        const fill = box.locator('.nav-mark')
        await expect(fill, `${where} ${on ? 'has the fill' : 'has none'}`).toHaveCount(on ? 1 : 0)
        if (on) {
          expect(await markOf(fill), `${where}: the fill and its edge`).toEqual(mark(FILL, EDGE))
          expect(await fill.boundingBox(), `${where}: the fill is all of its box`).toEqual(await box.boundingBox())
        }
        const label = link.locator('.nav-label')
        expect(await css(label, 'font-weight'), `${where} weight`).toBe(on ? '600' : '500')
        expect(await css(label, 'color'), `${where} colour`).toBe(on ? t.onSpine : t.onSpineMuted)
        expect(await css(label, 'text-decoration-line'), `${where} has no underline`).toBe('none')
      }
      const settings = p.marked === 'avatar'
      const avatar = avatarButton(page)
      await expect(avatar, `${p.name}: the avatar ${settings ? 'says' : 'does not say'} it is Settings`).toHaveAccessibleName(settings ? /Settings is the current page/ : /^MS( Mara Santos)?$/)
      const face = phone ? avatar.locator('.rounded-full').last() : avatar
      const seen = await markOf(face)
      if (settings) expect(seen, 'the avatar has the same fill on Settings').toEqual(mark(FILL, EDGE))
      else expect([seen.background, seen.edges], `${p.name}: the avatar is not marked`).not.toEqual([FILL, [EDGE]])
      if (settings && phone) expect(await css(avatar.locator('.spine'), 'background-color'), 'over the spine, as in the bar').toBe(t.spine)
      // Nor does the open menu add one: on Settings the avatar has said it.
      await openAvatarMenu(page)
      await expect(page.locator('a[aria-current="page"]:visible, [role="menuitem"][aria-current]'), `${p.name}: nor with the menu open`).toHaveCount(tab ? 1 : 0)
      await page.keyboard.press('Escape')
      await expect(page.getByRole('menu')).toHaveCount(0)
      await viewportShot(page, `current-${p.name.replace(/ /g, '-')}-${theme}`)
    }
    const fill = whiteOver(t.spine, 0.17)
    const ratio = contrast(t.onSpine, fill)
    testInfo.annotations.push({ type: 'contrast', description: `${t.onSpine} on ${fill}: ${ratio.toFixed(2)}:1` })
    expect(ratio, `the current name on the fill is at least 4.5:1 (${ratio.toFixed(2)})`).toBeGreaterThanOrEqual(4.5)
  })
}

test('current page keeps its mark whatever its filters', async ({ page }, testInfo) => {
  await mockEveryPage(page)
  await addRoutes(page, wishlistRoutes(household))
  const bar = testInfo.project.name === 'phone' ? tabBar(page) : topBar(page)
  for (const [url, name] of [['/?period=year', 'Home'], ['/accounts?tag=42', 'Accounts'], ['/transactions?view=scheduled', 'Activity'], ['/allocations?tab=wishlist', 'Plans'], ['/forecast?days=30', 'Forecast']] as const) {
    await page.goto(url)
    await expect(page.locator('main h1')).toHaveText(name)
    await expect(bar.locator('a[aria-current="page"]')).toHaveText([name])
  }
})

// ─────────────────────────────────────────────────────────────────────────────────────────────

for (const theme of ['light', 'dark'] as const satisfies readonly Theme[]) {
  test(`user menu keeps document colours: ${theme}`, async ({ page }) => {
    await open(page, '/')
    if (theme === 'dark') await switchTheme(page, 'dark')
    await openAvatarMenu(page)
    const settings = page.getByRole('menuitem', { name: 'Settings', exact: true })
    await expect(settings).toBeVisible()
    const panel = page.getByTestId('menu-panel')
    const name = panel.getByText(`${household.user.first_name} ${household.user.last_name}`, { exact: true })
    const t = TOKENS[theme]
    // The resolved document tokens on <html>, which the panel must match (and which the doc's table gives as `t`).
    const root = await page.evaluate(() => {
      const s = getComputedStyle(document.documentElement)
      const rgb = (n: string): string => `rgb(${s.getPropertyValue(n).trim().split(/\s+/).join(', ')})`
      return { surface: rgb('--surface'), ink: rgb('--ink') }
    })
    expect(root, `the resolved ${theme} surface and ink tokens`).toEqual({ surface: t.surface, ink: t.ink })
    expect(await css(panel, 'background-color'), `the panel is ${theme} surface`).toBe(root.surface)
    expect(await css(name, 'color'), `the panel's text is ${theme} ink`).toBe(root.ink)
    expect.soft(await css(settings, 'color'), `a menu item is ${theme} body`).toBe(t.body)
    expect.soft(await css(panel.getByText(household.user.email, { exact: true }), 'color'), `the email is ${theme} muted`).toBe(t.muted)
    expect.soft(await css(panel, 'border-top-color'), `the panel border is ${theme} line`).toBe(t.line)
    await viewportShot(page, `user-menu-${theme}`)
  })
}

// ─────────────────────────────────────────────────────────────────────────────────────────────

for (const d of DESTINATIONS) {
  test(`nav label equals page title: ${d.title}`, async ({ page }, testInfo) => {
    await open(page, d.path)
    const desktop = testInfo.project.name === 'desktop'
    const link = (desktop ? topBar(page) : tabBar(page)).getByRole('link', { name: d.title, exact: true })
    await expect(link).toBeVisible()
    await expect(link).toHaveAttribute('href', d.path)
    const label = ((await link.textContent()) ?? '').trim()
    const h1 = page.locator('main h1')
    expect(await h1.count(), 'one page title').toBe(1)
    const title = ((await h1.textContent()) ?? '').trim()
    expect(title, `the ${d.path} page title`).toBe(d.title)
    expect(label, `the ${desktop ? 'top bar' : 'tab bar'} label for ${d.path} is the page title`).toBe(title)
    await viewportShot(page, `label-${d.title.toLowerCase()}`)
  })
}

// ─────────────────────────────────────────────────────────────────────────────────────────────

test('tab bar labels fit on one line', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'the tab bar is phone only')
  await open(page, '/')
  const bar = tabBar(page)
  await expect(bar).toBeVisible()
  const labels = bar.locator('a > .nav-label')
  const measured = await labels.evaluateAll((all) =>
    all.map((e) => {
      const range = document.createRange()
      range.selectNodeContents(e)
      return {
        text: (e.textContent ?? '').trim(),
        y: e.getBoundingClientRect().y,
        lines: range.getClientRects().length,
        overflow: e.scrollWidth > e.clientWidth || (e.parentElement !== null && e.parentElement.scrollWidth > e.parentElement.clientWidth),
      }
    }),
  )
  expect.soft(measured.map((m) => m.text), 'the five labels').toEqual(DESTINATIONS.map((d) => d.title))
  expect(measured.map((m) => `${m.text}: ${m.y}`), 'the labels share one y').toEqual(measured.map((m) => `${m.text}: ${measured[0].y}`))
  expect(measured.filter((m) => m.overflow).map((m) => m.text), 'labels (or their tabs) wider than their box').toEqual([])
  expect(measured.map((m) => `${m.text}: ${m.lines}`), 'each label is one line of text').toEqual(measured.map((m) => `${m.text}: 1`))
  const height = (await bar.boundingBox())?.height ?? 0
  expect(Math.abs(height - BASE_TAB_BAR_HEIGHT), `the bar is ${height}px, the base was ${BASE_TAB_BAR_HEIGHT}px`).toBeLessThanOrEqual(2)
  await viewportShot(page, 'tab-bar')
})

// ─────────────────────────────────────────────────────────────────────────────────────────────

test('wordmark is in the text face', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'the wordmark is hidden below the md breakpoint')
  await open(page, '/')
  const wordmark = topBar(page).getByText('Tally & Trace', { exact: true })
  await expect(wordmark).toBeVisible()
  expect(await css(wordmark, 'font-family'), 'the wordmark is IBM Plex Sans').toMatch(/^"IBM Plex Sans"/)
  expect(await css(wordmark, 'font-weight'), 'the wordmark is 600').toBe('600')
  expect(await css(wordmark, 'font-style'), 'the wordmark is upright').toBe('normal')
  await viewportShot(page, 'wordmark')
})

// ─────────────────────────────────────────────────────────────────────────────────────────────

test('spine is a component class, not a selector shim', async ({ page }) => {
  await open(page, '/')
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
  const selectors = rules.flatMap((r) => norm(r.selector).split(','))
  expect(selectors.filter((s) => s.includes('nav.safe-area-top .bg-surface')), 'rules keyed on nav.safe-area-top .bg-surface').toEqual([])
  expect(selectors.filter((s) => s.includes('button[aria-current=page]')), "rules keyed on button[aria-current='page']").toEqual([])
  // The spine rule: the class sets the background and re-points the text and rule tokens.
  const spine = rules.filter((r) => norm(r.selector) === '.spine').map((r) => r.css).join(' ')
  for (const decl of ['background-color: rgb(var(--spine))', '--ink: var(--on-spine)', '--body: var(--on-spine)', '--muted: var(--on-spine-muted)', '--line: var(--on-spine-muted)']) {
    expect(spine, `the .spine rule sets ${decl}`).toContain(decl)
  }
  for (const bar of [topBar(page), tabBar(page)]) await expect(bar, 'each bar carries the spine class').toHaveClass(/(^| )spine( |$)/)
  for (const file of ['src/components/Navigation.tsx', 'src/components/BottomNav.tsx']) {
    const source = read(file)
    expect(source.match(/<nav className="[^"]*"/)?.[0] ?? '', `${file} puts the spine class on the nav`).toMatch(/\bspine\b/)
    expect(source, `${file} has no raw colour`).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/)
  }
  // The top bar is position: fixed, so a viewport screenshot.
  await viewportShot(page, 'spine-class')
})

// ─────────────────────────────────────────────────────────────────────────────────────────────

/** The words that are no page's name any more. */
const OLD_NAMES = /\b(Dashboard|Transactions|Allocations?)\b/
/** Where they still stand, as the whole line: what an account, a tag or a household holds, and Household's own tabs. */
const STAY: Readonly<Record<string, readonly string[]>> = {
  Accounts: ['Transactions'],
  'one account': ['Transactions'],
  Household: ['Dashboard', 'Transactions'],
  'a tag': ['Transactions'],
}
const oldNamesOn = async (page: Page): Promise<string[]> => (await page.locator('body').innerText()).split('\n').map((l) => l.trim()).filter((l) => OLD_NAMES.test(l))

const firstRun: HouseholdData = { ...household, user: { ...household.user, onboarding_completed: false } }

test('no old page names', async ({ page }, testInfo) => {
  test.setTimeout(120_000)
  await mockEveryPage(page)
  for (const width of testInfo.project.name === 'phone' ? [360] : [1440]) {
    await at(page, width)
    for (const p of EVERY_PAGE) {
      await openEveryPage(page, p)
      expect([...new Set(await oldNamesOn(page))].filter((l) => !(STAY[p.name] ?? []).includes(l)), p.name).toEqual([])
      expect(await page.title(), `${p.name}: the window's title`).not.toMatch(OLD_NAMES)
    }
    await openAvatarMenu(page)
    expect(await oldNamesOn(page), 'the avatar menu').toEqual([])
    await page.keyboard.press('Escape')
  }
  // The words that stay are still there.
  await openEveryPage(page, EVERY_PAGE.find((p) => p.name === 'one account') as EveryPage)
  await expect(page.getByRole('heading', { level: 2, name: 'Transactions', exact: true })).toBeVisible()
  await openEveryPage(page, EVERY_PAGE.find((p) => p.name === 'Household') as EveryPage)
  for (const name of ['Dashboard', 'Transactions']) await expect(page.locator('main').getByRole('button', { name, exact: true }).or(page.locator('main').getByRole('tab', { name, exact: true }))).toBeVisible()
  // The tour, over the pages it opens.
  await mockHousehold(page, firstRun)
  await page.goto('/')
  const bubble = page.locator('[data-onboarding-overlay]').getByRole('dialog')
  for (let step = 1; step <= 8; step += 1) {
    await expect(bubble.getByText(`Step ${step} of 8`, { exact: true })).toBeVisible()
    await page.waitForLoadState('networkidle')
    const at = (await page.locator('main h1').innerText()).trim()
    expect((await oldNamesOn(page)).filter((l) => !(STAY[at] ?? []).includes(l)), `tour step ${step}, over ${at}`).toEqual([])
    if (step === 1) await expect(bubble.getByRole('heading', { name: 'Welcome to Home' })).toBeVisible()
    if (step < 8) await bubble.getByRole('button', { name: 'Next', exact: true }).click()
  }
})

test('sentences name the pages as they are now', async ({ page }) => {
  // The third, for a payment linked twice, is in mark-paid-pay-from.spec.ts, whose fixture has one.
  const dialog = async (name: string): Promise<Locator> => {
    const d = DIALOGS.find((c) => c.name === name)
    if (!d) throw new Error(`no dialog ${name}`)
    await d.ready(page)
    return openCase(page, d)
  }
  await expect((await dialog('payable detail')).getByTestId('payable-edit-hint')).toHaveText('Edit recurring entries in Plans and transactions on the Activity page.')
  await page.goto('about:blank')
  const form = await dialog('recurring entry form')
  await chooseAccount(form, 'account_id', 'BPI Payroll')
  await expect(form.getByText('A subscription is listed under Subscriptions on Activity; anything else, such as rent, stays in Due and overdue.')).toBeVisible()
})

// ─────────────────────────────────────────────────────────────────────────────────────────────

/** Every address from before the names changed: where it ends up, and what shows its choices were read. */
const pressedButton = (name: string) => (page: Page): Promise<void> => expect(page.locator('main').getByRole('button', { name, exact: true }).first()).toHaveAttribute('aria-pressed', 'true')
const OLD_ADDRESSES: readonly { url: string; ends: string; title: string; state?: (page: Page) => Promise<void> }[] = [
  { url: '/?period=year', ends: '/?period=year', title: 'Home', state: pressedButton('year') },
  { url: '/accounts?tag=42', ends: '/accounts?tag=42', title: 'Accounts', state: (p) => expect(p.locator('main select').first()).toHaveValue('42') },
  { url: '/transactions?q=Mercury', ends: '/transactions?q=Mercury', title: 'Activity', state: (p) => expect(p.getByTestId('transactions-search')).toHaveValue('Mercury') },
  { url: '/transactions?view=scheduled', ends: '/transactions?view=scheduled', title: 'Activity', state: pressedButton('Scheduled') },
  { url: '/allocations?tab=recurring', ends: '/allocations?tab=recurring', title: 'Plans', state: pressedButton('Recurring') },
  { url: '/allocations?tab=budgets', ends: '/allocations?tab=budgets', title: 'Plans', state: pressedButton('Budgets') },
  { url: '/forecast?days=30', ends: '/forecast?days=30', title: 'Forecast', state: pressedButton('30 days') },
  { url: '/wishlist', ends: '/allocations?tab=wishlist', title: 'Plans', state: pressedButton('Wishlist') },
  { url: '/household', ends: '/accounts/household', title: 'Your household' },
]

test('old addresses', async ({ page }) => {
  test.setTimeout(120_000)
  await mockEveryPage(page)
  await addRoutes(page, wishlistRoutes(household))
  const address = (): string => {
    const u = new URL(page.url())
    return u.pathname + u.search
  }
  const arrived = async (a: (typeof OLD_ADDRESSES)[number], how: string) => {
    await expect(page.locator('main h1'), `${a.url} ${how}`).toHaveText(a.title)
    await expect.poll(address, `${a.url} ${how}`).toBe(a.ends)
    await a.state?.(page)
  }
  for (const a of OLD_ADDRESSES) {
    await test.step(a.url, async () => {
      await page.goto(a.url)
      await arrived(a, 'on a first load')
      // From another page, inside the app, and back.
      await page.goto('/settings')
      await expect(page.locator('main h1')).toHaveText('Settings')
      await page.evaluate((to) => {
        window.history.pushState({}, '', to)
        window.dispatchEvent(new PopStateEvent('popstate'))
      }, a.url)
      await arrived(a, 'inside the app')
      await page.goBack()
      await expect(page.locator('main h1'), 'Back leaves it').toHaveText('Settings')
    })
  }
  // One entry's form over Activity, which goes back to Home when it closes.
  const row = household.transactions.find((t) => t.view === 'full')
  if (!row) throw new Error('no full row in the household fixture')
  await addRoutes(page, [apiRoute('GET', `/transactions/${row.id}`, row)])
  await page.goto(`/transactions?edit=${row.id}&from=dashboard`)
  const form = page.locator('form').filter({ has: page.locator('#transaction-amount') })
  await expect(form).toBeVisible()
  await expect(page.locator('main h1')).toHaveText('Activity')
  await page.getByRole('button', { name: /^(Close|Cancel)/ }).last().click()
  await expect(page.locator('main h1')).toHaveText('Home')
})

// ─────────────────────────────────────────────────────────────────────────────────────────────

const items = (page: Page): Locator => page.getByRole('menuitem')

test('avatar menu on every page', async ({ page }, testInfo) => {
  test.setTimeout(180_000)
  const phone = testInfo.project.name === 'phone'
  await mockEveryPage(page)
  /** The one avatar is where this width has it, opens by keyboard and gives focus back. */
  const works = async (where: string) => {
    const avatar = avatarButton(page)
    await expect(avatar, `${where}: one avatar`).toHaveCount(1)
    await expect(avatar, where).toBeInViewport({ ratio: 1 })
    await expect(page.getByTestId('page-avatar'), where).toHaveCount(phone ? 1 : 0)
    expect(phone ? await underAvatar(page) : [], `${where}: nothing under the avatar`).toEqual([])
    await avatar.focus()
    await page.keyboard.press('Enter')
    await expect(items(page), where).toHaveText(['Settings', 'Dark theme', 'Sign out'])
    await expect(items(page).first(), where).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu'), where).toHaveCount(0)
    await expect(avatar, `${where}: focus comes back`).toBeFocused()
  }
  for (const p of EVERY_PAGE) {
    await test.step(p.name, async () => {
      await openEveryPage(page, p)
      await works(p.name)
      const feed = (url: URL): boolean => url.pathname.endsWith(`/api/v1${p.feed}`)
      let release: () => void = () => undefined
      const held = new Promise<void>((resolve) => (release = resolve))
      await page.route(feed, async (route) => {
        await held
        await route.abort()
      })
      await page.goto(p.url)
      await expect(avatarButton(page)).toBeVisible()
      await works(`${p.name} while it loads`)
      release()
      await page.waitForLoadState('networkidle')
      await works(`${p.name} when it has failed`)
      await page.unroute(feed)
    })
  }
  // The page's own code, slow and then refused.
  let refuse: () => void = () => undefined
  const slow = new Promise<void>((resolve) => (refuse = resolve))
  await page.route('**/assets/Forecast-*.js', async (route) => {
    await slow
    await route.abort()
  })
  await page.goto('/forecast')
  await expect(page.locator('main').getByTestId('spinner')).toBeVisible()
  await works("a page whose code hasn't come")
  refuse()
  await expect(page.getByTestId('page-unavailable')).toBeVisible()
  await works("a page whose code can't be fetched")
  await viewportShot(page, 'avatar-page-unavailable')
})

test('avatar menu opens Settings and keeps the theme', async ({ page }) => {
  await mockEveryPage(page)
  await page.goto('/')
  await avatarButton(page).focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await expect(page.locator('main h1')).toHaveText('Settings')
  for (const [to, back] of [['dark', 'Light theme'], ['light', 'Dark theme']] as const) {
    await switchTheme(page, to)
    await expect(avatarButton(page), 'the menu gives focus back').toBeFocused()
    await page.reload()
    await expect(page.locator('html'), 'kept after a reload').toHaveAttribute('data-theme', to)
    await openAvatarMenu(page)
    await expect(items(page).nth(1), 'and the item offers the other one').toHaveText(back)
    await page.keyboard.press('Escape')
  }
})

// ─────────────────────────────────────────────────────────────────────────────────────────────

test('phone frame', async ({ page }, testInfo) => {
  test.setTimeout(180_000)
  await mockEveryPage(page)
  await page.route('**/api/v1/transactions/*', (route) => (route.request().method() === 'PUT' ? route.fulfill({ status: 422, json: { detail: 'Made-up refusal' } }) : route.fallback()))
  await slowReplies(page)
  const strip = page.locator('[data-status-strip]')
  const cdp = await page.context().newCDPSession(page)
  const insets = (top: number, bottom: number) => cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top, bottom, left: 0, right: 0 } })
  const box = async (el: Locator) => {
    const b = await el.boundingBox()
    if (!b) throw new Error('not drawn')
    return b
  }
  for (const width of widthsOf(testInfo.project.name)) {
    await at(page, width)
    const phone = width < 768
    const height = page.viewportSize()?.height ?? 0
    for (const p of EVERY_PAGE) {
      const where = `${p.name} at ${width}px`
      await insets(0, 0)
      await openEveryPage(page, p)
      if (!phone) {
        await expect(tabBar(page), where).toBeHidden()
        await expect(strip, where).toBeHidden()
        expect((await box(topBar(page))).height, where).toBe(64)
        expect(await css(page.locator('main'), 'padding-top'), `${where}: 16px of air under the band`).toBe('80px')
        continue
      }
      await expect(topBar(page), `${where}: no top band`).toBeHidden()
      expect(await strip.evaluate((e) => e.getBoundingClientRect().height), `${where}: no strip in a browser tab`).toBe(0)
      expect(await underAvatar(page), `${where}: nothing under the avatar`).toEqual([])
      const avatar = await box(avatarButton(page))
      // From 640px Home's filters share the title's row and are a little taller than it.
      const first = await box(page.locator('main h1, main .top-line').first())
      expect(Math.abs(avatar.y + avatar.height / 2 - (first.y + first.height / 2)), `${where}: the avatar is on the page's first line`).toBeLessThanOrEqual(width < 640 ? 1 : 4)
      const bar = await box(tabBar(page))
      expect(Math.abs(bar.height - BASE_TAB_BAR_HEIGHT), `${where}: the bar is ${bar.height}px, the base was ${BASE_TAB_BAR_HEIGHT}px`).toBeLessThanOrEqual(2)

      // Installed on a phone with a notch and a home indicator.
      await insets(47, 34)
      await expect.poll(() => strip.evaluate((e) => e.getBoundingClientRect().height), `${where}: the strip is as tall as the inset`).toBe(47)
      expect((await box(strip)).y).toBe(0)
      expect((await box(strip)).width).toBe(width)
      expect(await css(strip, 'background-color'), `${where}: and dark green`).toBe(TOKENS.light.spine)
      expect((await box(avatarButton(page))).y, `${where}: the avatar moves down with the page`).toBe(avatar.y + 47)
      expect((await box(page.locator('main h1, main .top-line').first())).y).toBe(first.y + 47)
      expect((await box(tabBar(page))).height, `${where}: the bar grows by the bottom inset`).toBe(bar.height + 34)
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
      const end = await page.locator('[data-route-root]').evaluate((e) => e.getBoundingClientRect().bottom)
      expect(end, `${where}: the end of the page is above the bar`).toBeLessThanOrEqual(height - bar.height - 34)
    }

    if (phone) {
      // Accounts is several screens long on a phone.
      await insets(0, 0)
      await openEveryPage(page, EVERY_PAGE[1] as EveryPage)
      const { y } = await box(avatarButton(page))
      await page.evaluate(() => window.scrollTo({ top: 300, behavior: 'instant' }))
      expect(await page.evaluate(() => window.scrollY), `Accounts scrolls at ${width}px`).toBe(300)
      expect((await box(avatarButton(page))).y, `the avatar scrolls with the page at ${width}px`).toBe(y - 300)
      await expect(avatarButton(page)).not.toBeInViewport()
    }

    // A toast, and a dialog's own buttons, at the same insets.
    if (phone) await insets(47, 34)
    await openEveryPage(page, EVERY_PAGE[2] as EveryPage)
    await page.locator('article[data-transaction-id]').filter({ hasText: 'Mercury Drug' }).first().click()
    await page.getByRole('button', { name: 'Edit transaction', exact: true }).click()
    const amount = page.locator('#transaction-amount')
    await amount.fill('1000')
    const save = page.getByRole('button', { name: 'Save changes', exact: true })
    await save.scrollIntoViewIfNeeded()
    expect(
      await save.evaluate((e) => {
        const r = e.getBoundingClientRect()
        return [r.top + 2, r.top + r.height / 2, r.bottom - 2].map((y) => e.contains(document.elementFromPoint(r.left + r.width / 2, y)))
      }),
      `the form's Save is not under a bar at ${width}px`,
    ).toEqual([true, true, true])
    await save.click()
    const toast = page.locator('[data-testid="save-toast"][data-state="failed"]')
    await expect(toast).toBeVisible()
    const t = await box(toast)
    if (phone) {
      expect(t.y + t.height, `a toast clears the bar at ${width}px`).toBeLessThanOrEqual((await box(tabBar(page))).y - 8)
      expect(Math.round(t.width), 'and is as wide as the phone allows').toBe(width - 32)
    } else {
      expect(t.y + t.height, 'a toast sits in the corner').toBe(height - 24)
      expect(t.width).toBe(384)
    }
    await viewportShot(page, `frame-${width}`)
    await page.evaluate(() => localStorage.clear())
  }
})

test('crossing 768px moves the one avatar', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'one run is enough: the width changes inside it')
  await open(page, '/')
  for (const [width, phone] of [[767, true], [768, false], [767, true]] as const) {
    await at(page, width)
    await expect(avatarButton(page)).toHaveCount(1)
    await expect(page.getByTestId('page-avatar')).toHaveCount(phone ? 1 : 0)
    await openAvatarMenu(page)
    await page.keyboard.press('Escape')
    await expect(avatarButton(page)).toBeFocused()
  }
  // With the menu open: it closes and nothing stays switched off behind it.
  await openAvatarMenu(page)
  await at(page, 768)
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(page.locator('[inert]')).toHaveCount(0)
  await openAvatarMenu(page)
})

// ─── STU-1007: an upright tablet ───

/** The boxes of the top bar at 1024px as they were before STU-1007, as [left, top, width, height]. A mouse and touch differ only in the wordmark. */
const BAR_AT_1024 = {
  tabs: [[190, 10, 96, 44], [288, 10, 117, 44], [407, 10, 106, 44], [515, 10, 94, 44], [611, 10, 115, 44]],
  add: [817, 10, 85, 44],
  avatar: [926, 10, 74, 44],
}
const WORDMARK_AT_1024 = { touch: [24, 10, 142, 44], mouse: [24, 18, 142, 28] }

const boxOf = async (el: Locator): Promise<[number, number, number, number]> => {
  const b = await el.boundingBox()
  if (!b) throw new Error('not drawn')
  return [b.x, b.y, b.width, b.height]
}

/** The top bar's tabs, the strip around them, Add and the account button. */
function partsOf(page: Page) {
  const bar = topBar(page)
  const tabs = DESTINATIONS.map((d) => bar.getByRole('link', { name: d.title, exact: true }))
  return { tabs, strip: tabs[0].locator('..'), add: bar.getByRole('button', { name: 'Add', exact: true }), avatar: avatarButton(page) }
}

/** Whether the tab lies inside the strip, side to side. Half a pixel is layout rounding. */
async function isWithin(tab: Locator, strip: Locator): Promise<boolean> {
  const [[x, , width], [left, , room]] = [await boxOf(tab), await boxOf(strip)]
  return x >= left - 0.5 && x + width <= left + room + 0.5
}

/** Moves the strip towards its first tab as a reader would: a swipe along it, or the wheel turned sideways over it. */
async function dragStripToStart(page: Page, strip: Locator, touch: boolean): Promise<void> {
  const [left, top, width, height] = await boxOf(strip)
  const [x, y] = [left + width / 2, top + height / 2]
  const distance = await strip.evaluate((e) => e.scrollWidth)
  if (!touch) {
    await page.mouse.move(x, y)
    await page.mouse.wheel(-distance, 0)
    return
  }
  const cdp = await page.context().newCDPSession(page)
  // A finger cannot travel further than the strip is wide, so it swipes again until the whole length is covered.
  const [from, reach, steps] = [left + 4, width - 8, 8]
  for (let gone = 0; gone < distance; gone += reach) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from, y }] })
    for (let i = 1; i <= steps; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from + (reach * i) / steps, y }] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
}

/** The tab lies inside the strip and stops short of Add. Half a pixel is layout rounding. */
async function expectWhole(page: Page, i: number, where: string): Promise<void> {
  const { tabs, strip, add } = partsOf(page)
  const [[x, , width], [left, , room], [addLeft]] = [await boxOf(tabs[i]), await boxOf(strip), await boxOf(add)]
  expect(x, `${where}: starts inside the strip`).toBeGreaterThanOrEqual(left - 0.5)
  expect(x + width, `${where}: ends inside the strip`).toBeLessThanOrEqual(left + room + 0.5)
  expect(x + width, `${where}: does not touch Add`).toBeLessThan(addLeft)
}

for (const touch of [true, false]) {
  test.describe(touch ? 'on a tablet with touch' : 'on a tablet-wide window with a mouse', () => {
    test.use({ hasTouch: touch })
    // The phone project stops short of 768px: these set their own widths and pointer.
    test.skip(({ viewport }) => (viewport?.width ?? 0) < 768, 'the top bar starts at 768px')

    for (const width of [768, 820, 834, 1023]) {
      test(`every tab is whole at ${width}px`, async ({ page }) => {
        await at(page, width)
        await open(page, '/')
        const { tabs, strip, add, avatar } = partsOf(page)
        for (const current of DESTINATIONS) {
          await topBar(page).getByRole('link', { name: current.title, exact: true }).click()
          await expect(page.locator('main h1')).toHaveText(current.title)
          await expect(topBar(page).locator('[aria-current="page"]')).toHaveText(current.title)
          expect(await strip.evaluate((e) => e.scrollLeft), `the strip has nothing to scroll on ${current.title}`).toBe(0)
          for (const [i, d] of DESTINATIONS.entries()) {
            await expectWhole(page, i, `${d.title} on ${current.title}`)
            await expect(tabs[i].locator('.nav-label')).toHaveText(d.title)
            await expect(tabs[i].locator('.nav-label')).toBeVisible()
          }
          await expect(add).toHaveText('Add')
          if (!touch) continue
          for (const [name, el] of [...DESTINATIONS.map((d, i) => [d.title, tabs[i]] as const), ['Add', add] as const, ['the account button', avatar] as const]) {
            const [, , w, h] = await boxOf(el)
            expect(Math.min(w, h), `${name} is a fingertip on ${current.title}`).toBeGreaterThanOrEqual(44)
          }
        }
        if (width === 768) await viewportShot(page, `tablet-${touch ? 'touch' : 'mouse'}`)
      })
    }

    for (const what of ['a long name', '200% text'] as const) {
      test(`tabs in reach with ${what}`, async ({ page }) => {
        await at(page, 768)
        if (what === '200% text') {
          await page.addInitScript(() =>
            document.addEventListener('DOMContentLoaded', () => {
              const style = document.createElement('style')
              style.textContent = 'html { font-size: 200% !important; }'
              document.head.append(style)
            }),
          )
        }
        const data = what === 'a long name' ? { ...household, user: { ...household.user, first_name: 'Maria Cristina Alejandra', last_name: 'Santos-Villanueva de los Reyes' } } : household
        await mockHousehold(page, data)
        await page.goto('/forecast')
        await expect(page.locator('main h1')).toHaveText('Forecast')
        await page.waitForLoadState('networkidle')
        await page.evaluate(() => document.fonts.ready)
        const { strip } = partsOf(page)
        await expect.poll(() => isWithin(partsOf(page).tabs[4], strip), { message: 'Forecast is in view before any scrolling' }).toBe(true)
        await expectWhole(page, 4, 'Forecast opened directly')
        await viewportShot(page, `tablet-${what === '200% text' ? 'large-text' : 'long-name'}-${touch ? 'touch' : 'mouse'}`)
        const overflows = await strip.evaluate((e) => e.scrollWidth > e.clientWidth)
        expect(overflows, 'only the doubled text leaves the tabs no room').toBe(what === '200% text')
        if (overflows) {
          // By hand: a click would scroll its target into view by itself, even in a strip a reader cannot move.
          await dragStripToStart(page, strip, touch)
          await expect.poll(() => isWithin(partsOf(page).tabs[0], strip), { message: 'Home is in view after scrolling by hand' }).toBe(true)
          await expectWhole(page, 0, 'Home, scrolled to by hand')
          const left = await strip.evaluate((e) => e.scrollLeft)
          await page.waitForTimeout(500)
          expect(await strip.evaluate((e) => e.scrollLeft), 'the strip stays where the reader left it').toBe(left)
          await topBar(page).getByRole('link', { name: 'Home', exact: true }).click()
          await expect(page.locator('main h1')).toHaveText('Home')
        } else {
          for (const [i, d] of DESTINATIONS.entries()) await expectWhole(page, i, `${d.title}, with nothing to scroll`)
        }
        for (const [i, d] of DESTINATIONS.entries()) {
          await topBar(page).getByRole('link', { name: d.title, exact: true }).click()
          await expect(page.locator('main h1')).toHaveText(d.title)
          await expectWhole(page, i, `${d.title}, current`)
        }
      })
    }

    test('the bar is as before at 1024px', async ({ page }) => {
      await at(page, 1024)
      await open(page, '/')
      const { tabs, add, avatar } = partsOf(page)
      const near = async (el: Locator, was: number[], name: string) => {
        const now = await boxOf(el)
        for (const [i, v] of now.entries()) expect(Math.abs(v - was[i]), `${name}: ${now.join(', ')} was ${was.join(', ')}`).toBeLessThanOrEqual(1)
      }
      await near(topBar(page).getByRole('link', { name: /Tally & Trace/ }), WORDMARK_AT_1024[touch ? 'touch' : 'mouse'], 'the wordmark')
      for (const [i, d] of DESTINATIONS.entries()) await near(tabs[i], BAR_AT_1024.tabs[i], d.title)
      await near(add, BAR_AT_1024.add, 'Add')
      await near(avatar, BAR_AT_1024.avatar, 'the account button')
    })
  })
}

// ─── AC17 ───

test('tour points at the bar', async ({ page }, testInfo) => {
  test.setTimeout(90_000)
  const phone = testInfo.project.name === 'phone'
  await mockHousehold(page, firstRun)
  await page.goto('/')
  const overlay = page.locator('[data-onboarding-overlay]')
  const bubble = overlay.getByRole('dialog')
  const bar = phone ? tabBar(page) : topBar(page)
  /** What each step is about, and for the first four the tab it names. */
  const steps: readonly (readonly [string, string | null])[] = [
    ['Welcome to Home', 'Home'],
    ['Manage your accounts', 'Accounts'],
    ['Record transactions', 'Activity'],
    ['Set financial goals', 'Plans'],
    ['Current liquidity', null],
    ['Budget envelope status', null],
    ['Upcoming planned expenses', null],
    ['Spending breakdown', null],
  ]
  for (const [i, [title, tab]] of steps.entries()) {
    await expect(bubble.getByText(`Step ${i + 1} of 8`, { exact: true })).toBeVisible()
    await expect(bubble.getByRole('heading', { name: title, exact: true })).toBeVisible()
    const highlight = overlay.locator('[data-onboarding-highlight]')
    await expect(highlight, `step ${i + 1} points at something`).toBeVisible()
    if (tab) {
      const link = bar.getByRole('link', { name: tab, exact: true, includeHidden: true })
      const gap = async (): Promise<number[]> => {
        const [a, b] = [await highlight.boundingBox(), await link.boundingBox()]
        if (!a || !b) return []
        return [b.x - a.x, b.y - a.y, a.x + a.width - (b.x + b.width), a.y + a.height - (b.y + b.height)].map(Math.round)
      }
      // 12px round the tab, on every side.
      await expect.poll(gap, `step ${i + 1} points at ${tab}`).toEqual([12, 12, 12, 12])
      await expect(link, 'which is the current page').toHaveAttribute('aria-current', 'page')
      await viewportShot(page, `tour-${i + 1}`)
    }
    if (i < 7) await bubble.getByRole('button', { name: 'Next', exact: true }).click()
  }
})

// ─── AC18 ───

test('the documents describe the bar', () => {
  test.skip(test.info().project.name !== 'desktop', 'reads files, no page')
  const doc = read('../docs/design-system.md').replace(/\s+/g, ' ')
  for (const said of [
    '### The bar (the spine)',
    'Home, Accounts, Activity, Plans, Forecast',
    'From 768px it is a band across the top',
    'Below 768px it is a band across the bottom',
    '**Add** (`AddButton`) opens the form for a new entry over any page',
    'a 48 by 48px plus named "Add entry"',
    'That is Add in the bar, which has `--shadow-glow`',
    "Add's icon is `add`, a plus",
    'white at 17%',
    'white at 28%',
    'weight 600',
    'The avatar menu',
    "at the end of the page's title line",
    'as tall as the top inset',
  ]) expect.soft(doc, `design-system.md says "${said}"`).toContain(said)
  for (const gone of ['on-spine underline', 'Top bar (the spine)', 'theme button', 'theme toggle', 'plan 3.2', 'kept for Add']) expect.soft(doc, `design-system.md no longer says "${gone}"`).not.toContain(gone)
  const rules = read('../docs/interaction-principles.md')
  expect(rules).not.toMatch(/active-page underline|top bar's underline/)
  const reach = rules.split('## Where the app stands')[1].split('\n').find((line) => line.startsWith('| 8 |'))!
  expect(reach.split('|')[2], 'Add is among what already complies').toContain('Add is in the bar on every page: at the top from 768px, and by the thumb on a phone, where it is 48 by 48 px')
  expect(reach.split('|')[3], 'and not among what is to change').not.toMatch(/\bAdd\b/)
})
