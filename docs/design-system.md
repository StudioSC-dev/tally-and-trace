# Tally & Trace design system: "Columnar pad"

This is the adopted design system for the Tally & Trace web app. Every screen and
component follows it. Its colours, radius, spacing and shadows come from one file (see
"The one file"); its type, motion and page width live in `frontend/src/assets/index.css`.
`frontend/e2e/design-tokens.spec.ts` checks the running app against this document.

**Feels like:** the accountant's green ledger pad. Ruled panels lifted a little off the page,
with one bottle-green spine that holds the pages (across the top, or across the bottom on a
phone) and a red pencil that comes out only when something is in the red.

**Boldness spent on:** the spine band (the bar). Everything else is quiet tone and rules.

## The one file

`packages/shared/src/tokens/tokens.ts` holds every colour (light and dark), the radius, the
spacing steps and the shadows, once. To change one:

1. Edit `tokens.ts`.
2. Run `pnpm --filter @tally-trace/shared tokens` (Node 22.18 or newer).
3. Commit the file and what the script wrote:
   - `frontend/src/assets/tokens.css`, the web's variables and their utilities' names, which
     `index.css` imports.
   - `packages/shared/ios/Colors.xcassets`, the iPhone's colours as an Xcode asset catalog.

Never edit those two outputs, and never define one of these tokens anywhere else: tests fail
on both. `frontend/index.html` (light `paper`, dark `spine`) and
`frontend/public/manifest.webmanifest` (light `paper`) cannot read a variable, so they hold a
copy, and a test fails when it differs.

## Brief

- **Subject:** a personal and household money tracker. Amounts are in pesos, and the
  accounts are a payroll account, a savings account, an e-wallet, cash on hand and a
  credit card. It tracks bills, a card statement, allocations and goals.
- **Audience:** the owner and the people they share a household with. They are not
  finance professionals, and they check it on a phone between other things.
- **Primary job:** answer three questions at a glance. How much can we spend? What is
  due? Where did it go? Every number must be easy to read and to compare down a column.
- **Constraints:**
  - Calm, not alarming.
  - Tabular figures everywhere, and a peso sign (₱) from the same face as the digits.
  - Open-licence, self-hosted fonts.
  - Light and dark themes.
  - The house bans.
  - Free tier, and no new runtime services.

## Shared rules

1. **Tokens only.**
   - Components use the semantic names (`paper`, `surface`, `sunken`, `pill`, `line`,
     `line-strong`, `ink`, `body`, `muted`, `accent`, `on-accent`, `spine`, `on-spine`,
     `on-spine-muted`, `spine-mark`, `add`, `on-add`, `ok`, `warn`, `info`, `danger`, `scrim`) and the
     shape, motion and type tokens below. No raw hex, no palette steps (`slate-900`).
   - Colour tokens are RGB channels, so a utility can add an opacity (`bg-scrim/60`).
   - Themes swap values under `data-theme` on `<html>`. There are no `dark:` variants.
2. **Amounts.**
   - Money out is `ink`, and money in is `ok` with a sign.
   - `danger` (red) means only overdue, negative balance or failed.
   - Classes: `amount-out`, `amount-in`, `amount-negative`.
3. **Selection is not an action.** A selected tab, segment or page marker never shares
   the primary button's fill (see "Selection rule").
4. **Labels are sentence case** in the text face, 13px medium, `muted`. There are no
   tracked capitals, no mono labels, no "A • B • C" meta strings, and no "→" on links.
5. **One radius.** Every box with corners has the same 12px (see Radius).
6. **Lists are one surface with ruled rows,** not one card per row (ban 5).
7. **Motion answers an action.** Going to another page is instant, except that an
   account's row turns into its page, and back. A page load has no entrance choreography.
   `prefers-reduced-motion` and the Animations setting each turn every move off, stop every transition and reduce every animation to 1ms.
8. **One icon set per app** and no emoji (ban 3).
9. **Touch targets** are at least 44px tall and wide on coarse pointers, `@media (pointer: coarse)`
   in `index.css`. `Button`, segments and tabs, switches, colour choices, the pager, fields and `.tap-target` (a link
   used as an action, a text button, an icon button, a menu item, a row in a pop-up) carry it; a ListSheet row keeps
   its pitch. Links inside a sentence are exempt.
   The Playwright `phone` project (`hasTouch`) matches the condition; `desktop` does not.
10. **One face, self-hosted via `@fontsource`,** with ₱ (U+20B1) and true tabular
    figures verified in a browser: IBM Plex Sans (see Type).
11. **Glow only on the primary action.** That is Add in the bar, which has `--shadow-glow`.
    Nothing else glows.
12. **The key number leads.** Each page has one figure that answers its question, and it is
    the largest and first thing on the page.
13. **Every page handles empty, loading and error,** each with its own designed state, never a
    blank area. `frontend/e2e/page-states.spec.ts` holds one test for this, the sideways scroll, the
   touch floor and the leading figure: a page joins by adding its case.
14. **The interaction rules hold.** `docs/interaction-principles.md` sets rules 6 to 10 (dimming, motion, reach,
    choices, answering within 400 ms) and the same test holds each listed page to them.
    - **Page label:** a page change still waiting at 300 ms says "Opening…" (a `role="status"` line, never animated),
      until the page or its loading state arrives.

## Palette

### Light

| Name | Hex | Role (token) | Notes |
|---|---|---|---|
| Pad | `#E4EAE2` | `paper` (page) | pale ledger green-grey |
| Leaf | `#FAFCF9` | `surface` (panels, list sheets) | lighter than the page |
| Gutter | `#D9E1D6` | `sunken` (wells, tracks, chips, a choice on its own) | darker than the page |
| Pill | `#FAFCF9` | `pill` (the chosen part of a strip) | leaf's colour, on gutter |
| Rule | `#BCC9B8` | `line` (row rules) | |
| Rule strong | `#748870` | `line-strong` (control borders, field underline, the edge of a choice) | 3.7:1 on leaf |
| Ledger ink | `#16241C` | `ink` (headings, figures) | 15.6:1 on leaf |
| Body | `#2D3B33` | `body` | 8.7:1 on gutter |
| Graphite | `#4A5950` | `muted`, `info` | 5.5:1 on gutter |
| Spine | `#22483A` | `accent`, `spine` (primary button, the bar) | |
| On accent | `#F2F5F0` | `on-accent` (text on the primary button) | 9.2:1 on accent |
| On spine | `#E8EFE8` / `#B5CBBE` | `on-spine`, `on-spine-muted` | 8.7:1 / 5.9:1 on spine |
| Spine mark | `#FFFFFF` | `spine-mark` (the current page on the spine: a fill at 17%, an edge at 28%; a pressed tab, a fill at 8%) | the same in both themes; `on-spine` on the fill is 5.3:1 |
| Money on spine | `#8CC6A0` / `#F0968C` | `on-spine-ok`, `on-spine-danger` (money in, and a figure below zero, on the spine) | the same in both themes; 5.2:1 / 4.6:1 on spine |
| Add | `#A9DDBC` / `#0F231A` | `add`, `on-add` (Add in the bar) | 10.7:1 |
| Ledger green | `#2A6440` | `ok` | 5.2:1 on gutter |
| Amber pencil | `#875000` | `warn` | 4.9:1 on gutter |
| Red pencil | `#AE2A20` | `danger` (in the red only) | 4.9:1 on gutter |
| Scrim | `#0C130F` | `scrim` (dialog backdrop, at 60%: `bg-scrim/60`) | the same in both themes |

### Dark

| Role | Hex |
|---|---|
| paper | `#111915` |
| surface | `#1A261F` |
| sunken | `#24332A` (lighter than the panel) |
| pill | `#3B5246` (lighter than the strip) |
| line | `#2E4036` |
| line-strong | `#5C7563` |
| ink | `#E5EEE7` |
| body | `#C4D1C7` |
| muted, info | `#9BAEA0` |
| accent | `#93CDA9` (on-accent `#111915`, 9.8:1) |
| spine | `#1F3B2D` (on-spine `#E8EFE8`, 10.4:1; on-spine-muted `#A9C0B2`, 6.3:1) |
| spine-mark | `#FFFFFF` |
| on-spine-ok, on-spine-danger | `#8CC6A0`, `#F0968C` (6.2:1 / 5.5:1 on spine) |
| add | `#93CDA9` (on-add `#111915`, 9.8:1) |
| ok | `#8CC6A0` |
| warn | `#E4B062` |
| danger | `#F0968C` |
| scrim | `#0C130F` |

Every text colour is at least 4.5:1 on `paper`, `surface` and `sunken` in both themes, and so
is `ink` on each tag swatch and on `pill`. `muted` is only 3.6:1 on the dark `pill`, so a count in a
chosen tab takes `ink`.

`sunken` marks a choice on its own, a pressed item and a row that is not posted. It is darker than the panel in
light and lighter than it in dark.

### iPhone

The iPhone app has the same tokens, except where its approved screens differ:

| Token | Light | Dark |
|---|---|---|
| `paper` | `#E9EEE7` | `#0A100D` |
| `surface` | `#FBFDFA` | `#1A241E` |
| `ink` | as the web | `#EEF4EF` |
| `muted` | `#55655B` | `#A0B1A5` |
| `on-accent` | as the web | `#0F1A14` |

### Library names

shadcn's parts use `muted` and `accent` for backgrounds. Here they are a text colour and the
action colour, and they keep that meaning. When a part is brought in, its names become ours:

| Library | Ours |
|---|---|
| `background` | `paper` |
| `foreground`, `card-foreground`, `popover-foreground`, `secondary-foreground`, `accent-foreground` | `ink` |
| `card`, `popover` | `surface` |
| `primary`, `ring` | `accent` |
| `primary-foreground` | `on-accent` |
| `secondary`, `muted`, `accent` | `sunken` |
| `muted-foreground` | `muted` |
| `destructive` | `danger` |
| `border` | `line` |
| `input` | `line-strong` |

A test rejects a class or a variable that uses a name only the library has (`bg-primary`,
`--card-foreground`). It cannot tell a library's `bg-muted` or `bg-accent` from ours, so
change those by hand.

## Type

- **Face:** IBM Plex Sans (IBM, OFL-1.1), `@fontsource/ibm-plex-sans`, weights 400, 500
  and 600. One family. The swap from today's faces is planned (STU-676); the scale
  below already applies.
- **Why:**
  - Its figures are tabular by default, so a column of amounts lines up even where a
    component forgets `tnum`.
  - It has the ₱ glyph.
  - Its squared, mechanical curves read like an adding-machine tape, which suits a ledger.
  - It holds up at 12px.
