# Tally & Trace design system: "Columnar pad"

This is the adopted design system for the Tally & Trace web app. Every screen and
component follows it. The theme layer that carries it lives in
`frontend/src/assets/index.css` (token values) and `frontend/tailwind.config.js`
(utility names); `frontend/e2e/design-tokens.spec.ts` checks the two against this file.

**Feels like:** the accountant's green ledger pad. Flat and ruled, with a bottle-green
spine across the top and a red pencil that comes out only when something is in the red.

**Boldness spent on:** the spine band (the top bar). Everything else is flat tone and rules.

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
  - The seven house bans.
  - Free tier, and no new runtime services.

## Shared rules

1. **Tokens only.**
   - Components use the semantic names (`paper`, `surface`, `sunken`, `line`,
     `line-strong`, `ink`, `body`, `muted`, `accent`, `on-accent`, `spine`, `on-spine`,
     `on-spine-muted`, `ok`, `warn`, `info`, `danger`, `scrim`) and the shape, motion
     and type tokens below. No raw hex, no palette steps (`slate-900`).
   - Colour tokens are RGB channels so Tailwind can add alpha:
     `rgb(var(--x) / <alpha-value>)`.
   - Themes swap values under `data-theme` on `<html>`. There are no `dark:` variants.
2. **Amounts.**
   - Money out is `ink`, and money in is `ok` with a sign.
   - `danger` (red) means only overdue, negative balance or failed.
   - Classes: `amount-out`, `amount-in`, `amount-negative`.
3. **Selection is not an action.** A selected tab, segment or page marker never shares
   the primary button's fill.
4. **Labels are sentence case** in the text face, 13px medium, `muted`. There are no
   tracked capitals, no mono labels, no "A • B • C" meta strings, and no "→" on links.
5. **Radius and elevation encode level.** One value on everything is banned (ban 4).
6. **Lists are one surface with ruled rows,** not one card per row (ban 5).
7. **Motion answers an action.** Going to another page is one, and has two moves: tabs
   slide the way you went, and an account opens out of its row. A page load has no
   entrance choreography. `prefers-reduced-motion` turns both moves off and reduces
   every other duration to 1ms.
8. **One icon set per app** and no emoji (ban 3).
9. **Touch targets** are at least 44px tall and wide on coarse pointers, `@media (pointer: coarse)`
   in `index.css`. `Button`, segments and tabs, the pager, fields and `.tap-target` (a link used as an
   action, an icon button) carry it; a ListSheet row keeps its pitch. Links inside a sentence are exempt.
   The Playwright `phone` project (`hasTouch`) matches the condition; `desktop` does not.
10. **One face, self-hosted via `@fontsource`,** with ₱ (U+20B1) and true tabular
    figures verified in a browser: IBM Plex Sans (see Type).

## Palette

### Light

| Name | Hex | Role (token) | Notes |
|---|---|---|---|
| Pad | `#E4EAE2` | `paper` (page) | pale ledger green-grey |
| Leaf | `#F2F5F0` | `surface` (panels, list sheets) | lighter than the page |
| Gutter | `#D6DED3` | `sunken` (wells, tracks, chips) | |
| Rule | `#BCC9B8` | `line` (row rules) | |
| Rule strong | `#748870` | `line-strong` (control borders, field underline) | 3.5:1 on leaf |
| Ledger ink | `#16241C` | `ink` (headings, figures) | 14.7:1 on leaf |
| Body | `#2D3B33` | `body` | 10.7:1 |
| Graphite | `#4A5950` | `muted`, `info` | 5.4:1 on gutter |
| Spine | `#22483A` | `accent`, `spine` (primary button, selection rule, top band) | leaf text on spine 9.3:1 |
| Leaf | `#F2F5F0` | `on-accent` (text on the primary button) | 9.3:1 on spine |
| On spine | `#E4EAE2` / `#B5CBBE` | `on-spine`, `on-spine-muted` | 8.4:1 / 6.0:1 |
| Ledger green | `#2A6440` | `ok` | 5.1:1 on gutter |
| Amber pencil | `#875000` | `warn` | 4.8:1 on gutter |
| Red pencil | `#AE2A20` | `danger` (in the red only) | 6.1:1 on leaf |
| Scrim | `#0C130F` | `scrim` (dialog backdrop, at 60%: `bg-scrim/60`; the dialog shadow colour) | the same in both themes |

