/**
 * The colours, radius, spacing steps and shadows of the web and iPhone apps, each held once. Change a value here, then
 * run `pnpm --filter @tally-trace/shared tokens` to write both outputs (docs/design-system.md, "The one file").
 */

export type Hex = `#${string}`

export interface Themed<T extends string = string> {
  light: T
  dark: T
}

/**
 * The web's colours: the accountant's green ledger pad. The page is a pale ledger green-grey, panels are a lighter leaf
 * on it, and the bottle-green spine is the one bold colour. Components use the names, never a value.
 */
export const colours = {
  // Surfaces: `surface` is lighter than `paper`. `sunken` is darker than both in light and lighter than both in dark.
  paper: { light: '#E4EAE2', dark: '#111915' },
  surface: { light: '#FAFCF9', dark: '#1A261F' },
  sunken: { light: '#D9E1D6', dark: '#24332A' },
  // The chosen part of a sunken strip, lighter than the strip in both themes.
  pill: { light: '#FAFCF9', dark: '#3B5246' },

  // Rules: row rules, then control borders.
  line: { light: '#BCC9B8', dark: '#2E4036' },
  'line-strong': { light: '#748870', dark: '#5C7563' },

  // Text.
  ink: { light: '#16241C', dark: '#E5EEE7' },
  body: { light: '#2D3B33', dark: '#C4D1C7' },
  muted: { light: '#4A5950', dark: '#9BAEA0' },

  // Actions and the top band.
  accent: { light: '#22483A', dark: '#93CDA9' },
  'on-accent': { light: '#F2F5F0', dark: '#111915' },
  spine: { light: '#22483A', dark: '#1F3B2D' },
  'on-spine': { light: '#E8EFE8', dark: '#E8EFE8' },
  'on-spine-muted': { light: '#B5CBBE', dark: '#A9C0B2' },
  // Money in and a figure below zero, on the spine: the dark theme's ok and danger, the same in both themes.
  'on-spine-ok': { light: '#8CC6A0', dark: '#8CC6A0' },
  'on-spine-danger': { light: '#F0968C', dark: '#F0968C' },
  // The current page on the spine: laid on it at 17% as a fill and 28% as its edge, the same in both themes.
  'spine-mark': { light: '#FFFFFF', dark: '#FFFFFF' },

  // The Add button.
  add: { light: '#A9DDBC', dark: '#93CDA9' },
  'on-add': { light: '#0F231A', dark: '#111915' },

  // Status, as small dots and text. `danger` means in the red only: overdue, negative or failed.
  ok: { light: '#2A6440', dark: '#8CC6A0' },
  warn: { light: '#875000', dark: '#E4B062' },
  info: { light: '#4A5950', dark: '#9BAEA0' },
  danger: { light: '#AE2A20', dark: '#F0968C' },

  // The dialog backdrop, the same in both themes.
  scrim: { light: '#0C130F', dark: '#0C130F' },

  // A bank's logo sits on white in both themes, so it reads in its owner's own colours.
  'logo-tile': { light: '#FFFFFF', dark: '#FFFFFF' },

  // Tag and category swatches. Each carries `ink` text at 4.5 to 1 or more, so it is a tint in light and deep in dark.
  // They are the picker's eight colours, in the order frontend/src/utils/palette.ts maps a saved colour to its swatch.
  'swatch-1': { light: '#7B9FE8', dark: '#3D62AE' },
  'swatch-2': { light: '#A98CE6', dark: '#6A4BAE' },
  'swatch-3': { light: '#5FBB7E', dark: '#25693D' },
  'swatch-4': { light: '#E8914F', dark: '#97501F' },
  'swatch-5': { light: '#E87FB0', dark: '#A8407A' },
  'swatch-6': { light: '#4FB9CF', dark: '#216879' },
  'swatch-7': { light: '#C9A81E', dark: '#74620A' },
  'swatch-8': { light: '#EC7A72', dark: '#A83A36' },

  // The spending chart's slices.
  'chart-1': { light: '#2F6F5A', dark: '#6FB596' },
  'chart-2': { light: '#B0642A', dark: '#E0925A' },
  'chart-3': { light: '#4F6FA8', dark: '#8FAEE0' },
  'chart-4': { light: '#8A5A8F', dark: '#C99BCF' },
  'chart-5': { light: '#9A7B12', dark: '#D9B84A' },
} as const satisfies Record<string, Themed<Hex>>

export type ColourName = keyof typeof colours

/** Colours that follow another one: the cash icon's tile is `sunken`. */
export const aliases = { 'cash-tile': 'sunken' } as const satisfies Record<string, ColourName>

/** The iPhone's own values, where its approved screens differ. Every other colour is the web's. */
export const iphoneColours: Partial<Record<ColourName, Partial<Themed<Hex>>>> = {
  paper: { light: '#E9EEE7', dark: '#0A100D' },
  surface: { light: '#FBFDFA', dark: '#1A241E' },
  ink: { dark: '#EEF4EF' },
  muted: { light: '#55655B', dark: '#A0B1A5' },
  'on-accent': { dark: '#0F1A14' },
}

/** In px. `box` is the one radius, `full` is for circles and bars, `tile` is the bank and cash tiles' own. */
export const radius = { box: 12, full: 9999, tile: 4 } as const

/** In px. The steps are what the design uses; a utility's number is a multiple of `unit` (`p-4` is 16). */
export const spacing = { unit: 4, steps: [4, 8, 12, 16, 24, 32, 48] } as const

/** `panel` lifts a panel off the page. `overlay` is for dialogs, menus and popups. `glow` is Add's alone. */
export const shadows = {
  panel: { light: '0 1px 2px rgb(12 19 15 / .14)', dark: '0 1px 2px rgb(0 0 0 / .4)' },
  overlay: { light: '0 12px 40px rgb(12 19 15 / .28)', dark: '0 12px 40px rgb(0 0 0 / .6)' },
  glow: { light: '0 0 18px -4px rgb(var(--add))', dark: '0 0 18px -4px rgb(var(--add))' },
} as const satisfies Record<string, Themed>
