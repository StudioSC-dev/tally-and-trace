# Interaction and motion principles

Ten principles the owner set for every app on 24 December 2026. This file holds the owner's wording,
how Tally & Trace applies each one, and where the app stands. `docs/design-system.md` keeps the exact
durations, sizes and components. The iPhone app follows the same ten.

## The ten, in the owner's words

1. **Pulse to confirm success.** Instead of just swapping a button label to "Saved," add a subtle pulse
   animation to the button. It gives immediate tactile feedback so users actually feel the action was completed.
2. **Expand the same element (shared layout).** Don't swap one element out for another. Expand the same object in
   place, like having a project brief card grow smoothly rather than disappearing and a new one appearing. It
   keeps the user's eye tracking the change.
3. **Crossfade icons with blur + scale.** Avoid hard icon swaps. Crossfade the old icon into the new one while
   adding a slight blur and scale effect. It feels like a morph instead of a glitch.
4. **Rubber band past the edge.** Add resistance when a user scrolls past the limit, then spring it back. A hard
   stop feels broken, while rubber banding feels physical and real.
5. **Reveal with masks.** Use masked reveals instead of plain fades for content entering the screen. A wipe/mask
   makes it feel like a deliberate entrance rather than a generic fade.
6. **Stage the focus.** Dim everything else when a task is active so the user's attention goes to the primary
   action. Example: dim the background when a "Rename project" modal appears.
7. **Frequency of use.** The more frequently an element is used, the less it should animate. For common actions
   like search, skip the animation and make it instant to avoid fatigue.
8. **Fitts's Law.** Big, close targets are faster and easier to hit than small, far ones. Prioritize large,
   accessible buttons that are positioned near where the user's cursor/finger is.
9. **Hick's Law.** Every extra choice slows down decision-making. Cut menus down to fewer options - 3 instead of
   8 - to help users decide faster.
10. **Doherty Threshold.** Respond to user actions in under 400ms. If the system takes longer, it feels broken.
    Instant feedback keeps the interface feeling responsive.

## Rules that always hold

- When frequency of use (7) disagrees with another principle, frequency of use wins.
- Every animation is off under reduced motion and when the app's own Animations setting is off.
- An animation never hides or delays anything, and never blocks typing, tapping or scrolling.
- Rubber banding is only for pieces the app draws itself. The page's own scrolling stays with the browser, and the
  iPhone app uses the system's scrolling.
- **1 to 5 are animations.** The owner saw each as a live example and approved all five on 25 December 2026, at the
  slower pace. `docs/design-system.md` "Motion" has their final times and is the full list of what may move. Each is
  built by the first page that needs it.
- **6 to 10 are rules.** They need no drawing. Every screen is checked against them.

## The five rules, as checks

The shared list is the pages `frontend/e2e/page-states.spec.ts` checks: Settings, Home, Accounts, a Household,
Activity, Forecast, Plans' four tabs, and one account as a card, a loan and a wallet.

| # | Rule | Check |
|---|---|---|
| 6 | A dialog or sheet dims what is behind it. A menu, picker list or tooltip doesn't: it is quick, and what it belongs to must stay readable | Every pop-up built on `Dialog` or a sheet has the scrim |
| 7 | Nothing moves that isn't in the approved list. Search, typing, filters, sorting, paging and changing tab are instant. The entry form moves as it opens and closes, and holds nothing up: it takes the focus, typing and presses from the start | A list of what may animate, and for how long. Anything else that moves fails |
| 8 | On a touch screen every control is at least 44 by 44 px, in dialogs and menus too, and a form's main button is within reach without scrolling back up. Add is in the bar on every page | Each page on the shared list, and each dialog and menu it opens |
| 9 | About three choices in a menu. Four or five are allowed. More than five needs a reason written here | Counts each menu's items against the list below |
| 10 | Within 400 ms of an action, the result or a sign of work is on screen. A button that is saving says so and can't be pressed twice | Each action with its reply held back |

Lists of things to pick from (accounts, categories, tags, currencies) aren't menus. They need grouping or search, not
fewer items.

### More than five choices, and why

None is accepted yet, and no set is over five. The menu on a due row was drawn
with six and has three. What it lost is in the row's details.

## Where the app stands (27 December 2026)

