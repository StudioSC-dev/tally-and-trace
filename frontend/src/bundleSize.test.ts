// STU-985: what showing Home downloads. A normal production build into a folder of its own run, measured from its manifest.
import { mkdtemp, rm } from 'node:fs/promises'
import { build } from 'vite'
import type { Manifest, Rollup } from 'vite'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

/** Three quarters of the 1,327,921 bytes the single file held before the pages were split. */
const LIMIT = 995_940
/** The same with the figures of the next 60 days, which Home asks for on every visit: what they came to when the rest of Home was done (STU-997). */
// The entry form's frame (STU-996) is part of it, which is there when Add is pressed.
const LIMIT_WITH_FIGURES = 1_021_445
const ROOT = new URL('..', import.meta.url).pathname
const HOME = 'src/pages/Home.tsx'
/** The form for a new entry (STU-990), and what it is made of. */
const ENTRY_FORM = 'src/components/transactions/NewEntryForm.tsx'
const FORM_PARTS = [ENTRY_FORM, 'src/components/transactions/TransactionFormModal.tsx', 'src/components/transactions/useTransactionDialogs.ts']
/** What Home's due rows open (STU-997): the forms, the details and what reads for them. */
const DUE_WINDOWS = 'src/components/home/HomeDueWindows.tsx'
const DUE_PARTS = [DUE_WINDOWS, 'src/components/home/homeDueDetails.ts', ...['due/DueDetails', 'due/DueEntryRead', 'due/useDueActions', 'MarkPaidDialog', 'CardPayDialog', 'EntryEditForm'].map((name) => `src/components/${name}.tsx`)]
/** What a payment from the due list sends, in the shared package. */
const PAYMENT_PARTS = ['utils/duePayment.ts', 'utils/recurrence.ts']
/** The window that edits Home's quick balances (STU-997). */
const BALANCES_EDITOR = 'src/components/QuickBalancesEditor.tsx'
/** The Filters window that four pages share for the tag (STU-1019), and its field. */
const TAG_WINDOW = 'src/components/TagFilterWindow.tsx'
const TAG_PARTS = [TAG_WINDOW, 'src/components/TagFilter.tsx']
/** A short list to choose from (STU-999), on the library's own list and panel. */
const LIST = 'src/components/Select.tsx'
/** The forecast chart (STU-991), the only file that may hold Recharts and what it brings. */
const CHART = 'src/components/forecast/BalanceChart.tsx'
const FORECAST = 'src/pages/Forecast.tsx'
/** What asks for the chart's file, for every page that shows one. */
const CHART_FILE = 'src/components/forecast/chartFile.ts'
/** What Home says of the next 60 days (STU-997), with the chart asked for only once it is here. */
const NEXT_DAYS = 'src/components/home/NextDaysFigures.tsx'
const CHART_PACKAGES = ['recharts', 'es-toolkit', 'd3-array', 'd3-scale', 'd3-shape', 'decimal.js-light', 'eventemitter3', 'react-is']
/** Every page, as the manifest names it. */
const PAGES = Object.keys(import.meta.glob('./pages/*.tsx')).map((path) => path.replace('./', 'src/'))

let manifest: Manifest
let chunks: Map<string, Rollup.OutputChunk>
/** This run's build, so runs side by side in one checkout leave each other alone. */
let outDir: string

beforeAll(async () => {
  // Vitest sets NODE_ENV to `test`, which would build React's development copy.
  vi.stubEnv('NODE_ENV', 'production')
  outDir = await mkdtemp(`${ROOT}node_modules/.bundle-size-`)
  const built = (await build({
    root: ROOT,
    logLevel: 'silent',
    build: { manifest: true, outDir, emptyOutDir: true },
  })) as Rollup.RollupOutput
  chunks = new Map(built.output.flatMap((file) => (file.type === 'chunk' ? [[file.fileName, file] as const] : [])))
  const listed = built.output.find((file) => file.fileName === '.vite/manifest.json')
  manifest = JSON.parse(String((listed as Rollup.OutputAsset).source)) as Manifest
}, 180_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await rm(outDir, { recursive: true, force: true })
})

/** The `.js` files of these entries and of everything they import straight away. */
function filesFor(...keys: string[]): string[] {
  const seen = new Set<string>()
  const visit = (key: string) => {
    if (seen.has(key)) return
    const entry = manifest[key]
    expect(entry, `${key} is in the manifest`).toBeDefined()
    seen.add(key)
    entry.imports?.forEach(visit)
  }
  keys.forEach(visit)
  return [...seen].map((key) => manifest[key].file).filter((file) => file.endsWith('.js'))
}