### Dark

| Role | Hex |
|---|---|
| paper | `#111915` |
| surface | `#17211B` |
| sunken | `#0C130F` |
| line | `#29382F` |
| line-strong | `#5C7563` |
| ink | `#E5EEE7` |
| body | `#C4D1C7` |
| muted, info | `#93A598` |
| accent | `#93CDA9` (on-accent `#111915`, 9.8:1) |
| spine | `#1C3428` (on-spine `#E5EEE7`, 11.3:1; on-spine-muted `#A5BCAE`, 6.6:1) |
| ok | `#8CC6A0` |
| warn | `#E4B062` |
| danger | `#F0968C` |
| scrim | `#0C130F` |

Every text pairing is 6.3:1 or more. `on-accent` and `on-spine-muted` are not in the
original dark proposal; they are derived (the dark paper, and a muted step of on-spine)
and their contrast is given above.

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
  | `text-3xl` | 32 / 40 | the leading figure |

  Line heights sit on a 4px grid, so ruled rows keep an even pitch.
- **Weights:** 400 body, 500 labels, 600 titles and figures.

## Spacing

4px base, on the ruled pitch: `4 · 8 · 12 · 16 · 24 · 32 · 48`
(Tailwind 1, 2, 3, 4, 6, 8, 12).

- Rows are 56px (desktop) and 64px (phone) between rules.
- Panel padding: 24.
- Sections are separated by 32 of space, never a line.

### Page

Every route renders into one container, `.page` (`frontend/src/assets/index.css`):

- **Max width:** the `--page-max` token. `--page-max` is 1280px, centred.
- **Gutter:** 12px on a phone, 24px from `sm` (640px) up.
- **Rhythm:** 24px above the first block and below the last; 32px between top-level sections.
- **Header:** the first block is `PageHeader` (`frontend/src/components/`). The title is the page's one
  `h1`, `text-2xl` 600 in `ink`, on a 44px line. The page's controls (filters, its main action) sit
  grouped on the right of the same row, 12px apart (8px on a phone). When they do not fit beside the
  title they wrap under it, one section gap (32) down; the dashboard's filters always take that
  second row on a phone. A page's lead sentence is its own section under the header, not part of it.
- **Tabbed pages:** a page's main action sits in `PageHeader` on every tab, and a tab never adds its own header
  row. Each tab opens with one `SectionIntro` (`frontend/src/components/`): a `text-xl` heading and a one-line
  description, directly under the tab nav, then the tab's search or filter toolbar. A tab's own note, such as
  Wishlist's purchase note, sits between the intro and the toolbar. A tab's search and filters share one toolbar
  row on desktop and wrap onto further rows on a phone.

## Radius

| Token | Value | Utility | Used on |
|---|---|---|---|
| (none) | 0 | `rounded-none` | rows, the selection rule |
| `--radius-sm` | 4px | `rounded-sm` | buttons, chips |
| `--radius-md` | 6px | `rounded-md` | panels (`.card`, `.stat-card`), list sheets |
| `--radius-lg` | 12px | `rounded-lg` | dialogs, and the account dropdown's open list (it is an overlay at dialog level) |

Fields have no box. They are written on a ruled line (an underline in `line-strong`).

## Elevation

- None on the page: panels separate by tone (leaf on pad) and one rule.
- Dialogs only: `--elev-dialog: 0 20px 40px -18px rgb(12 19 15 / .45)` (utility
  `shadow-dialog`) with `radius-lg`. The shadow is the scrim colour.