| # | Already complies | To change |
|---|---|---|
| 1 | The entry form's Save says "Saved" and pulses once the server has the entry. When the form has closed by then, the toast's check does. A due row's button says "Paid" and pulses once, with a form or without one, and never before the server's yes | The Save of every other form and dialog, which close at once and leave it to the toast |
| 2 | An account's row turns into its page, and back. Its icon, name, logos, type and balance stay on screen the whole way. A budget's card opens in place, and its name, amount and bar go to their new places. The rest of what is due opens under Home's first five rows, which stay where they are | Nothing |
| 3 | "Show password" and "Hide password" on sign-up turn into each other | "Pin to Home" swaps at once, until one account's new page |
| 4 | A savings goal dragged past the first or last place gives way less and less, to 44 px at most, and springs back when it is let go. So does a window on a phone that is pulled past its top, or while it can't be closed. Pulled down by its head it follows the finger and closes, or springs back if it was not pulled far enough | Nothing |
| 5 | Loading outlines are still, and content replaces them at once. Forecast's chart is wiped in, once for each visit, and so are Home's other bills each time they open. Home's small chart is just there | Nothing |
| 6 | Every dialog, the phone account picker and the tour dim the page. On a phone a window is a sheet, and its dim comes and goes with it and lightens as it is dragged down | Nothing |
| 7 | Search, filters, menus, dialogs and changing tab are instant. So are the Filters windows, Activity's pages, and its months and years, and no reply moves the page once it has been scrolled. So are the lists to choose from, in forms and outside them (account, currency, category, date of the month, sort, status, tag, per page). An entry's details open at once, and no reply moves their buttons. A window that is closed asks only when something changed in it would be lost. The entry form's move, an account opening and the sliding choice hold nothing up. Its recent entries come in without moving a field. Panels never move on hover, and Settings has a switch that turns every move off. A toast arrives in one short move and never again | Nothing |
| 8 | Shared buttons, tabs, switches and fields are at least 44 px on touch, and so are menu items, the Close button in dialogs and the text buttons, both bars, the avatar and the back links. Add is in the bar on every page: at the top from 768px, and by the thumb on a phone, where it is 48 by 48 px. A savings goal's handle and its two buttons are 44 px, and a budget's button covers the head of its card. An entry on Activity is one target, its whole row, and so is an account in Home's quick balances. An entry on an account's page is too. The buttons in an entry's details are in view at any length, or scroll with the rest where a screen is too short for both. They keep their place while one is pressed, and the second press of a double one never posts an entry or takes it back, nor pays a bill or undoes that. The entry form's Save is always in view, at the bottom and above a phone's keyboard. The account names in Home's closing balances and the tour's buttons are at least 44 px | Nothing |
| 9 | Activity's toolbar shows the search, the month and Filters, and everything else to choose from is in the Filters window. Home, Accounts, Forecast and Plans' recurring list show one Filters button for the tag, and a chip only while one is on. The entry form shows what every entry needs, with at most three recent entries, and keeps the rest under More options, which says how many are set. An entry's details have at most three actions. Mark paid on a fixed bill asks nothing and can be undone, and its form is in the row's menu. Row actions, the menu on a due row, a wishlist row's one action, a goal's Up and Down, the user menu and most strips have three or fewer. Forecast's strip of periods has five (30, 60 and 90 days, 6 months, the end of this year), which is within the limit. Two menus on an account's page have more: "Account actions" has four (Edit account, Share account, Make inactive, Delete account), and a statement's has up to five (Edit dates, Enter the due date, Enter the minimum, and Clear for each one entered) | Nothing |
| 10 | Transactions, payments, sign-in and filters answer at once. The entry form never waits for a slow reply: at 400 ms it closes and a toast goes on. A slow page change says "Opening…", search says "Updating..." at the first key, and so does an account's list that is read again, a due row says "Saving…" while its payment is on its way, and so does "Mark purchased" on the wishlist. "Turn off auto-post" says "Saving…" and "Archive" and "Unarchive" on a finished installment say "Archiving…" and "Unarchiving…". "Use this" in the "Usual spending" window says "Saving…" until all of it is saved. "Pause" and "Resume" on a budget, "Pause allocation" and "Resume allocation" on a savings goal, and "Mark as not posted" say "Saving…" too. A goal that is moved is in its new place at once. The tour's "Skip" and "Get started" say "Saving…" and send once. "Edit" on Home's quick balances says "Opening…" when its window takes a moment. Most saves, shares and changes say they are working | Nothing |