describe('what Home loads (STU-985)', () => {
  /** Holds these entries, with all they import straight away, to `limit` bytes. A file they share counts once. */
  const expectAtMost = (limit: number, ...keys: string[]): void => {
    const sizes = filesFor(...keys).map((file) => [file, new TextEncoder().encode(chunks.get(file)!.code).length] as const)
    const total = sizes.reduce((sum, [, bytes]) => sum + bytes, 0)
    expect(total, sizes.map(([file, bytes]) => `${file} ${bytes}`).join('\n')).toBeLessThanOrEqual(limit)
  }

  it('is at most three quarters of the single file it replaced', () => {
    expectAtMost(LIMIT, 'index.html', HOME)
  })

  it('grows no further with the figures of the next 60 days', () => {
    expectAtMost(LIMIT_WITH_FIGURES, 'index.html', HOME, NEXT_DAYS)
  })

  it('holds no other page', () => {
    expect(PAGES).toContain(HOME)
    expect(PAGES.length).toBeGreaterThan(1)
    // Each page is a file of its own, loaded only when asked for.
    for (const page of PAGES) expect(manifest[page]?.isDynamicEntry, `${page} is loaded on demand`).toBe(true)
    const inside = filesFor('index.html', HOME).flatMap((file) => chunks.get(file)!.moduleIds)
    expect(inside.filter((id) => id.includes('/src/pages/')).map((id) => id.slice(ROOT.length))).toEqual([HOME])
  })
  it('Home does not load the entry form', () => {
    const modulesOf = (...keys: string[]) => filesFor(...keys).flatMap((file) => chunks.get(file)!.moduleIds.map((id) => id.slice(ROOT.length)))
    // The names are right: the form's own file brings all of them.
    expect(modulesOf(ENTRY_FORM)).toEqual(expect.arrayContaining(FORM_PARTS))
    expect(modulesOf('index.html', HOME).filter((id) => FORM_PARTS.includes(id))).toEqual([])
    // It is a file of its own that the frame and the pages ask for, and never bring along.
    expect(manifest[ENTRY_FORM].isDynamicEntry).toBe(true)
    expect(modulesOf('index.html', ...PAGES)).not.toContain(ENTRY_FORM)
  })

  it('Home does not load the forms and details of what is due', () => {
    const modulesOf = (...keys: string[]) => filesFor(...keys).flatMap((file) => chunks.get(file)!.moduleIds.map((id) => id.slice(ROOT.length)))
    // The names are right: the windows' own file brings all of them, or asks for them in turn.
    const later = [...new Set([DUE_WINDOWS, ...(manifest[DUE_WINDOWS].dynamicImports ?? [])])]
    expect(modulesOf(...later)).toEqual(expect.arrayContaining(DUE_PARTS))
    expect(modulesOf('index.html', HOME).filter((id) => DUE_PARTS.includes(id))).toEqual([])
    // Home asks for it on demand, and is the only page that does.
    expect(manifest[DUE_WINDOWS].isDynamicEntry).toBe(true)
    expect(PAGES.filter((page) => manifest[page].dynamicImports?.includes(DUE_WINDOWS))).toEqual([HOME])
  })

  it('Home does not load what a payment sends', () => {
    const sharedOf = (...keys: string[]) => filesFor(...keys).flatMap((file) => chunks.get(file)!.moduleIds.flatMap((id) => id.split('/packages/shared/src/')[1] ?? []))
    // The names are right: the form for a payment brings both. Home has the refusal, which every error is looked at for.
    expect(sharedOf(DUE_WINDOWS, ...(manifest[DUE_WINDOWS].dynamicImports ?? []))).toEqual(expect.arrayContaining(PAYMENT_PARTS))
    const home = sharedOf('index.html', HOME, NEXT_DAYS)
    expect(home).toContain('utils/dueChanged.ts')
    expect(home.filter((id) => PAYMENT_PARTS.includes(id))).toEqual([])
  })

  it('Home does not load the window that edits quick balances', () => {
    const modulesOf = (...keys: string[]) => filesFor(...keys).flatMap((file) => chunks.get(file)!.moduleIds.map((id) => id.slice(ROOT.length)))
    expect(modulesOf(BALANCES_EDITOR)).toContain(BALANCES_EDITOR)
    expect(modulesOf('index.html', HOME, NEXT_DAYS)).not.toContain(BALANCES_EDITOR)
    // Home asks for it on demand, and is the only page that does.
    expect(manifest[BALANCES_EDITOR].isDynamicEntry).toBe(true)
    expect(PAGES.filter((page) => manifest[page].dynamicImports?.includes(BALANCES_EDITOR))).toEqual([HOME])
  })

  it('Home does not load the window of the tag filter', () => {
    const modulesOf = (...keys: string[]) => filesFor(...keys).flatMap((file) => chunks.get(file)!.moduleIds.map((id) => id.slice(ROOT.length)))
    // The names are right: the window's own file brings the field.
    expect(modulesOf(TAG_WINDOW)).toEqual(expect.arrayContaining(TAG_PARTS))
    expect(modulesOf('index.html', HOME, NEXT_DAYS).filter((id) => TAG_PARTS.includes(id))).toEqual([])
    // It is a file of its own, asked for on demand, that none of the pages brings along.
    expect(manifest[TAG_WINDOW].isDynamicEntry).toBe(true)
    expect(modulesOf('index.html', ...PAGES)).not.toContain(TAG_WINDOW)
  })

  it('Home does not load the list of its currencies', () => {
    const home = filesFor('index.html', HOME, NEXT_DAYS)
    // The panel is there for the user menu.
    const ofLibrary = (file: string) => chunks.get(file)!.moduleIds.filter((id) => /\/(ListBox|Select|useListBox|useSelect)\.m?js$/.test(id))
    const [list, ...more] = [...chunks.values()].filter((chunk) => chunk.moduleIds.some((id) => id.endsWith(LIST))).map((chunk) => chunk.fileName)
    expect(more, 'one file has it').toEqual([])
    // The names are right: the list's own file has the library's parts.
    expect(ofLibrary(list)).toHaveLength(4)
    expect(home.flatMap(ofLibrary)).toEqual([])
    expect(home).not.toContain(list)
    // Home asks for it on demand.
    expect(home.flatMap((file) => chunks.get(file)!.dynamicImports)).toContain(list)
  })

  it('only a chart loads the chart package', () => {
    /** The packages with code in a file, each with its version. */
    const packagesIn = (file: string): string[] => {
      const { modules } = chunks.get(file)!
      return [...new Set(Object.keys(modules).flatMap((id) => (modules[id].renderedLength > 0 ? (/node_modules\/\.pnpm\/((?:@[^+/]+\+)?[^@/]+@[^_/]+)/.exec(id)?.[1] ?? []) : [])))].sort()
    }
    const named = (listed: string[]): string[] => listed.map((name) => name.replace(/@[^@]*$/, ''))
    const chart = manifest[CHART]
    expect(chart.isDynamicEntry, 'it is asked for on demand').toBe(true)
    const inside = packagesIn(chart.file)
    expect(named(inside)).toEqual(expect.arrayContaining(CHART_PACKAGES))
    // The chart brings newer copies of two packages the app has. They stay with it, and it shares the app's own store.
    const app = packagesIn(manifest['index.html'].file)
    expect(named(app)).toEqual(expect.arrayContaining(['@reduxjs+toolkit', 'react-redux', 'immer', 'reselect']))
    expect(inside.filter((name) => app.includes(name)), 'nothing is in both').toEqual([])
    expect(named(inside).filter((name) => named(app).includes(name)), 'in both, in two versions').toEqual(['immer', 'reselect'])
    // No other file has any of it, and none brings the chart's file along.
    const only = inside.filter((name) => !app.includes(name))
    for (const file of chunks.keys()) {
      if (file !== chart.file) expect(packagesIn(file).filter((name) => only.includes(name)), `${file}: ${packagesIn(file).join(', ')}`).toEqual([])
    }
    expect(filesFor('index.html', ...PAGES)).not.toContain(chart.file)
    // One module asks for it, for Forecast and for Home's figures, which are a file of their own that Home asks for.
    const askers = Object.values(manifest).filter(({ dynamicImports }) => dynamicImports?.includes(CHART))
    expect(askers).toHaveLength(1)
    const modulesOf = (...keys: string[]) => filesFor(...keys).flatMap((file) => chunks.get(file)!.moduleIds.map((id) => id.slice(ROOT.length)))
    expect(chunks.get(askers[0].file)!.moduleIds.map((id) => id.slice(ROOT.length))).toContain(CHART_FILE)
    for (const key of [FORECAST, NEXT_DAYS]) expect(modulesOf(key), key).toContain(CHART_FILE)
    expect(modulesOf('index.html', HOME)).not.toContain(CHART_FILE)
    expect(PAGES.filter((page) => modulesOf(page).includes(CHART_FILE))).toEqual([FORECAST])
    expect(manifest[NEXT_DAYS].isDynamicEntry).toBe(true)
    expect(PAGES.filter((page) => filesFor(page).some((file) => Object.values(manifest).find((entry) => entry.file === file)?.dynamicImports?.includes(NEXT_DAYS)))).toEqual([HOME])
  })
})
