import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { IPHONE_FOLDER, iphonePalette, renderOutputs, WEB_STYLESHEET } from './render'
import { colours } from './tokens'

const REPO = fileURLToPath(new URL('../../../../', import.meta.url))
const read = (path: string): string => readFileSync(join(REPO, path), 'utf8')

const filesUnder = (folder: string): string[] =>
  readdirSync(join(REPO, folder), { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(REPO, join(entry.parentPath, entry.name)))

interface Colorset {
  colors: { appearances?: { appearance: string; value: string }[]; color: { components: Record<'red' | 'green' | 'blue' | 'alpha', string> } }[]
}
/** A committed colour's light and dark values, as `#RRGGBB`. */
const colorsetOf = (name: string): { light: string; dark: string } => {
  const { colors } = JSON.parse(read(`${IPHONE_FOLDER}/Colors.xcassets/${name}.colorset/Contents.json`)) as Colorset
  const hex = (entry: Colorset['colors'][number] | undefined): string => {
    if (!entry) return 'missing'
    const { red, green, blue, alpha } = entry.color.components
    return alpha === '1.000' ? `#${[red, green, blue].map((c) => c.replace('0x', '')).join('')}` : `alpha ${alpha}`
  }
  const isDark = (entry: Colorset['colors'][number]): boolean =>
    entry.appearances?.some((a) => a.appearance === 'luminosity' && a.value === 'dark') ?? false
  return { light: hex(colors.find((c) => !c.appearances)), dark: hex(colors.find(isDark)) }
}

describe('generated outputs match the shared tokens', () => {
  const outputs = renderOutputs()

  it('every committed file is what the script writes', () => {
    for (const [path, content] of outputs) {
      expect(existsSync(join(REPO, path)), `${path} exists`).toBe(true)
      expect(read(path), `${path} differs from a fresh run: edit tokens.ts and run the script`).toBe(content)
    }
  })

  it('the iPhone folder holds nothing else', () => {
    expect(filesUnder(IPHONE_FOLDER).sort()).toEqual([...outputs.keys()].filter((path) => path !== WEB_STYLESHEET).sort())
  })

  it('both outputs say not to edit them', () => {
    expect(read(WEB_STYLESHEET).split('\n')[0]).toContain('Do not edit')
    expect(read(`${IPHONE_FOLDER}/README.md`)).toContain('Do not edit')
  })

  it('the web has both themes, and the same dark values without JavaScript', () => {
    const css = read(WEB_STYLESHEET)
    const declarations = (opening: string): string[] => {
      const start = css.indexOf(`${opening} {`)
      expect(start, `the ${opening} block`).toBeGreaterThan(-1)
      return css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start)).split('\n').map((line) => line.trim()).filter(Boolean)
    }
    const dark = declarations(":root[data-theme='dark']")
    expect(dark.length).toBeGreaterThan(Object.keys(colours).length)
    expect(declarations(':root:not([data-theme])')).toEqual(dark)
    expect(declarations('\n:root')).toContain('--surface: 250 252 249; /* #FAFCF9 */')
    expect(dark).toContain('--surface: 26 38 31; /* #1A261F */')
  })

  it('every iPhone colour has a light and a dark value, its own where its screens differ', () => {
    const own: Record<string, { light?: string; dark?: string }> = {
      paper: { light: '#E9EEE7', dark: '#0A100D' },
      surface: { light: '#FBFDFA', dark: '#1A241E' },
      ink: { dark: '#EEF4EF' },
      muted: { light: '#55655B', dark: '#A0B1A5' },
      'on-accent': { dark: '#0F1A14' },
    }
    for (const [name, web] of Object.entries(colours)) {
      expect(colorsetOf(name), name).toEqual({ ...web, ...own[name] })
    }
    expect(colorsetOf('cash-tile'), 'the cash tile is sunken').toEqual(colorsetOf('sunken'))
    expect(Object.keys(iphonePalette()).sort()).toEqual([...Object.keys(colours), 'cash-tile'].sort())
  })

  it('the fixed copies in the page and the manifest match', () => {
    const html = read('frontend/index.html')
    const themeColour = (scheme: string): string | undefined =>
      new RegExp(`<meta name="theme-color" content="([^"]+)" media="\\(prefers-color-scheme: ${scheme}\\)"`).exec(html)?.[1]?.toUpperCase()
    expect(themeColour('light'), 'the light theme-color is the light paper').toBe(colours.paper.light)
    expect(themeColour('dark'), 'the dark theme-color is the dark spine').toBe(colours.spine.dark)
    const manifest = JSON.parse(read('frontend/public/manifest.webmanifest')) as Record<'background_color' | 'theme_color', string>
    expect(manifest.background_color.toUpperCase()).toBe(colours.paper.light)
    expect(manifest.theme_color.toUpperCase()).toBe(colours.paper.light)
  })
})
