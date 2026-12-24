import { aliases, colours, iphoneColours, radius, shadows, spacing } from './tokens.ts'
import type { ColourName, Hex, Themed } from './tokens.ts'

/** The web's stylesheet and the iPhone's folder, from the repository root. */
export const WEB_STYLESHEET = 'frontend/src/assets/tokens.css'
export const IPHONE_FOLDER = 'packages/shared/ios'
const CATALOG = `${IPHONE_FOLDER}/Colors.xcassets`

type Theme = keyof Themed
const COMMAND = 'pnpm --filter @tally-trace/shared tokens'

const colourNames = Object.keys(colours) as ColourName[]
const entries = <K extends string, V>(record: Record<K, V>): [K, V][] => Object.entries(record) as [K, V][]

const channelsOf = (hex: Hex): [string, string, string] => [hex.slice(1, 3), hex.slice(3, 5), hex.slice(5, 7)]
/** Space-separated RGB channels, so Tailwind can add an alpha to the colour. */
const cssChannels = (hex: Hex): string => channelsOf(hex).map((c) => parseInt(c, 16)).join(' ')

/** The values that change with the theme. */
const themeLines = (theme: Theme): string[] => [
  ...colourNames.map((name) => `--${name}: ${cssChannels(colours[name][theme])}; /* ${colours[name][theme]} */`),
  ...entries(shadows).map(([name, value]) => `--shadow-${name}: ${value[theme]};`),
  `color-scheme: ${theme};`,
]

/** The values both themes share. */
const sharedLines = (): string[] => [
  ...entries(aliases).map(([name, of]) => `--${name}: var(--${of});`),
  `--radius: ${radius.box}px;`,
  `--tile-radius: ${radius.tile}px;`,
  `/* Steps in use: ${spacing.steps.join(', ')} px. */`,
  `--spacing: ${spacing.unit / 16}rem;`,
]

/** The utilities' names. `initial` clears Tailwind's own steps, so a class such as `rounded-md` draws nothing. */
const utilityLines = (): string[] => [
  ...[...colourNames, ...Object.keys(aliases)].map((name) => `--color-${name}: rgb(var(--${name}));`),
  '--radius-*: initial;',
  '--radius: var(--radius);',
  `--radius-full: ${radius.full}px;`,
  '--shadow-*: initial;',
  ...Object.keys(shadows).map((name) => `--shadow-${name}: var(--shadow-${name});`),
  '--spacing: var(--spacing);',
]

const block = (selector: string, lines: string[], indent = ''): string =>
  [`${indent}${selector} {`, ...lines.map((line) => `${indent}  ${line}`), `${indent}}`].join('\n')

const renderStylesheet = (): string =>
  [
    `/* Generated from packages/shared/src/tokens/tokens.ts by \`${COMMAND}\`. Do not edit. */`,
    block('@theme inline reference', utilityLines()),
    block(':root', [...themeLines('light'), ...sharedLines()]),
    block(":root[data-theme='dark']", themeLines('dark')),
    `/* Without JavaScript nothing sets data-theme, so the device's own setting decides. */\n${block(
      '@media (prefers-color-scheme: dark)',
      block(':root:not([data-theme])', themeLines('dark')).split('\n'),
    )}`,
  ].join('\n\n') + '\n'

/** The iPhone's colours: its own value where it has one, else the web's. */
export const iphonePalette = (): Record<string, Themed<Hex>> => {
  const palette = Object.fromEntries(colourNames.map((name) => [name, { ...colours[name], ...iphoneColours[name] }])) as Record<ColourName, Themed<Hex>>
  return { ...palette, ...Object.fromEntries(entries(aliases).map(([name, of]) => [name, palette[of]])) }
}

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`
const INFO = { author: 'xcode', version: 1 }

const colorset = (value: Themed<Hex>): string => {
  const colour = (hex: Hex) => {
    const [red, green, blue] = channelsOf(hex).map((c) => `0x${c}`)
    return { 'color-space': 'srgb', components: { alpha: '1.000', blue, green, red } }
  }
  return json({
    colors: [
      { color: colour(value.light), idiom: 'universal' },
      { appearances: [{ appearance: 'luminosity', value: 'dark' }], color: colour(value.dark), idiom: 'universal' },
    ],
    info: INFO,
  })
}

const README = `# iPhone colours

Generated from \`packages/shared/src/tokens/tokens.ts\` by \`${COMMAND}\`. Do not edit anything in this folder.

\`Colors.xcassets\` is an Xcode asset catalog with a light and a dark value for each colour. It stays here until the
iPhone app is set up (STU-963, Phase 4).
`

/** Every generated file: its path from the repository root, and its content. */
export const renderOutputs = (): Map<string, string> =>
  new Map([
    [WEB_STYLESHEET, renderStylesheet()],
    [`${IPHONE_FOLDER}/README.md`, README],
    [`${CATALOG}/Contents.json`, json({ info: INFO })],
    ...entries(iphonePalette()).map(([name, value]): [string, string] => [`${CATALOG}/${name}.colorset/Contents.json`, colorset(value)]),
  ])