- **Scale:** Plex runs large, so the base is 15. `body` is `text-base`.

  | Token | Size / line height (px) | Used for |
  |---|---|---|
  | `text-xs` | 12 / 16 | meta, counts |
  | `text-sm` | 14 / 20 | UI text, buttons |
  | `text-base` | 15 / 24 | body |
  | `text-lg` | 18 / 26 | row amounts |
  | `text-xl` | 21 / 28 | panel titles |
  | `text-2xl` | 24 / 32 | page titles |
  | `text-3xl` | 32 / 40 | a page's leading figure |

  Line heights sit on a 4px grid, so ruled rows keep an even pitch. Home's lead is larger (see "Home's lead"): current
  liquidity 34px on a phone, 44px from 768px and 56px from 1024px, net worth 24px and 30px.
- **Weights:** 400 body, 500 labels, 600 titles and figures.

## Spacing

4px base, on the ruled pitch: `4 · 8 · 12 · 16 · 24 · 32 · 48`
(Tailwind 1, 2, 3, 4, 6, 8, 12).

- Rows are 56px (desktop) and 64px (phone) between rules.
- Panel padding: 24. Home's lead pads 20 on a phone and 28 from 768px.
- Sections are separated by 32 of space, never a line.

### Page

Every route renders into one container, `.page` (`frontend/src/assets/index.css`):