- The account dropdown's open list (the desktop popup and the phone sheet) is an overlay
  at dialog level, so it takes the same `shadow-dialog` and `radius-lg` (the sheet rounds
  its top corners only).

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
  (`⚠ ✕ ✓ ○ × ‹ › ▾ ↗`). A `<select>` option cannot hold an icon, so its label is plain
  words. A separator that reads "to" (a transfer's accounts, a date range) is the word
  "to".
- **Navigation:** the top bar and the tab bar use the same icon for a page. The active
  page differs by colour only, never by a different weight or shape.
- **Exempt:** the charts (`RunningBalanceChart` and the spending breakdown's donut), which
  draw their own SVG, and the favicon.
- **Card network logos:** the one other exemption. `CardNetworkMark`
  (`frontend/src/components/cardNetwork/`) draws the Visa, Mastercard, American Express,
  JCB, UnionPay and Discover logos in their own full colour, from the pinned upstream
  artwork (Apache-2.0, licence beside it and served at `/licenses/card-network-logos.txt`),
  never redrawn or recoloured. Each is an image (`role="img"`, named after its network),
  not a Phosphor icon, and shows only beside a credit card's name on the Accounts page
  (cards, the account dialog and the account page header), the dashboard's quick
  balances, the Due card's statement rows, transaction rows and the account pickers (the
  account dropdown's trigger and rows, before the currency). The icon and colour guards
  exempt this one file and these rendered marks, nothing else. On cards, headers and
  quick-balance tiles it sits at the right edge of the name's line; on rows it gives its
  slot to the card's bank logo when the card has one.
- **Bank logos:** not an exemption. `BankMark` (`frontend/src/components/bankLogo/`)
  shows a bank's or e-wallet's logo as an `<img>` of its pinned file (named after the
  bank, never redrawn or recoloured), contained in a small white tile left of the
  account's name: 72×28 on cards and headers, 44×16 on rows, Due statement rows and
  quick-balance tiles. A cash account shows the Phosphor `Money` icon through `Icon` on
  the cash tile, named "Cash". The tile colours are the `--logo-tile` and `--cash-tile`
  tokens. Each file's source, digests and rights basis are in the module's `NOTICE.md`,
  served at `/licenses/bank-logos.txt`. The icon and colour guards need no exemption.

## Motion

- **Durations:** `--dur-fast` 100ms (colour; `duration-fast`), `--dur-base` 160ms
  (dialog fade; `duration-base`).
- **Easing:** `--ease: cubic-bezier(.3,0,.2,1)` (`ease-standard`).
- **Where:** no hover changes on panels, and no scale or slide except two moves between
  pages. Between tab pages the new page slides 28px in 200ms, from the right for a later
  tab and from the left for an earlier one. An account opens out of its row on the
  Accounts page, and closes back into it, as a plain box in 260ms. The selection rule
  moves under the new tab at `dur-fast`.
- **Page load:** nothing animates on a direct load or a reload, and a page outside those
  two moves just appears. There is no entrance fade on a page, and a loading
  `Skeleton` is a still block (no pulse); a spinner is the one thing that turns.
  `.fade-in`, for an element that appears in answer to an action, is an opacity fade
  at `dur-base` with no transform.
- **Hover:** a `.card`, `.stat-card`, `ListSheet` or `Row` has no transition and keeps
  its border, shadow and position; a card keeps its background too, and only a row may
  take the `sunken` background, at once.
- **Reduced motion:** under `prefers-reduced-motion: reduce` every animation and
  transition takes 1ms and runs once, smooth scrolling stops, and a spinner
  (`Spinner`, `.animate-spin`, `.loading-spinner`) does not turn at all.

## Focus

- **Keyboard ring:** a 2px `accent` outline, 2px off the control, on `:focus-visible`
  only, so a mouse click shows no ring.
- **Where:** a base rule in `index.css` gives it to every `button`, `a`, `input`,
  `select`, `textarea`, `summary`, `[role="tab"]` and Tab-stop `[tabindex]`, and
  `.focus-ring` carries the same ring for the shared components that name it. A
  `focus:outline-none` utility cannot hide it. A `tabindex="-1"` target (`<main>`, a
  dialog panel) is focused by script, not by Tab, and gets no ring.
- **On the spine:** the light accent is the band's own colour, so a control in the top
  bar also gets a 2px `on-spine` ring inside the outline.
- A `ListSheet` clips nothing, so a focused row's ring shows in full on every
  engine; its first and last rows round their own outer corners instead (see
  below).

## Components

- **Top bar (the spine):**
  - Solid `spine` background.
  - Inside it, `ink`, `body`, `muted` and `line` are re-pointed to the on-spine values.
  - The user menu, a leaf inside the band, gets document values back.
  - The active page is an on-spine underline.
- **Button, four variants:**
  - **primary:** spine fill (`accent`), leaf text (`on-accent`), `radius-sm`, 600.
  - **secondary:** transparent background, `line-strong` outline, ink text.
  - **quiet:** text only.
  - **danger:** red-pencil outline.
  - Height 44px on coarse pointers.
- **Field:** underline only, `line-strong` at rest, spine on focus.
- **Selection rule (tabs and segments):** selected is a leaf background, ink 600, and a
  2px spine rule underneath. Never a fill.
  - Selected (`.seg.is-selected`): `background: surface; color: ink; font-weight: 600;
    box-shadow: inset 0 -2px 0 accent; border-radius: 0`.
  - Unselected (`.seg`): transparent background, `body` colour, weight 500, square; hover
    turns the text `ink`.
  - `SegmentedControl` (a single-select `role="group"` of `aria-pressed` buttons), `Segment`
    (one pressable choice, also used for multi-select toggles such as tags) and `Tabs` /
    `Tab` (`role="tab"`, `aria-selected`) in `frontend/src/components/` apply it. A control
    that marks its choice another way uses `selectionClass` from
    `frontend/src/utils/selection.ts`: the pager's current page (`aria-current="page"`) and
    the Add Account Active switch (`role="switch"`, selected when on).
  - The rule is keyed on the class, never on an ARIA attribute selector.
- **Ledger and Row:**
  - The sheet is leaf, `radius-md`, one `line` border, no shadow.
  - Rows are ruled, radius 0, but for the sheet's corners.
  - Amounts are right-aligned on one column edge.
- **`ListSheet` and `Row` (`frontend/src/components/`):**
  - `ListSheet` is the sheet: leaf (`surface`), `radius-md`, one `line` border, no
    shadow. It clips nothing; its first row rounds its top corners and its last row
    its bottom corners to the sheet's inner radius (`radius-md` less the 1px border,
    5px), so a row's hover or state background stays inside the sheet's corners.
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
    whatever badges, tags or controls it carries.
  - Hooks: `data-testid="row"` (fixed; callers cannot replace it), `row-meta` (one per
    meta line), `row-badges`, `row-tags`, `row-tags-more`, `row-actions` and
    `row-amount`. What a row lists is
    `data-row-kind` (`limited-entry`, `pending-row`). Click, keyboard and ARIA
    attributes pass through to the `<article>`.
  - Used by Transactions and the Allocations Recurring tab (one sheet per kind
    section). Budget and savings allocations stay `.card` panels: each is a goal with
    its own progress, not a list line.
  - A Recurring section pages its sheet five rows at a time with `Pager`, under a row of its
    own controls: a sort (next due, amount or name, ascending or descending), a status
    `SegmentedControl` (All, Active, Paused; none in "Shared with you") and an account
    select. A section the controls leave empty keeps its header, says so, and offers
    "Clear filters". A paused entry's row is muted with a "Paused" mark on its title line;
    a full, active entry due today or within seven days says so in the row's status slot
    (`StatusText`), and an overdue one reads "Overdue" (`danger`, as in the states below).
  - The dashboard's quick balances are account lines on their panel, ruled with
    `line`, figures right-aligned, with no tile fill; their editor's controls are
    outlined, and its Add account list sits under a rule, not on a fill.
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
- **Account dropdown (`AccountSelect`, `frontend/src/components/AccountSelect.tsx`):**
  - Picks one account. The closed trigger is a field: an underline and no box, showing the
    chosen account as a row shows it (logo, name, bank line, currency), then a Phosphor
    caret. With no choice it shows the caller's placeholder (default "Choose an account").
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
  - Selected: the selection rule (`selectionClass`: leaf, ink 600, the spine rule) and the
    check. Focused (the active row the arrow keys move, which Enter picks): a 2px `accent`
    outline inside the row (`.account-option.is-active`), so a selected row keeps its rule.
  - Desktop: a popup under the trigger (over it when there is more room above),
    `shadow-dialog` and `radius-lg`. Phone (a coarse pointer under 640px): a bottom sheet
    with the field's name, the search box, the rows and a full-width Done.
  - It portals into its dialog's overlay host (`OverlayHost`), else the body. Each row's
    accessible name is "name, bank, type, currency".
  - Hooks: `data-account-select-trigger`, `data-account-select-popup`,
    `data-account-select-sheet`, `data-account-option`, `data-account-id`,
    `data-account-group`, `data-account-group-heading`.
- **Account filter (`AccountMultiSelect`, `frontend/src/components/AccountMultiSelect.tsx`):**
  - Picks several accounts (the Transactions Accounts filter, a savings tracker's accounts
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
  - Used by Accounts, the Budgets and Savings lists, Recurring and the Wishlist. A
    filter or search that matches nothing ("No accounts have this tag.", "No recurring
    entries match") is a result, not an empty list, and keeps its own line.
  - Hook: `data-testid="empty-state"`.

### Component inventory

The shared components later tickets add. Each is marked planned until its ticket lands.

| Component | Status | What it is |
|---|---|---|
| `Button` | built | the four variants above, one component for every action: `frontend/src/components/Button.tsx` (`buttonClass` styles a link as a button) |
| `SegmentedControl` / `Tabs` | planned | the selection rule, shared by every tab and segment |
| `PageHeader` and `.page` | landed (STU-685) | every page's title row and container (see Page, under Spacing) |
| `ListSheet` and `Row` | landed (STU-681) | one leaf sheet with ruled rows, figures on one right edge (see below) |
| `StatusText` | landed (STU-692) | status as a dot and a word (see above) |
| `EmptyState` | landed (STU-692) | an empty list's message and its one action (see above) |
| `AccountSelect` | landed (STU-818) | the account dropdown: pick one account, with bank logos (see above) |
| `AccountMultiSelect` | landed (STU-820) | the account filter: pick several accounts, with bank logos (see above) |
| `Icon` | built | Phosphor Regular at 20px, `currentColor`: `frontend/src/components/Icon.tsx`, the one icon path (see Icons) |

## Layout concept

Left-aligned, with figures right-aligned on one column edge per list.

```
Dashboard (desktop)
████████████████████████████████████████  ← spine band (nav)
 Dashboard                 [Tag] [W|M|Y]
┌──────────────────────────────────────┐
│ Available cash          ₱296,850.40  │ leaf, flat
│ In  59,750.00   Out  45,921.20   Net │
├──────────────────────────────────────┤ rule
│ BPI Payroll              84,250.40   │ ruled rows, figures
│ HSBC Red (owed)          18,742.30   │ on one right edge
│ GCash                     3,415.75   │
└──────────────────────────────────────┘
```

## Tokens in code

| Token | CSS variable | Tailwind |
|---|---|---|
| colours | `--paper` … `--danger`, `--accent`, `--on-accent`, `--spine`, `--on-spine`, `--on-spine-muted`, `--scrim` | `bg-paper`, `text-ink`, `bg-accent`, `text-on-accent`, `bg-spine`, `text-on-spine`, `text-on-spine-muted`, `bg-scrim/60` … |
| radius | `--radius-sm`, `--radius-md`, `--radius-lg` | `rounded-sm`, `rounded-md`, `rounded-lg` |
| layout | `--page-max` | `.page` (with `PageHeader`) |
| elevation | `--elev-dialog` | `shadow-dialog` |
| motion | `--dur-fast`, `--dur-base`, `--ease` | `duration-fast`, `duration-base`, `ease-standard` |
| type | (Tailwind scale) | `text-xs` … `text-3xl` |