- **Max width:** the `--page-max` token. `--page-max` is 1280px, centred.
- **Gutter:** 12px on a phone, 24px from `sm` (640px) up.
- **Rhythm:** 24px above the first block and below the last; 32px between top-level sections.
- **Header:** the first block is `PageHeader` (`frontend/src/components/`). The title is the page's one
  `h1`, `text-2xl` 600 in `ink`, on a 44px line. The page's controls (filters, its main action) sit
  grouped on the right of the same row, 12px apart (8px on a phone). When they do not fit beside the
  title they wrap under it, one section gap (32) down; Home's filters always take that
  second row on a phone. **The tag filter** of Home, Accounts and Forecast is here as a "Filters" button
  (`useTagFilter`, STU-1019), first of the tools, and on Accounts just before "Add account". Below 768px it is the icon
  alone, 44px. It opens the "Filters" window, where a tag applies at once and "Show results" only closes it. While a tag is
  on, its chip (`TagChip`) has a line of its own under the header, and a press on it removes the tag. Whoever has no tags
  has no button. Below 768px the end of the title's line is the avatar menu's (see "The bar
  (the spine)"), so the header, a page's back link and a message with no title stop 56px short of it. A page's lead sentence is its own section under the header, not part of it.
- **Tabbed pages:** a page's main action sits in `PageHeader` on every tab, and a tab never adds its own header
  row. Each tab opens with one `SectionIntro` (`frontend/src/components/`): a `text-xl` heading and a one-line
  description, directly under the tab nav, then the tab's search or filter toolbar. A tab's own note, such as
  Wishlist's purchase note, sits between the intro and the toolbar. A tab's search and filters share one toolbar
  row on desktop and wrap onto further rows on a phone.

## Radius

One radius: `--radius`, 12px, the utility `rounded`. Every box with corners has it: buttons,
chips, panels, sheets, notes, menus, popups, dialogs and tooltips.

- **Fully round** (`rounded-full`) is only for what is a circle or a bar by nature: dots,
  avatars, spinners, switches, radio buttons and progress bars.
- **Square:** rows inside a sheet, an account list's rows, and fields. A field has no box. It is
  written on a ruled line (an underline in `line-strong`).
- **The keyboard ring has the radius,** on a field, a row of an open list and a menu item too. A field's own line is
  drawn as a border image while it has the ring, so it stays straight and the field square. Loading blocks have the
  radius.
- **A sheet's first and last row** follow its corners. A box nested in a border may take the
  border's width off the radius (11px inside a 1px border).
- **Exceptions:** the bank and cash tiles keep their own 4px (`--tile-radius`), and the card
  logos their own shapes. The phone's account picker and entry form round their top corners only, and the entry form at
  the edge of a wide window has square ones.

## Elevation

| Token | Light | Dark | Used on |
|---|---|---|---|
| `--shadow-panel` (`shadow-panel`) | `0 1px 2px rgb(12 19 15 / .14)` | `0 1px 2px rgb(0 0 0 / .4)` | every panel that sits directly on the page background: `.card`, `.stat-card` and `ListSheet` |
| `--shadow-overlay` (`shadow-overlay`) | `0 12px 40px rgb(12 19 15 / .28)` | `0 12px 40px rgb(0 0 0 / .6)` | what floats over the page: dialogs, menus, popups and toasts |
| `--shadow-glow` (`shadow-glow`) | `0 0 18px -4px` in `add` | the same | the Add button in the bar, and nothing else |

A panel is a `surface` box with the radius. New ones use `.card`. A box inside a panel or a
dialog is flat: notes, stat cells, chips, and a panel nested in another. Controls and dashed
empty outlines are flat too. Nothing else has a shadow. The edge of a choice, focus rings and
state rings are also drawn with `box-shadow`, and are not elevation.

## Icons

- **Set:** Phosphor (MIT), Regular weight, 20px, `currentColor`. It replaces every
  inline SVG, emoji and text glyph.
- **Why:** its even, slightly squared strokes match Plex.
- **One path:** `Icon` (`frontend/src/components/Icon.tsx`) is the only importer of
  `@phosphor-icons/react`. It maps a semantic name (`warning`, `close`, `check`, `home`,
  `edit`, ...) to one Phosphor icon, imported on its own. Weight, size and colour are
  fixed inside it, with no caller override: an icon takes its colour from its parent's
  text colour.
- **Accessibility:** every icon is `aria-hidden="true"`. An icon-only button or link
  carries its own `aria-label`; an icon next to a word adds nothing to its name.
- **No emoji or glyph icons:** no emoji, and no text character standing in for an icon
  (`⚠ ✕ ✓ ○ × ‹ › ▾ ↗`). A separator that reads "to" (a transfer's accounts, a date range)
  is the word "to".
- **Navigation:** the bar uses the same icon for a page at the top and at the bottom. The current
  page's icon differs by colour only, never by a different weight or shape. Add's icon is `add`, a plus.
- **Exempt:** the charts (`BalanceChart` and the spending breakdown's donut), which draw their own SVG,
  and the favicon.
- **Card network logos:** the one other exemption. `CardNetworkMark`
  (`frontend/src/components/cardNetwork/`) draws the Visa, Mastercard, American Express,
  JCB, UnionPay and Discover logos in their own full colour, from the pinned upstream
  artwork (Apache-2.0, licence beside it and served at `/licenses/card-network-logos.txt`),
  never redrawn or recoloured. Each is an image (`role="img"`, named after its network),
  not a Phosphor icon, and shows only in a credit card's row on Accounts and in a
  Household, the title of an account's page, Home's quick
  balances, the Due card's statement rows, transaction rows and the account pickers (the
  account dropdown's trigger and rows, before the currency). The icon and colour guards
  exempt this one file and these rendered marks, nothing else. On
  quick balances it stands before the word over the balance, on an account's page
  right after the name where there is room, in an account's row after the word over its balance; on rows it gives its
  slot to the card's bank logo when the card has one.
- **Bank logos:** not an exemption. `BankMark` (`frontend/src/components/bankLogo/`)
  shows a bank's or e-wallet's logo as an `<img>` of its pinned file (named after the
  bank, never redrawn or recoloured), contained in a small white tile left of the
  account's name: 72×28 on headers, 44×16 on rows, Due statement rows and
  quick-balance tiles. A cash account shows the Phosphor `Money` icon through `Icon` on
  the cash tile, named "Cash"; on its own page the type's tile has that icon, and no mark
  stands beside the name. The tile colours are the `--logo-tile` and `--cash-tile`
  tokens. Each file's source, digests and rights basis are in the module's `NOTICE.md`,
  served at `/licenses/bank-logos.txt`. The icon and colour guards need no exemption.

## Motion

What may move, and why, follows `docs/interaction-principles.md`. This section is the full list of
approved motion: anything not on it is instant.

- **The times.** The owner approved these on a page of live examples. They are in one file, `MOTION` in
  `frontend/src/utils/motion.ts`, and no other file states one of its own.

  | Move | Time | Easing | Where |
  |---|---|---|---|
  | The fill sliding to the new choice | 320ms | standard | Every strip, and the current tab in both bars |
  | The entry form opening or closing: 40px and a fade | 400ms | in and out | From Add, a row's Edit and a toast's Edit |
  | The dim behind the entry form | 300ms | in and out | With it |
  | One icon turning into another: a fade, from half its size and 4px of blur | 360ms | standard | "Show password" and "Hide password" on sign-up |
  | The pulse of a save that worked: the button grows to 1.05, a toast's check to 1.3, and back | 480ms | standard | The entry form's Save, the main button of a due row, and a toast that says "Saved" |
  | A toast arriving: 12px up and a fade | 320ms | standard | Every toast, once |
  | A card opening or closing in place | 480ms | standard | A budget's card, and the rest of Home's due rows |
  | A pull past the end springing back, 44px at most | 640ms | spring | A goal that is let go, from wherever it is, and a sheet that is let go before it closes |
  | The other rows moving aside while one is dragged | 360ms | standard | The goals in their order, and one moved by its buttons |
  | A sheet opening | 480ms | standard | On a phone, every window but a question and the entry form, up from below the screen with its dim |
  | A sheet closing | 400ms | standard | The same ones, down out of the screen with their dim, and the entry form when it is dragged closed |
  | Content wiped in | 400ms | standard | Forecast's chart, once for each visit, and Home's other due rows as they open |
  | An account's row turning into its page, and back | 520ms | standard | From a row on Accounts, and back to it |

- **Easings:** standard is `--ease`, `cubic-bezier(.3,0,.2,1)` (`ease-standard`). Spring is
  `cubic-bezier(.22,1,.36,1)`. In and out is `cubic-bezier(.4,0,.2,1)`.
- **In the stylesheet:** `--dur-fast` 100ms (colour, a switch's knob and track; `duration-fast`), `--dur-base` 160ms
  (a fade; `duration-base`) and `--dur-fill`, the fill's 320ms.
- **Where:** no hover changes on panels. Changing tab is instant, whether by a tab, a link, the
  wordmark, Back or Forward: the new page is just there, and only the bar's fill slides. To and from a page
  with no tab it doesn't. An account's row on Accounts is the one thing that turns into a page.
- **An account opening:** its icon, name, logos, type and balance go from the row to their places on the page, each on
  one path, while the row's surface grows into the page and gives way to it. A text changes its size, never its
  scale. The rest of the page fades in from 30% of the time, and the balance changes colour in one step at 65%. Going
  back runs it the other way: the page is gone by 60%, and the colour changes at 30%.
  The page is there first, with the account as the list had it: it takes the focus, presses and scrolling from the
  start, and its reply takes over in place. What moves is a picture over it that nothing but the eye finds, under the
  fixed bars. Pressed again midway, it goes on from what is on screen. A dialog or a menu ends it at once. It runs from a
  row, back to it by "← Accounts" or Back, and with Forward. A link from anywhere else, a load, a row that is no longer
  there and a page whose code has not arrived show the page at once.
- **The entry form** is open, focused and takes typing and presses from the press on, while its panel comes in: from
  the right on desktop, and from below on a phone.
  It moves once: the form takes the place of its loading outline, or of a message, without a move of its own. On
  closing it is gone at once, with the focus back and the page free, and a still picture of it goes the way it came. The
  picture takes no press and nothing but the eye finds it. A form the page loads with is just there, and leaving by a
  link, Back or sign-out shows no picture.
- **A sheet** comes and goes in the entry form's way: open, focused and usable from the press on, and on closing gone at once, with a
  still picture of it going down. One that is opened meanwhile starts from where the picture is. A window that takes another's
  place in the same moment is just there, and the dim doesn't change. One over another comes up alone, with a dim of its own. One the page
  loads with, or that a change of page closes, doesn't move (`windowMoves.ts`). From 768px every window but the entry form appears and
  goes at once, and so does a question at any width.
- **Dragging a sheet** (`sheetPull.ts`, `utils/sheetDrag.ts`). It follows the finger down, one to one, and its dim lightens by the same
  share. Let go more than 130px down, or more than 24px down and faster than 0.6px a millisecond, it closes from where it is. Otherwise
  it springs back. Past its top it gives way less and less, to 44px at most, and so it does both ways while it can't be closed.
  With animations off it follows down only, and is closed or back at once.
- **A budget's card** opens where it stands: its name, amount and bar go to their new places, a text by its size and
  never its scale, and the rest of the page moves with it. Pressed again midway, it goes back from what is on screen.
  The button says whether it is open from the press on.
- **A dragged goal** follows the pointer with no move of its own, with animations off too. Past the first or last place it
  gives way less and less, to 44px at most (`pullPast` in `utils/motion.ts`, which takes a distance and knows nothing of
  goals). Let go, the order is changed and sent at once, and the row settles on the spring.
- **Forecast's chart** is wiped in from left to right when it first takes the place of its loading picture. Only the
  chart is: the figures, the line above it and the table are there at once, and the chart can be read meanwhile. A change
  of period, currency, account or tag, a refresh, and coming back to the kept page show it at once.
- **The pulse** answers a save the server has confirmed, once: on the button if the form is still open, or on the due
  row's button if that is where it was pressed, and on the toast's check when neither is on screen.
  It never answers a press, a failure or a delete.
- **How a move is built:** the state changes first, and nothing waits for a move to end. Another press midway goes on
  from what is on screen. Moves from code go through `move` and ask `mayMove` first, both in `utils/motion.ts`.
- **The Animations setting,** a switch on Settings, turns every move off on this device. It is on until it is switched
  off, it outlives signing out, and it is set before the first frame, like the theme. The device's reduced motion
  wins over it. Turned off midway, what is moving goes to its end at once.
- **Page load:** nothing animates on a direct load or a reload, and any other page
  just appears. There is no entrance fade on a page, and a loading
  `Skeleton` is a still block (no pulse); a spinner is the one thing that turns.
  `.fade-in`, for an element that appears in answer to an action, is an opacity fade
  at `dur-base` with no transform.
- **Hover:** a `.card`, `.stat-card`, `ListSheet` or `Row` has no transition and keeps
  its border, shadow and position; a card keeps its background too, and only a row may
  take the `sunken` background, at once.
- **Reduced motion:** under `prefers-reduced-motion: reduce`, or with the setting off, every animation takes
  1ms and runs once, nothing transitions, smooth scrolling stops, and a spinner
  (`Spinner`, `.animate-spin`, `.loading-spinner`) does not turn at all.

## Focus

- **Keyboard ring:** a 2px `accent` outline, 2px off the control, on `:focus-visible`
  only, so a mouse click shows no ring.
- **Where:** a base rule in `index.css` gives it to every `button`, `a`, `input`,
  `select`, `textarea`, `summary`, `[role="tab"]` and Tab-stop `[tabindex]`, and
  `.focus-ring` carries the same ring for the shared components that name it. A
  `focus:outline-none` utility cannot hide it. A `tabindex="-1"` target (`<main>`, a
  dialog panel) is focused by script, not by Tab, and gets no ring.
- **On the spine:** the light accent is the band's own colour, so a control in the
  bar also gets a 2px `on-spine` ring inside the outline.
- A `ListSheet` clips nothing, so a focused row's ring shows in full on every
  engine; its first and last rows round their own outer corners instead (see
  below).

## Components

### The bar (the spine)

One bar holds the pages, in this order: Home, Accounts, Activity, Plans, Forecast. Each tab is a link with
the page's icon and its title. `Navigation` and `BottomNav` (`frontend/src/components/`) draw it from one
list, `NAV_TABS`, and only one shows at a time.

- **From 768px it is a band across the top** (`md`), 64px tall: the wordmark, the five tabs, Add and the avatar menu. Its
  contents line up with the page under it, and are 8px apart, 24px from 1024px. Where a large text size leaves the tabs
  no room, their strip scrolls, and the current tab is scrolled into it.
- **Below 768px it is a band across the bottom**, 64px plus the phone's bottom inset, and there is no band on top. A
  tab has its icon over its name in 11px. Add is at the right end of the row.
- **Add** (`AddButton`) opens the form for a new entry over any page. It is in the bar on every page from the first paint, for everyone,
  in `add` with `on-add` text and the glow. On top it is a plus and the word "Add", 44px tall. On a phone it is a 48 by 48px
  plus named "Add entry", in px so a larger text size takes nothing from the tabs. While it has the focus it keeps the glow around its ring.
- Everything that leaves room for a bar changes at the same 768px: the page's padding, the toasts and where a scroll stops.
- **Solid `spine` background.** Inside it, `ink`, `body`, `muted` and `line` are re-pointed to the on-spine values.
- **The current tab** has a soft fill, white at 17%, with an edge of white at 28% (`.nav-mark`, `spine-mark`), `on-spine` text and
  weight 600 against 500. On a phone the fill is behind the icon. No underline and no shadow. The fill slides to the new
  tab along the bar, as in a strip (`SelectionPill`). The others are `on-spine-muted`, and while pressed have the same fill at 8% (`.nav-press`). One account and a Household mark Accounts; a tag's page marks nothing. The
  wordmark goes to Home and is never marked.
- **The avatar menu** holds the name, email and currency, then Settings, the theme switch ("Dark theme" or "Light theme",
  whichever it would turn on) and Sign out. It is in the band on top. On a phone the frame (`Layout`) draws it
  at the end of the page's title line, once for every page, so it is there while a page loads or fails; it scrolls with
  the page. On Settings it has the current tab's fill, and says so to a screen reader. The menu opens on `<body>`,
  outside the band, so it has the document's values.
- **Behind the clock.** The installed app runs under the phone's status bar, so on a phone a strip of `spine` stays at the
  top, as tall as the top inset. It has no height in a browser tab.

### The rest

- **Button, four variants:**
  - **primary:** spine fill (`accent`), `on-accent` text, 600.
  - **secondary:** transparent background, `line-strong` outline, ink text.
  - **quiet:** text only.
  - **danger:** red-pencil outline.
  - The one radius. Height 44px on coarse pointers.
  - **`pending`:** the button's request is running. It shows `pendingLabel` ("Saving…") in the same width, keeps
    focus, and takes no press (`aria-disabled`, not `disabled`).
  - **`saved`:** the request worked. It shows a check and "Saved" (or `savedLabel`, such as "Paid") in the same
    width, and pulses once. `pulses={false}` leaves the pulse out where it is no success of this press.
  - **`iconOnly`:** the words are its name only, with a spinner while `pending` and a check once `saved`.
- **Field:** underline only, `line-strong` at rest, spine on focus.
- **Selection rule:** a choice is marked by a quiet fill, a 1px `line-strong` edge, `ink` text and
  weight 600 against 500, so colour is never the only sign. Never the primary's fill, an underline, a
  shadow or a glow.
  - **In a strip** (`.seg-strip`: `sunken`, the radius): the choice is filled with `pill`, which slides
    to the new choice (`SelectionPill`, `.seg-pill`). For a few choices that belong together, such as
    Month and Year, and for tabs. The due list's strip stays square, because it runs edge to edge inside
    its card and has no corners of its own. The tabs in it keep the radius.
  - **On its own** (tag and filter chips, the pager's current page, a chosen account row): filled with
    `sunken`, since `pill` is the colour of a light panel.
  - Unselected (`.seg`): transparent, `body` text; hover turns the text `ink`.
  - Corners are the radius; account rows are square. The edge is an inset shadow, so it takes no room.
    A choice with a border of its own turns that border `line-strong` instead.
  - The rule is keyed on the class `.seg.is-selected`, never on an ARIA attribute.
- **Parts that mark a choice (`frontend/src/components/`):**
  - `SegmentedControl`: one choice of a few, a `role="group"` of `Segment`s. `strip` puts them in a strip.
  - `Segment`: one pressable choice (`aria-pressed`), also for toggles that allow several, such as tags.
  - `Tabs` and `Tab`: a strip of `role="tab"`. One Tab stop; Left, Right, Home and End move and show the
    tab at once.
  - `Swatch`: a colour choice. It keeps its own fill and is ringed in `ink`.
  - `selectionClass` (`frontend/src/utils/selection.ts`): for a control that marks its choice another
    way, the pager's current page (`aria-current="page"`) and the account list's rows.
- **Switch (`Switch`):** a setting that is on or off. A checkbox with `role="switch"` in a label with a round track:
  Space turns it, Enter does not. While it saves it is read-only and keeps its focus. The track is 44 by 24px at every
  size. On touch the label around it, which is what is pressed, grows to 44 by 44px. Its `label` can stand beside it, and
  pressing those words turns it too.
- **Slider (`Slider`):** a figure chosen along a line, for a rough choice between two ends. React Aria's own, moved by dragging,
  by pressing the line, or with the arrow keys, Home and End. Its thumb takes presses on 44 by 44px and is drawn as a 24px round
  knob in `accent`, which carries the focus ring. The line is `line-strong`, with a mark at the usual value. It
  moves at once, with no transition. Its value is said in words ("10% less"), on the page and to a screen reader, and its two
  ends are named under it. A saved value between two steps shows as it is until the slider moves, and then goes to a step.
- **Menu (`Menu`, `MenuLink`, `MenuAction`):** a button and its list of actions, used by the user menu
  and on an account's page. `iconOnly` is for a button that shows only an icon, which then takes the menu's name.
  It opens on `<body>`, moves with the arrows, closes on Escape or an outside press and gives focus back.
  A choice runs once the menu has closed, so a dialog it opens keeps the focus.
- **Shared dialog (`Dialog`):** the one pop-up, a panel over the dimmed page, drawn on `<body>`. Every form,
  question and actions pop-up uses it, and none has focus, Escape or backdrop code of its own. Its rules:
  - It has a role and a name. Focus goes in, stays in and returns to what opened it.
  - Escape acts on the top layer only, once. A question that is working ignores Escape and an outside press.
  - **`values` is what it holds that can be lost**, from `useUnsaved` (`frontend/src/components/unsaved.ts`), or `null`
    for a window that holds nothing. It is required, so no window can forget it. The window's own Close and Cancel call
    its `close`, a button that opens another window in its place goes through its `ask`, and `onClose` is for the app
    alone and never asks.
  - **It asks before a change is lost:** "Close without saving?", "What you changed here isn't saved.", with "Keep
    editing", which has the focus, and "Discard changes". Close, Cancel, Escape, an outside press where that closes the
    window, another window in its place, Back, Forward, a link, and View or Edit in a toast all ask, once for each try.
    For reloading or closing the tab the browser asks in its own words.
    The second press of a double one never answers it, nor lands on what it covered. Moves in quick succession are one,
    to the farthest page.
  - **A change** is something the person did that leaves the window holding something else than before it. Starting
    values, loading data, an opened list or section, a search and a tick that confirms don't count, and neither does a
    change taken back by hand, an amount written another way (1500.00 and 1500), or what the save would leave out, such as
    the terms of a loan once the account is of another type. A refused entry or payment opened again from its toast
    counts from the start.
  - It doesn't ask about what has been sent, but it does about what is typed after that. A refusal makes it all count
    again. It doesn't ask after a save, when the app closes the window itself, or when the session ends: a window that
    closes once it is saved takes its question with it.
  - Whether an outside press closes it is set for each pop-up.
  - **On a phone, below 768px, every window but a question is a sheet:** at the bottom, as wide as the screen, as high as its content
    and at most 92% as high as what is seen. A question stays in the middle. Crossing 768px changes the place at once, and nothing else.
  - **The head** (`DialogHead`) is one for all: the handle, on a phone only, then the title and the X at its end, named
    "Close", over the title's first line. A question has its own two buttons and no X. On a phone the head
    never scrolls away, and every window has its Close there, the X. The handle is for a finger: a screen reader and the keyboard don't find it.
  - **The sheet of an account list** has the same X in its head, and keeps its Done, and Clear where it has one.
  - **It is dragged closed by its head,** and by nothing else in it, so scrolling, a list, a chart or a slider never closes it. That is
    the same as its X: it asks if something would be lost, and does nothing while the window is `busy`. Only the first finger
    counts, and a drag that is cut short closes nothing. A mouse or a pen does the same in a narrow window.
  - **A sheet fits what is seen** of the window, so a phone's keyboard covers neither its head nor the field in use. The toasts that
    came since it opened have room at its end, that of the folded stack, until it closes (`sheetPlace.ts`).
  - **The page can't be scrolled or pulled from a sheet,** nor reloaded by a pull: what scrolls in it keeps that to itself.
  - **While something in a sheet is pressed it keeps its place** (`heldPress.ts`), and the second press of a double one never lands on a
    sheet that has just opened (`doublePress.ts`).
  - What a sheet needs once it is there is in a file of its own (`sheet.ts`), which comes after the page. Until then a sheet is closed by
    its buttons.
  - The page behind cannot be reached or scrolled, and keeps its place. Leaving the page closes the pop-up.
  - Layers: dialogs above the bar, toasts above dialogs, a question above both. A toast stays readable and
    pressable over a dialog, and dismissing it gives the focus back to the dialog.
- **Adding an entry** is one form, in the app's frame (`EntryForm`, `useEntryForm`), so it opens over any page and the
  page under it stays: a button spreads `useEntryForm()`. Edit on a refused new entry reopens it there too. A change of
  an entry opens on Activity or on the account it was opened from. Only one of them shows at a time.
  A press always answers at once: the pop-up shows the form's outline until its file, the accounts and the categories
  are there. If one can't be had, it says so with Reload or Try again. A person with no account to add to gets a
  message with a link to Accounts (`EntryFormWait`).
- **Saving an entry** (`useEntrySave`). The button says "Saving…" from the press, and nothing says "Saved" before the
  server's reply:
  - **Saved within 400ms:** the button says "Saved" and pulses, and the form closes 480ms later. A toast then says it too.
  - **No reply after 400ms:** the form closes and the toast goes on, "Saving…" and then what the reply says.
  - **Refused within 400ms:** the form stays, with everything in it and the reason. There is no toast.
  - **No answer within 400ms** (offline, a dropped line, a server error): the form stays, says so and takes no changes,
    because the entry may have been saved. Save sends the same request with the same key, so it can't be made twice.
    Closing hands it to a toast, "Not confirmed".
  - The form takes one press and no changes while it saves. "Save, add another" stays open instead: it clears what was
    sent, keeps what was typed since, and says "Saved" on its own button for 1.6 seconds.
  - **Refused after something was changed for the next entry:** the form keeps the next entry and says nothing of the
    last one, which goes to a toast, "Not saved", with Edit and Discard. While a next entry is in the form, Edit in a
    toast asks before it takes that entry's place.
  - With animations off the words are the same, and the form closes as soon as the reply is there.
- **Toast (`Toaster`):** one for each save. The first line is its state ("Saving…", "Saved", "Deleting…", "Deleted", "Not
  saved" or "Not confirmed", and "Installment plan saved" for a plan) with a spinner, a check or a warning icon. The
  second is the description and the amount, or why it failed. It arrives once, and after that its words change in place.
  "Saved" goes 6 seconds after it could first be seen. The others stay until they are settled. Four show at most.
- **Ledger and Row:**
  - The sheet is leaf, with the radius, one `line` border and the panel shadow.
  - Rows are ruled, radius 0, but for the sheet's corners.
  - Amounts are right-aligned on one column edge.
- **`ListSheet` and `Row` (`frontend/src/components/`):**
  - `ListSheet` is the sheet: leaf (`surface`), the radius, one `line` border and the
    panel shadow. It clips nothing; its first row rounds its top corners and its last row
    its bottom corners to the sheet's inner radius (12px less the 1px border,
    11px), so a row's hover or state background stays inside the sheet's corners.
    Hook: `data-testid="list-sheet"`.
  - `Row` is one line on it: an `<article>`, radius 0 but at the sheet's corners, with a 1px `line` rule under
    every row but the last. The title (`text-base`, 600) with its badges (a saving
    state), its tags and one meta line (`text-xs`, `muted`, cut to one line, led by the
    row's status word when it has one) sit on the
    left; the row's own controls sit in the trailing area; the amount sits last in its
    own right-aligned slot, so the amounts of a sheet share one right edge.
  - Content that needs a line of its own (a description, a warning, a decision such
    as an installment's auto-post review) is another meta line under the first, and
    wraps. A row with no opener (another member's limited entry) wraps its meta lines
    instead of cutting them, so every fact it carries stays readable.
  - Tags share the title line but never take it over: the title keeps at least 96px
    (or all of itself when shorter), and the row shows the tags that fit after it and
    any badges, then a "+N" chip-button for the rest. "+N" names the hidden tags in
    its label and opens a line under the row with their chips, without opening the
    row. The fit is measured before paint after every render (so a new title or a
    saving badge refits at once) and again when the line resizes.
  - A row with one meta line is 56px between rules on desktop and 64px on a phone,
    whatever badges, tags or controls it carries. `wideMeta="when-covered"` lets a phone
    row be taller only while a state under its title has no room beside its buttons.
  - Hooks: `data-testid="row"` (fixed; callers cannot replace it), `row-meta` (one per
    meta line), `row-badges`, `row-tags`, `row-tags-more`, `row-actions` and
    `row-amount`. What a row lists is
    `data-row-kind` (`limited-entry`, `pending-row`). Click, keyboard and ARIA
    attributes pass through to the `<article>`.
  - Used in a budget's details and the "Usual spending" window. Activity and Plans' Recurring and Wishlist
    tabs have rows of their own (see "A list of entries", "The due list" and "All recurring entries"). A budget is a `.card` that opens in place and a savings goal a
    row with a handle (see "Budgets" and "Savings goals").
  - Home's quick balances are account lines on their panel, ruled with
    `line`, figures right-aligned, with no fill of their own (see "Home's parts"); in the
    window that edits them the Add account list sits under a rule, not on a fill.
- **Status, as a dot and a word (`StatusText`, `frontend/src/components/StatusText.tsx`):**
  - An 8px `rounded-full` dot in the status colour, then the word in the same colour,
    13px 500. No fill, no border: the state never pulls focus off the amount.
  - `tone` is `danger`, `warn`, `ok` or `muted`. The dot is `aria-hidden`; the word is
    what is read out. Hooks: `data-status` (the tone), `data-status-dot`,
    `data-status-word`.
  - The states: Overdue (`danger`); Due today and Not reviewed (`warn`); Posted, Fully
    paid, Charged (a card charge already taken, waiting to post) and Auto-post on
    (`ok`); Pending, Planned and Auto-post off (`muted`).
  - The word is never cut: it does not wrap or shrink, and on a `Row` it leads the meta
    line (`status`) outside the text that is cut, so the facts after it are cut instead.
  - An action on a state (Mark paid, Charged, Posted) stays a secondary `Button`.
  - "Overdue" and negative balances are the only red text.
- **Forecast chart (`BalanceChart`, `frontend/src/components/forecast/`):**
  - The balance at the end of each day as a line in steps, and under it money in (up) and money out (down) by day, week or
    month. It is the one file that imports Recharts, whose animations, tooltip and keyboard are off, and it loads on
    demand. `ChartSpace` keeps its place meanwhile, or offers Try again. The bars, the reading of days and the height
    are the caller's to give.
  - Colours: the line, the dot and its label are `ink`, zero is `line-strong`, other steps are `line`, below zero is
    `danger` at 8%, and a dot below zero is `danger`. In is `ok` and Out is `line-strong`. The key names all three, and
    direction and shading say the same as the colours.
  - **With usual spending** the scheduled balance stays the solid line. The balance with usual spending is a dashed line in
    `muted`, over a band of `muted` at 20% from the low to the high end of the likely range. Solid, dashed and shaded
    differ without colour. The key then says "Scheduled", "With usual spending" and "Likely range" in place of "Balance". The scale
    has room for all three, the bars stay scheduled items only, and turning it on or off redraws at once.
  - The dot is `danger` when the schedule goes below zero, and `warn` when only the estimate does.
  - Dates and amounts are 13px `muted`, and there are fewer of them when they don't fit. Steps are 1, 2, 2.5 or 5 times a power of ten.
  - The low point's label goes above, below, left or right of its dot, the first place clear of both lines, the dot
    and the edge, and is left out when there is none. It may lie on the band.
  - A period longer than 90 days has its dates at the starts of months. The server says whether the bars are by day, week
    or month, and their title says which.
  - 248px high on a phone and 304px from 768px, with 144px of bars. It fills its panel.
  - **Small (Home, see "Next 60 days"):** 176px high with three amounts at the side, and without bars, the low point's
    label, days to read and a Tab stop. It is a picture with a name, and it isn't wiped in.
  - One Tab stop: Left, Right, Home and End read the days, Escape clears, and Up, Down and the Page keys scroll the page. A
    mouse reads the day under it, a tap keeps its day, and a finger reads days sideways and scrolls up and down.
- **The fixed line (`DayLine`, the same folder)** stands above the chart in place of a tooltip: the day, its balance
  and up to three of its items, then "and 4 more". It keeps one height for every day. A screen reader hears it on a key
  or a tap, not as a mouse moves. With usual spending it says both balances: "Scheduled ₱1,200.00" and "With usual spending
  about −₱3,400".
- **Forecast's sentence (`ForecastSentence`, the same folder)** says whether money runs short, before any figure:
  - "Short now", "Will run short on Mar 28" or "On track", with a warning or a check beside it, then what happens, when
    income comes and the largest bills. Every other currency that goes below zero is named under it, and a forecast of
    one account says "before overflow".
  - **Red and "will" are for what is scheduled. Amber (`warn`) and "could" are for when only the estimate goes below zero:**
    "Could run short: about −₱3,400 on Mar 28", with a warning in a circle. Both come from the server's fields, never from
    comparing the lines. A likely range that dips below zero is no warning, and the page stays "On track".
  - An estimated amount has "about" by it, or is an end of a range, and is in whole units (`formatWhole`). One below zero
    never reads as zero. Scheduled amounts keep their centavos.
  - It takes the server's rows and works nothing out, so any page that has them can show it. Its card keeps the height of
    a usual shortfall, also while it loads. Amounts have their centavos and never break over two lines.
- **Usual spending (`UsualSpending`, the same folder)** stands under the chart: the switch "Count usual spending", then what is
  counted and the likely range in words, or "Everyday spending isn't included." It has no switch when there is nothing to
  count, and says why. The switch answers at once and is saved behind (`useUsualSpending`), as one choice for the person, in
  every currency and on every page that shows a forecast. Its place is as tall on, off and while the page loads.
- **The "Usual spending" window (`UsualWindow`, the same folder)** opens from "Adjust", beside that switch, which is disabled
  while the switch is off. It is about one currency: the month's total, the slider, the categories with their switches, the
  one-off buys, the monthly repeats, what was chosen before, and what isn't counted.
  - All of it is a draft until "Use this": nothing is sent and the page behind stays as it was. Then only what changed is
    saved, one after the other, and the forecast is read once. If one fails the window stays, and trying again sends the rest.
    What failed may have gone in all the same, so it is always sent again.
  - Opened again before the forecast is read after a save, it shows its loading shape until the new figures are in.
  - "Use this" and Reset stay in view while the rest scrolls (`.dialog-fit`: the window is never taller than what is seen
    of the screen, and its middle scrolls).
  - Under the total there is room for "The exact total shows after you press Use this.", so what is pressed stays put.
- **The table that follows the chart (`ScheduledItems`, the same folder)** is the chart's full reading:
  - On a phone each item is two lines: its name and amount, then its date, account and the balance after it. Nothing
    scrolls sideways. Eight items show, then twelve more at a press.
  - The date is the button: pressing it, or anywhere on the item, chooses its day in the chart and the line. A day chosen in
    the chart marks its items and shows the hidden ones. A mouse passing over marks only those that show. Escape clears
    from either. The page never scrolls by itself.
  - **Past 90 days the items are in their months.** Each month with items is one button, 44px tall at least: "April 2027",
    how many items, and its money in and out, added up from its items. All are closed at first. An open one shows all of its
    items, several can be open, and there is no "Show 12 more". A tap or a key on a day, or a press on an item, opens the
    day's month. A mouse passing over opens none. Another period, currency, account or tag closes them, and a refresh
    doesn't. Opening and closing are instant.
  - The bills an account can't cover (`FundingShortfalls`) and the overflow pulls (`OverflowPulls`) show all they have. Past
    90 days each starts with eight, then twelve more at a press (`useShowMore`), and its title says how many there are.
- **Forecast's periods** are one strip: "30 days", "60 days", "90 days", "6 months" and "End of 2026", always this year by the
  date in the Philippines. On a phone it says "30d", "60d", "90d", "6 mo" and "End 2026" at 13px, with the full names for a screen
  reader, and the currencies beside it are a list (`Select`), so all of it is one row at 360px. A date of another year shows its year.
- **Account dropdown (`AccountSelect`, `frontend/src/components/AccountSelect.tsx`):**
  - Picks one account. The closed trigger is a field: an underline and no box, showing the
    chosen account as a row shows it (logo, name, bank line, currency), then a Phosphor
    caret. With no choice it shows the caller's placeholder (default "Choose an account"). The closed field keeps no room for a logo that isn't there, so its words start at its edge.
  - The open list has a search box ("Search accounts or banks"; it matches the name or the
    bank, ignoring case and accents), then the rows grouped by type (Debit, Credit,
    E-wallet, Cash, Loan, then a Shared section) under headings that stay in view while
    their group scrolls. With more than 8 options and no search, a Recent group heads the
    list: the chosen account, the user's recent picks, then the pinned main account.
  - A row, 44px tall at least: the bank logo in a 44×16 slot on the left (the cash mark
    for cash, nothing for an account with no bank), the name (14px, 500) over a second
    line with the bank name and type (`muted`, 12px), a credit card's network logo, the
    currency (`muted`), and a check in the last slot on the chosen row. Same-named rows
    get "(1)", "(2)" on their second line.
  - Selected: the selection rule on its own (`selectionClass`: `sunken`, the edge, ink 600), square, and the
    check. Focused (the active row the arrow keys move, which Enter picks): a 2px `accent`
    outline inside the row (`.account-option.is-active`), so a selected row keeps its fill.
  - Desktop: a popup under the trigger (over it when there is more room above),
    with the radius and the overlay shadow. Phone (a coarse pointer under 640px): a bottom sheet
    with the field's name, the search box, the rows and a full-width Done.
  - It portals into its dialog's overlay host (`OverlayHost`), else the body. Each row's
    accessible name is "name, bank, type, currency".
  - Hooks: `data-account-select-trigger`, `data-account-select-popup`,
    `data-account-select-sheet`, `data-account-option`, `data-account-id`,
    `data-account-group`, `data-account-group-heading`.
- **Short list (`Select`, `frontend/src/components/Select.tsx`), STU-999:**
  - Picks one of a few choices, in place of the browser's own select: a currency, a status, a tag. For an account use
    `AccountSelect`, which has groups, logos and a search. For two or three choices that fit side by side use
    `SegmentedControl`.
  - The closed field is underlined (`select-field`) with the chosen words on one line and a caret. Words that don't fit
    are cut, and the `title` has them whole. On touch it is at least 44px high, with 16px words. In a bar it is as wide as
    the chosen words need.
  - The open list is a panel with the radius and the overlay shadow, under the field, or over it when the rows don't fit
    there and there is more room above. It is at least as wide as the field, at most 320px high, 8px from the sides, and
    scrolls inside. Rows are 44px on touch, long words wrap, and the chosen row has the selection rule and a check. On a
    phone it is the same list, not a sheet. It opens and closes at once, and the caret doesn't turn.
  - A press outside or Escape closes only the list, and does nothing else. So does another address, another width, and a
    window or question that opens. The focus goes back to the field.
  - A value that no row has shows "Loading…" while the rows are on their way (`loading`), and "Not in this list" after
    that. It is kept until another row is picked. Give "nothing chosen" a row of its own, with `''` as its value.
  - The field's name is its label (`label`), and the chosen words are read after it. A filter whose visible label is
    shorter passes it as `shownLabel`.
  - Home asks for this file once it is drawn, so that it isn't in Home's script (`CurrencyControl`).
  - Hooks: `data-select`, `data-value` and `data-select-words` on the field, `data-select-label`, `data-select-list`.
    Tests go through `frontend/e2e/support/select.ts`.
  - Every form's fields are underlined: text fields take `input-field` and lists `select-field`, with no boxed look. A locked one
    is faded and doesn't open, and the reason stays beside it. A refused one is marked (`invalid`), is described by the
    message and takes the focus, and another pick clears all three.
  - A line that belongs between the label and the field goes in `note`.
  - A pick counts as a change to its form. A list that acts at once, such as a person's role, keeps showing what is
    saved until the yes.
- **Account filter (`AccountMultiSelect`, `frontend/src/components/AccountMultiSelect.tsx`):**
  - Picks several accounts (Activity's Accounts filter, a savings tracker's accounts
    and a budget's accounts). The closed trigger is the same field, showing up to three
    stacked logos of the chosen accounts and their count ("3 accounts"), or the caller's
    empty text ("All accounts", or a muted prompt for a field that needs one).
  - The open list is the dropdown's: the same search, Recent group (D4) and rows, each
    with a native checkbox, and an "Only" button (named "Only <account name>") outside the
    checkbox's label that keeps that account alone. Each type group is a fieldset whose
    legend holds the group's checkbox ("All Debit"; partly checked when some are, and
    scoped to the rows the search matches), its count ("2 of 4") and a collapse toggle.
    A footer holds Clear and Done. Changes apply as they are made; the popup is not modal.
  - An id the caller holds that is no longer offered stays chosen, as a name-only row the
    user can clear.
  - Desktop: the dropdown's popup. Phone: the same bottom sheet, with Clear and Done.
  - Hooks: `data-account-select-trigger` with `data-account-multi`,
    `data-account-multi-logos`, `data-account-multi-value`, `data-account-option`,
    `data-account-check`, `data-account-only`, `data-account-group-check`,
    `data-account-group-toggle`, `data-account-group-count`, `data-account-select-clear`,
    `data-account-select-done`.
- **Empty state (`EmptyState`, `frontend/src/components/EmptyState.tsx`):**
  - The sentence that says what is missing (`text-base`, `body`), then one primary
    `Button` for the next step. Left-aligned on the page, with no card chrome.
  - Someone who cannot create here (a viewer with no account of their own, or none
    they can add records to) sees the sentence alone.
  - The sentence and its action arrive together: a list whose action depends on the
    caller's accounts shows no empty state until the accounts have loaded.
  - Used by Accounts, the Budgets and Savings lists and Forecast. A filter or search that
    matches nothing ("No accounts have this tag.") is a result, not an empty list, and keeps
    its own line.
  - Hook: `data-testid="empty-state"`.
- **Empty and failed panels (`PanelMessage`, `frontend/src/components/PanelMessage.tsx`):**
  - Inside a panel: a tile with an icon, a title, one line under it and at most one button,
    centred. Used by the lists of recurring entries and of the wishlist.
  - Nothing yet: "No bills yet" with "Add a recurring entry", and "Nothing on the list" with
    "Add an item". Nothing found: "No match" with "Clear filters". A read that failed:
    "Couldn't load …" with "Try again", as an alert.

### The library

Buttons, tabs, segments, switches and menus are drawn with React Aria (`react-aria-components`, Apache-2.0,
pinned to an exact version), which gives them their keyboard, focus and screen-reader behaviour. The pop-ups follow.

- Pages use our parts in `frontend/src/components/`, never the package. A part imports from its own path,
  such as `react-aria-components/Button`, so a page loads only what it shows.
- shadcn/ui's React Aria versions are the starting point, changed to our classes and names (see "Library
  names"). Its helper packages (`clsx`, `tailwind-merge`, `class-variance-authority`, `tw-animate-css`), its icons and its
  font are not used.
- Our class names carry the look, never the library's own attributes, except to show focus and a disabled switch.
- A press on one of these controls does not reach React handlers on the elements around it. A parent that must hear
  it listens in the capture phase.

### Component inventory

The shared components later tickets add. Each is marked planned until its ticket lands.

| Component | Status | What it is |
|---|---|---|
| `Button` | built | the four variants above, one component for every action: `frontend/src/components/Button.tsx` (`buttonClass` styles a link as a button) |
| `SegmentedControl` / `Tabs` | built | the selection rule, shared by every tab and segment (see above) |
| `Switch` | built | an on or off setting (see above) |
| `Slider` | built (STU-992) | a figure chosen along a line (see above) |
| `Menu` | built | a button and its list of actions (see above) |
| `Dialog` | built | the one pop-up (see its rules above); `ConfirmDialog` is the question on it |
| `PageHeader` and `.page` | landed (STU-685) | every page's title row and container (see Page, under Spacing) |
| `ListSheet` and `Row` | landed (STU-681) | one leaf sheet with ruled rows, figures on one right edge (see below) |
| `StatusText` | landed (STU-692) | status as a dot and a word (see above) |
| `EmptyState` | landed (STU-692) | an empty list's message and its one action (see above) |
| `AccountSelect` | landed (STU-818) | the account dropdown: pick one account, with bank logos (see above) |
| `Select` | built (STU-999) | a short list to choose one of (see above) |
| `AccountMultiSelect` | landed (STU-820) | the account filter: pick several accounts, with bank logos (see above) |
| `Icon` | built | Phosphor Regular at 20px, `currentColor`: `frontend/src/components/Icon.tsx`, the one icon path (see Icons) |

## Home's lead

One panel on the dark ground of the bars (`.spine`), so its ink, muted text and rules take the on-spine values in both
themes. Money in and a figure below zero take `on-spine-ok` and `on-spine-danger`. It reads in this order:

1. **Current liquidity**, the page's leading figure: all the money that can be used now.
2. How it has moved.
3. What it counts.
4. **Net worth**, beside the first figure from 768px and under it, with a rule between, on a phone.
5. How it has moved, with an arrow up or down.
6. What is owed on cards and loans.
7. What net worth doesn't cover.
8. Under a rule, the period's In, Out and Net: one line from 768px, three rows on a phone.

From 768px to 1023px the two figures' columns are equal and closer together.

A figure is never cut or wrapped: one too long for its place gets smaller, and current liquidity stays the larger. A
sentence on one line gets smaller only down to 12px, and past that it wraps.

**The words for a change since a date.** The change is in whole units, halves going up in size. The day is written only
when it is a year ago; before that the compared day ends the first month on record.

- "Up ₱84,507 (32%) since Mar 12, 2025", or "Down …"
- "No change since Mar 12, 2025", when the change rounds to zero, with no arrow
- The percentage is left out unless both ends are above zero, and reads "(under 1%)" below one percent.
- "Can't compare with Oct 2025. An account was closed with a balance left." (or its currency was changed)
- "Household-only accounts not included", under a figure that holds accounts its change doesn't

A line shows only while the comparison and the balances on screen give the same figures, and its place is kept while
there is nothing to say.

## Home's parts

Under the title and its pickers, from top to bottom: the notice about figures that couldn't be refreshed, the lead,
**Due next**, **Quick balances** and **Budgets**, **Next 60 days**, **Month end** and **Card charges**. Each of the two
pairs is side by side from 1024px and one under the other below that.

**Every part under the lead** is a `HomeFrame` (`frontend/src/components/home/HomePanel.tsx`): a `.card` with its title, a line under
it where it has one, and what it offers at the right end. The frame and the title are always there, so the page keeps
its order.

- **While its first read is out** a still outline holds the part's room.
- **When that read fails** the part says so in its own place ("Couldn't load budgets"), with "Check your connection
  and try again. Nothing you entered is lost." and Try again, and the other parts stay. The month's snapshot feeds the lead, Due next, Month end and Card
  charges, so each of those says it for itself.
- **When a newer read fails or is out** the last figures stay, unfaded.
- **With nothing in it** a part says what will show there.
- **What comes later than the figures** (a logo, "No limit set") has its room kept, so it moves nothing.

**Due next** is "The next 30 days. Subscriptions are in Plans.", with "All due" going to Plans' Recurring tab. Its
rows, their menu, details, forms and pulse are the due list's (see "The due list"), and a payment sends the same request
from either page. `frontend/src/components/home/DueNext.tsx` builds them from the snapshot alone.

- **What it lists,** once each and by day: what is overdue, bills, loans, money coming in, and moves between the
  person's own accounts. Subscriptions are left out. A card's closed statements are one row, which says how many earlier
  ones it holds and what its amount may leave out. A charge on a card is in Card charges.
- **The first five rows** show. "3 more in the next 30 days" under them opens the rest in place, and then says "Show
  fewer". The five don't move, the panel grows, and only the new rows are wiped in. Closing takes the button up and
  keeps it on screen. A closed list can't be reached with Tab or by a screen reader.
- **While it loads** a still outline holds the height of five rows.
- **With no rows** it says which: "No bills yet" with "Add a bill", "Nothing due with this tag in the next 30 days.",
  "Only subscriptions are due", or "Nothing left to pay".
- **A payment autopay couldn't post** has its line above the rows until it posts, with a link to it in Activity.
- **The forms and details** are a file of their own, fetched when a row is pointed at, focused or pressed. A press that
  waits for them, or for the list, opens only what the row still offers by then, and never something else in its place.

**Next 60 days** is what Forecast shows when it opens, smaller: the same request (`useForecastTimeline`) under the same
kept key, so each page shows at once what the other has read. `frontend/src/components/home/NextDays.tsx` holds its title,
its states and its room, and `NextDaysFigures.tsx`, a file of its own, puts Forecast's own parts in it.

- **Under the title** is the main account, or "All cash accounts" without one. Its name shows as soon as the forecast or
  the accounts have it. Its logo comes after the name, where its room is kept, so it moves nothing. When the server refuses
  the main account it is asked for once more without it.
- **The currency** is Home's for all cash accounts. One account's forecast is in the account's own, as on Forecast, and
  doesn't wait for Home's.
- **The sentence** is Forecast's (`ForecastSentence`), then "Everyday spending isn't included." when usual spending
  doesn't count, or "Rough guess: only 2 months of history" when it counts on one, then the bills that can't be covered from
  their funding account, in every currency, with "See details".
- **The small chart** has its key and three figures under it, and beside it from 1024px: "Lowest, about", the largest
  of them at `text-2xl` (Current liquidity leads here), "Now" and "On May 10, about". A screen reader hears the
  sentence's title and the lowest point as its name.
- **Usual spending** counts here when it does on Forecast. The switch is only there.
- **"Forecast"** and "See details" open Forecast with the tag chosen on Home.
- **While it loads** a still outline has the height of an ordinary forecast, and what comes later (the logo, the figures,
  the chart) takes the place kept for it. The chart's file is asked for after the figures. If that fails, "Couldn't load the
  chart" and Try again stand in its place, and the rest stays.
- **With too little to go on** it says "Not enough to forecast yet" and "Add your pay and your regular bills first."

**Quick balances** has a row for each chosen account, up to six, in the person's own order. The whole row links to the
account.

- **At the left** is the type's tile, the name (three lines at most), the type, the currency when it isn't the person's
  own, and the bank's logo. **At the right** is every line `tileLines` has for it: the balance, for a card or a loan under
  "Owed" or "Paid ahead", then what is due, unbilled and available, and who shares the limit. An amount never wraps.
- **"Edit"** opens a window, "Choose up to 6 accounts and put them in order." It is a file of its own, fetched when Edit is
  pointed at, focused or pressed. Closing it drops the changes. A save the server refuses is said in the window. When the accounts
  couldn't be read again, the last ones stay to choose from, under "Couldn't refresh. These are the last figures." with Try again.
- **With no account at all** it says "Start with one account", with "Add an account". With accounts and none of them chosen
  it says "No accounts chosen".

**Budgets** has up to five of the active budgets with a limit, those that are over first. The words, the amounts and the bar come
from the same functions as on Plans (`utils/budgetFigures.ts`, `BudgetFacts.tsx`), so both say the same, also with
something carried in or a missing rate. "5 budgets" counts all of them and opens Plans' Budgets tab. With none it says "No
budgets yet", with "Set a budget" once the accounts are known and one of them is the person's own, as on Plans (`canAllocate`).
The button's room is there before it.

**Month end** is what the rest of the month does to the cash there is now, in the currency the page reads in:
"Bank and shared accounts now", "Expected income", "Net flow to month end" and, the largest, "Cash at month end". They are the
server's figures. Under them a note says what they leave out, then "Closing balance by account", then the rates that were
used, because they are about these totals.

**Card charges** has a block for each card: its name and logos, what is left of its limit, months nobody recorded, and the
charges of the next 30 days. It is for reading only.

## Accounts

The title, with "Whose accounts" (Mine, Household), Filters and "Add account" beside it, or under it on a phone. Then the chip of
the chosen tag, net worth, the groups, the inactive accounts, how many show, and "Shared with me".

**Net worth** is the page's leading figure, in one panel: Net worth at 36px, then "Have" and "Owe" at 18px, one line from
768px. Have is every account but cards and loans, Owe is the cards and loans, and Net worth is Have less Owe. They add up
every active account the person sees, the same ones as Home's. Each currency has its own, picked with the currency
control. They don't follow the tag filter, and with a tag on the panel says so: "All your accounts, whatever the tag."
There is no panel when the list holds fewer accounts than there are.

**The groups** are panels, in this order, each left out when it has nothing:

| Group | Holds | Sum at the right end of its title |
|---|---|---|
| Bank accounts | Checking, debit and savings | Per currency |
| Cards and loans | Cards, the ones on one limit outlined together under their shared credit, then loans | "Owed", per currency |
| Wallets and cash | E-wallets and cash | Per currency |
| Shared | What isn't yours alone, of any type | None: "Manage household sharing" |

**A row** is one link to the account's page, and one stop for the keyboard. It has the type's icon on its tile, the logos
and name, the type and currency, and the balance at the right end in the words of the table below. In between:

| | From 768px | On a phone |
|---|---|---|
| Card | "₱43,738.25 available of ₱50,000.00" over a bar of how much is used, and what a planned payment brings it to | What is available |
| Loan | Payments left and Next due | The same, on a line of its own |
| Tags, "Not in Forecast", description, statement day | Shown | Only "Not in Forecast", after the currency |

A row keeps its height when these figures arrive, fail or are asked for again. A card's place is 64px high from 768px,
with room for a planned payment on two lines, and the figures above the bar stay on one line, smaller if they must be.
When they can't be read the row says so in their place, and the message with Try again stands above the groups.

**A Household** is the other side of the switch, with an address of its own, and read-only. Its accounts are the same
rows, without a link, and without credit, payments, a description or "Not in Forecast". Which Household it is stands
under the title. With none, it says "No one shares with you yet".

## An account's page

One page for every type, in this order: the link back to Accounts, the title line, the balance panel, a card's
Statements or a loan's Payments, then Activity. The titles of these parts are `text-xl`.

**The title line.** The type as an icon on a tile, the logos and the name (it wraps, and is never cut), then the type's
name, the currency and the role. Beside them, or under them on a phone: the tags, "Not in Forecast" and the status. The
actions are one menu, "Account actions", at the right end, and beside the avatar on a phone. It holds only what the
person may do, and is left out when that is nothing.

**The balance panel** is one panel on `.spine`, as Home's lead is. The balance is the page's leading figure: 34px on a
phone and 44px from 768px, on one line, smaller when it doesn't fit. What belongs beside it is under it on a phone, with
a rule between: a card's Available, Limit, how much is used with a bar, and what is held for installments; a loan's Next
due and Payments left. When one of these can't be read, it says so there and the balance stays.

**The words for a balance:**

| Account | Below zero | Zero | Above zero |
|---|---|---|---|
| Card or loan | "Owed" ₱6,261.75 | "Owed" ₱0.00 | "Paid ahead" ₱500.00 |
| Any other | "Balance" with a minus, in `on-spine-danger` | "Balance" ₱0.00 | "Balance" |

What is owed has no minus and no red: owing on a card is not an error.

**"Not in Forecast"** marks an account whose balance shows but isn't counted. Its page says so under the balance: "Its
balance isn't counted in Forecast or in the month-end figures."

**A statement** is one line that opens in place on its charges and on what is behind its figures. The current cycle is
first. Past the sixth closed one, a paid statement with its usual dates waits behind "Show … older". Each line's own
actions are in its menu.

**Activity** has the rows of "A list of entries" (`AccountTransactionList`), as this account sees them:

- The table has no Account column, and a transfer says "To GCash" or "From GCash" under its description. On a phone every row has its date,
  then the other account, on the second line. An entry that may be changed opens in the form from here, not in its details, so a row on a
  phone also says "Posted Mar 14" and "Reconciled", on a line of their own that wraps, and "Original $8.50" or "Projected ₱1,200.00" under
  the amount.
- The amount is this account's side, "+" for all that comes in, with what it is under it: "incl. fee ₱25.00" where the account pays the fee,
  and a sentence with "Sent $80.00" or "≈ $120.00", whose effect here isn't known. On a phone these have the row's whole width.
- There are no days and no totals, because a total of one account's side would mean something else.
- While the list is read again the line above it says "Updating...", and no row opens.

## A list of entries

Activity's list (`EntryTable` and `EntryDays` in `frontend/src/components/transactions/`). What a row says is decided once, in
`entryFacts.ts`, and both read it. Only one of them is on the page at a time.

**A table from 768px,** with the headings Date, What, Account, Category and Amount, on one panel. A row is 56px between rules,
and taller when it has a second line:

| Column | First | Under it, when there is one |
|---|---|---|
| Date | "Mar 28", with the year when it isn't this one | "Posted Mar 30", when it was posted on another day |
| What | The category's tile, the description, the tags, then "Pending" or "Planned", or "Saving…" or "Deleting…" | "Rent (Monthly)", the recurring entry it came from, and "Reconciled" |
| Account | The account with its logo, or both of a transfer | "by Ana L.", when someone else entered it |
| Category | The category's name | "Fee ₱25.00" |
| Amount | The amount, with "+" on income only | The original amount and the projected one, in their own currencies |

**Days on a phone:** the rows stand under "Today", "Yesterday" or "Mar 28". A row is the tile, the description and the amount,
then one line with the account, the person, the category and the fee. That line is cut at its end when it is too long. The
rest is in the details.

**A day's total** is the posted income less the posted expenses of the rows under it: "−₱1,250.00", "+₱500.00", or "₱0.00"
when both are equal. It is added up in whole centavos (`utils/dayTotals.ts`).

- Transfers and their fees, entries that aren't posted, and an entry whose save is still under way are left out. A row that is
  being deleted counts until it is gone. A day with nothing to count has no total.
- Every currency has its own total, the default one first. They are never added together.
- A day that is cut by the pages has no total: the first day of any page but the first, and the last day while more follow.
- One line under the list says so: "Day totals add up the posted income and expenses listed. Transfers aren't counted."

**The amount is never cut or wrapped.** The other columns give way. The category's colour is never the only way to tell it.

**Nothing is faded.** A word says what is under way, and all text is at least 4.5 to 1.

**Someone else's entry that is seen in part** shows its day, name, account, person, category and amount, and nothing else.

**Scheduled** has the same two forms with the due list's rows and actions, and its days have no totals.

**The toolbar** has the search, Month and Year, the stepper and Filters. On a phone the search has a line of its own, and Month
and Year are in the window, as "Period". **Filters** is a dialog. Every choice in it applies at once, and "Show results" only
closes it. Under the toolbar, while a filter is on, are the chosen categories and the chosen tag as chips, each removed by a press,
and "Reset filters". The line above the toolbar counts what is due in the next three days and what is overdue, and leads to Plans.

**Nothing found:** 'No match for "coffee"' with "Clear" for a search, "No match" with "Reset filters" for a filter, and "No entries in
March 2026" with "Add an entry" when nothing was chosen.

**Once the reader has scrolled, no reply moves the page.** What stands above the list has its final height from the start, and
the list never gets shorter than what is on screen (`useHeldPlace`) until the reader asks for another one.

## The entry form

One form for a new entry and for a change, "Add entry" and "Edit entry", with the same order (`TransactionFormModal`):

1. Expense, Income, Transfer
2. Amount, at 72px with 32px digits and its currency's sign. Its keyboard ring is around the sign too, inside the box. A transfer between currencies has "Amount received" under it.
3. Recent: up to three of the person's last expenses, in a new one only
4. What was it?
5. Paid with, Into, or From and To, with "Recording in PHP (₱)"
6. Category
7. Date and tags, side by side on desktop
8. More options

A new entry starts with the focus on Amount.

**One box, two amounts** (`entryAmount.ts`). While Posted is on it is the actual amount, in the account's currency. While it is
off it is the planned one, in the currency chosen under More options. When Posted changes and both have the same currency,
the number stays. When they differ, the box shows the number the other one had, or nothing. What it doesn't show is never sent
in its place.

**More options** holds Posted, the posting date, the currency of a planned amount, a transfer's fee or interest, Repeat, Pay in
installments and the recurring entry. Closed, it counts what is set: "More options, 2 set". It opens by itself when the form opens
with something set, when a date to come turns Posted off, for a transfer into a loan, and for an error on anything in it, which then
has the focus. It never closes by itself, and closing it changes nothing.

**Recent** fills in the description, amount, category and account, over what was typed, and saves nothing. Its place is held while the
first reply is on its way, and a form keeps the three it opened with, so no field moves under a finger (`recentEntries.ts`).

**Where it opens** (`EntryPanel`). From 768px, a panel at the right edge, 480px wide and as high as the window. On a phone, at the
bottom, at most 92% as high. The title, the buttons and any reason they were refused stay in view, and only the fields between them
scroll. The panel fits what is seen of the window, so a phone's keyboard never covers Save, and the focused field is scrolled into view.
The loading outline has the same panel, title and buttons. Toasts stand to the left of it on desktop, and above its buttons on a phone.

## The details of an entry

What a press on an entry opens (`TransactionActionsModal`): the description as the title, the amount at 30px and on one line, then what
is known of the entry as pairs, then the receipt. The buttons are under all that, in a place of their own.

- **The pairs** come from the same rules as the row's facts, so the two never differ. They hold what a phone's row on Activity has no room for:
  "Original", "Projected", "Reconciled" and the posting date. The dates say how far off they are: "Mar 10th, 2026 (2 days ago)".
- **Of an entry seen in part** they say its category and tags too, and nothing of an original or projected amount, or of whether it
  is reconciled.
- **The buttons** are those the person may use: Mark as posted or not posted, Edit transaction, which is the main one, and Delete
  transaction, in red. With none of them it says "You can view this transaction but not change it."
- **Only what is between the title and the buttons scrolls,** and what a late reply brings is last there, so it moves nothing. A reason that
  something was refused, and "Load the latest", stand with the buttons. Where the title and the buttons leave less than 200px between them,
  as on a phone on its side or over its keyboard, all of the window scrolls, the buttons too (`windowParts.ts`). On a phone the title and
  Close stay even then, as on every sheet. Which of the two it is never
  changes while something is pressed, and the line being read stays where it is as the window grows.
- **While something in it is pressed the window keeps its place** (`heldPress.ts`). It is centred over the toasts, so it would move when one
  comes or goes, and a button that moves under a finger loses the press.
- **The second press of a double one does nothing on a button that acts at once** (`secondPress.ts`): "Mark as not posted", and "Mark as
  posted" for someone who isn't asked for the amount. The first press opened the window, and may have been right where the button is. For
  500ms from its coming the button takes no press by mouse or finger, and looks no different. The time starts again when it turns into the
  other of the two, and when "Load the latest" goes. A keyboard or a screen reader always counts.

**An entry changed by someone else** is said in the toast: "This entry changed after you opened it.", with "Load the latest" and "Save mine
anyway". It never opens a window of its own.

## The due list

At the top of Plans' Recurring tab, and always open. The row, its menu, its details, its forms and its pulse
(`frontend/src/components/due/`, `useDueActions`) take a row and what to call afterwards, and read no address, filter or
list, so another page can show the same row.

**The number it leads with** is "To pay by Mar 15": what leaves a cash account today and in the next three days, once
each, everything overdue included. It is the largest figure on the tab, beside the title and on a phone under it. Each
currency has a line of its own, and what has no amount this person may see is counted in words ("and 2 without an
amount"). The filter doesn't change it. A block holds its place until everything it adds up is there, and it reads "—" when that
can't be read, never a smaller total.

**The filters** are a strip of tabs from 768px and one picker on a phone, each with its count.

**A row** shows, from 768px: a tile with the kind's icon, the name, then the date, the account with its logo and
"Autopay"; after them the tag, how soon it is due, the amount, the main button and More. On a phone: the tile, the name, the
date and the logo, the amount, and the main button as a check of 44 by 44 px, named for its row ("Mark paid: Rent").
Under the name, at both sizes, stands every state and warning the row has. Dates are short ("Mar 12", with the year only when
it is another year's). A name takes two lines at most, and is never cut on a row that opens nothing.

- **The main button** is the first thing the row can do: Mark paid, Mark received, Charged or Posted, Mark posted, Pay, or
  Review. Once a payment is on its way it says "Saving…", and once the server has the payment "Paid" ("Received", "Charged",
  "Posted") with one pulse. When the pulse is over the row shows what the new list says. Counts and totals don't wait for it.
- **Mark paid on a fixed bill is one press.** The row says "Saving…", the bill is read again, and when it is certain what
  the untouched form would send, that is sent. In every other case the form opens, and nothing has been recorded.
  With another window open by then nothing is sent, and a message says that the bill wasn't marked as paid.
  `onePressPayment` in `due/onePress.ts` decides it for Home and Plans. The other buttons always ask, and so do All
  recurring entries and a bill whose amount varies.
- **A date with a held payment** is asked for in the currency of the account that the payment is on, `held_currency` in the
  list of dates. In the bill's own currency a varying bill and income may stay empty, which keeps the held amount. In
  another one the field starts empty and must be filled ("Amount charged (USD)", for income "Amount received (USD)"). A
  fixed bill in its account's currency asks for nothing, and neither does a fixed foreign bill held in its own currency:
  the held amount is recorded. A typed number goes when the currency does.
- **A date with a payment held on another account**, one that the schedule doesn't count (`held_elsewhere`), opens the form
  on one press too. The form says "You already have a payment for this date on another account. It isn't posted yet.
  Recording this one adds a second.", keeps its buttons, and only then sends `second_payment`. "Post all due" is away
  while a listed due date has one.
- **Its toast has Undo:** "Water, ₱1,000.00 from Joint account, Dec 20", as the server's answer has them. It comes with
  that answer, since the row says that the payment is on its way. While a payment or an Undo isn't confirmed, another
  press on the bill sends nothing and points to the toast. A double press counts as one: its second press does nothing on
  the form or the Undo that came meanwhile.
- **More** has three choices at most: "Change amount or account" (the form, on its amount), "Change date" and "Edit
  recurring entry". It holds only what the row allows. Beside Mark paid the first is always there; beside another button it
  goes when it is the only one, as that button opens the same form. A phone has no More.
- **One missed date** shows its amount when the list has it. A row for several shows none.
- **A press on the row** opens its details: the same name and states in full, what else is known as pairs, and a button for
  everything the row and its entry can do. A held or upcoming transaction opens its own dialog instead, an installment to
  review its review, and someone else's hidden row nothing.
- **Open details follow the list.** When it is read again they show the row, and offer what it offers, as it is now. Once
  the row has gone they stay to be read, and what pays it or moves its date is switched off.
- **Nothing left:** "Nothing left to pay", with "You're clear for now".
- **Between rules** a row is 56px from 768px and 64px on a phone. A name on two lines or a state under it makes it taller.

## All recurring entries

One panel under the due list, with a row for every recurring entry. Its rows are the due list's, with the entry's next
date, and a press opens the same details.

**The toolbar** has one search, one order (Next due, Largest first, Name), one status (All statuses, Active, Paused) and
one account, which finds a transfer by either end. Filters, with the tag (see Header), stands with them, and its chip under them. They share a line on a wide screen. On
a phone the search has a line of its own and the others stand two by two. The address keeps the status and the account.

**The groups** come in one order: Income, Bills, Subscriptions, Cards and loans, Shared with you. Every entry is in one of
them. Each has its count, ten entries a page, and what is archived folded below. A group with nothing to show isn't drawn, and
"Shared with you" shows under "All statuses" only.

**Nothing found:** "No match", with "Clear filters". It clears the search, the status and the account, and leaves the tag.

**No row is faded.** A state is said in a word, and all text stays at 4.5 to 1 or more, light and dark: a paused entry
says "Paused", a finished installment "Fully paid", and a wishlist item that was bought "Purchased".

## The wishlist

One panel. **The number it leads with** is "Free for the wishlist", after net flow and what is kept for saving, in the
person's own currency. Every other currency has a line of its own, and they are never added up. It stays when nothing is
left to buy.

**The items** stand in up to four groups: Urgent needs, Wants, Paid by installments and, when shown, Purchased.

**A row** shows the name, its level, its target date, when it fits, what it is paid with and its cost. **It has one
action,** "Mark purchased" (a check on a phone) or "Not purchased".

**A press on the row** opens the item: its cost, target date, payment, net flow if bought this month, budget and card
limit, and the outlook of one paid by installments. Edit, "Create savings goal", "Create budget" and Delete are there.
What fits is asked for as the item opens, not before.

## Budgets

Plans' Budgets tab: a card for every budget, in two columns from 768px and one on a phone.

**The number it leads with** is what is left of the limits: "₱4,200 left of ₱15,000", over the active budgets that have a
limit, each in its current period. One that is overspent counts below zero. Every other currency has a line of its own,
and they are never added up.

**A card** shows the name, what is left, the spent amount of the limit, and a bar. An overspent one says how far over in
the danger colour, and its bar is full.

**A press opens the card in place:** the limit, what was carried in, the spent amount, when it starts again, the accounts,
the categories, carry over and the description, then Past periods, Pause, Edit and Delete. Nothing covers the next card. Several
can be open, and none is when the page opens. The button is the budget's name, it covers the head of the card, and the
focus stays on it.

## Savings goals

Plans' Savings tab: one numbered list, first the goal that is kept for first. "When money is short, the goal at the bottom
gives way first." Goals with no place in the order stay in a list below it.

**The number it leads with** is what is saved of the active goals' targets. A goal with no target isn't in it. Currencies
are kept apart, as on Budgets.

**A row** shows the name, what is saved of the target, a bar, the date, what the goal needs a month and, where today's pace
says so, "Short by ₱800 a month". A press on it opens its actions.

**The order** is changed in two ways, and each sends the whole order in one request:

- **The handle** at the left is at least 44 by 44px. It starts a drag at once, by mouse or touch. The rest of the row scrolls the page,
  and the page's own scrolling is never touched. Escape, a lost pointer, a call or leaving the page puts the row back and
  sends nothing.
- **Up and Down** do the same by mouse or keyboard. The focus stays on the button, or goes to the other one at the end of the
  list, and a screen reader hears "Japan trip is now 2 of 3".

An order the server refuses goes back, with the reason.

**No card or row is faded,** as in the other tabs: a paused budget or goal says "Paused".

## Layout concept

Left-aligned, with figures right-aligned on one column edge per list.

```
Home (desktop)
████████████████████████████████████████  ← spine band (the bar)
 Home                  [Filters] [W|M|Y]
┌──────────────────────────────────────┐
│ Current liquidity     Net worth      │ spine ground
│ ₱315,000.40           ₱296,850.40    │
│ Month to date    In    Out    Net    │
└──────────────────────────────────────┘
┌──────────────────────────────────────┐
│ Due next                    All due >│
├──────────────────────────────────────┤ rule
│ Rent      Mar 12     22,000.00 [Pay] │ ruled rows, figures
│ Internet  Mar 15      1,899.00 [Pay] │ on one right edge
│     3 more in the next 30 days       │
└──────────────────────────────────────┘
┌──────────────────┐┌──────────────────┐
│ Quick balances   ││ Budgets          │ side by side
├──────────────────┤├──────────────────┤ from 1024px
│ BPI     84,250.40││ Groceries        │
│ HSBC    18,742.30││ ▬▬▬▬▬▬▬▬───      │
│ GCash    3,415.75││ Transport        │
└──────────────────┘└──────────────────┘
┌──────────────────────────────────────┐
│ Next 60 days              Forecast > │
└──────────────────────────────────────┘
┌──────────────────┐┌──────────────────┐
│ Month end        ││ Card charges     │
└──────────────────┘└──────────────────┘
```

## Tokens in code

| Token | CSS variable | Tailwind |
|---|---|---|
| colours | `--paper` … `--danger`, `--pill`, `--accent`, `--on-accent`, `--spine`, `--on-spine`, `--on-spine-muted`, `--spine-mark`, `--add`, `--on-add`, `--scrim` | `bg-paper`, `text-ink`, `bg-accent`, `text-on-accent`, `bg-spine`, `text-on-spine`, `text-on-spine-muted`, `bg-scrim/60` … |
| radius | `--radius` | `rounded`; `rounded-full` for circles and bars |
| spacing | `--spacing` (4px) | `p-4`, `gap-2` … |
| layout | `--page-max` | `.page` (with `PageHeader`) |
| elevation | `--shadow-panel`, `--shadow-overlay`, `--shadow-glow` | `shadow-panel`, `shadow-overlay`, `shadow-glow` |
| motion | `--dur-fast`, `--dur-base`, `--dur-fill`, `--ease` | `duration-fast`, `duration-base`, `ease-standard` |
| type | (Tailwind scale) | `text-xs` … `text-3xl` |
