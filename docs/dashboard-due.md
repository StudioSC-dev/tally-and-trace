# `GET /dashboard/due`: the Due card's one request (STU-599, PERF-4)

Plans' "Due and overdue" list, at the top of its Recurring tab (`frontend/src/components/plans/PlansDue.tsx`, which shows
`frontend/src/components/transactions/DueAndOverdueSection.tsx`), makes this request (STU-993). The payment forms read it again for a row's `due_marker`: `docs/idempotency.md`,
"Payments from the due list". Home's "Due next" doesn't make it:
it builds its rows from the snapshot Home already has (see "Home's list" below). It began as the Activity page's card, which
used to read the whole dashboard snapshot, then fire a second round for the pending rows its
missed rows link, plus two upcoming-occurrence requests and 1,000-row batches of unposted rows.
`/dashboard/due` returns all of that in one response, built from one request context with one
`collect_events` run over the 30-day window. The upcoming-transactions request
(`/transactions?start_date=<tomorrow>&end_date=<today+30>&order=asc&limit=100`) and the
installment plans (`/budget-entries/installment-plans`) stay as they are.

It is a conditional GET (`ETag`/`304`, `core/conditional.py`). Response model: `DashboardDue`
(`backend/app/schemas/dashboard.py`). `today` and every window are the Manila day.

## Field mapping for the card (PERF-8)

| Card today | `/dashboard/due` | Notes |
|---|---|---|
| `snapshot.payables`, `.upcoming_this_month`, `.card_charges`, `.missed`, `.card_statements_due`, `.installment_review`, `.installment_auto_post`, `.autopay_due`, `.auto_post_scheduled`, `.today` | the same keys, same values | Built by the same code as the snapshot (`routers/dashboard._due_lists`); a test asserts equality for every caller. `dueRecurringRows`, `subscriptionPastRows`, `dueStatementRows`, `dueReviewNotice`, `dueTodayLines`, `postNowCount`, `shouldPostOnOpen`, `pendingLinkIds`, `occurrenceCreditCheck` and `freshFor` can take the `/due` body where they take the snapshot (it has every field they read). |
| `usePendingTransactionsByIds(pendingLinkIds(snapshot))` (batches of 500, `is_posted=false`) | `linked_pending: Transaction[]` | Every id `pendingLinkIds` names, as `/transactions?ids=…&is_posted=false` returns them (newest first). No second round. |
| `useGetUpcomingOccurrencesQuery({start: today+1, end: today+30, plan: 'none', limit: 500})` | `upcoming_occurrences: UpcomingOccurrences` | Same shape and values: `{items, total, auto_post_scheduled}`. |
| the same with `plan: 'subscription'` | `subscription_occurrences: UpcomingOccurrences` | As above. |
| window batches `{is_posted: false, end_date: today+30, limit: 1000, offset: i*1000}` ("Load more") | `unposted: {items, total, page, page_size, has_more}`; `?unposted_page=N` | Only rows dated **on or before today** (later ones are in the upcoming-transactions request, which the card already merges), and only `full`/`shared_full` rows (the card drops `limited` ones). Newest first, 200 a page, `total` exact. `duePendingRows(unposted.items, linked_pending, due, today)` and `notPostedRows(unposted.items, today)` give the same rows as before, since both already skip rows after today and limited rows. "Load more" becomes the next `unposted_page`. |

What the card does not get from `/due` (and never read from the snapshot): balances, the monthly
summary, the cash-flow forecast, closings, goals, the wishlist, `currencies` and `fx` (each row
carries its own estimate labels).

## Home's list (STU-997)

Home reads `GET /dashboard/snapshot` once for all its parts, and "Due next" is made from that answer: no request of its
own, and none for each row. `homeDueRows` (`packages/shared/src/utils/homeDue.ts`) lists each of these once, by day:

| Row | From |
|---|---|
| Money going out: bills, loans, planned payments and card statements | `payables`. The closed statements of one card, up to its row in `card_statements_due`, are one row, whose amount is their sum |
| Money coming in, moves between accounts, and what has no exchange rate | `upcoming_this_month`, when `payables` doesn't have it. A charge on a card stays in Card charges |
| Dates that passed unpaid | `missed`, one row for each entry, in place of that entry's own overdue rows. `payables` has those dates only for an entry with a last payment, so a row also has `amount` and `currency` (the bill's own, never converted): what its one date costs, set only for a cash bill with `unlinked_count` 1 and `to_pay_count` 1, and null otherwise |

Subscriptions are left out of all three (`plan_kind` or `kind`). The lines above the rows are `autopay_due`; a bill
that waits for a payment its maker holds on another account names it to them in `blocking_payment` (STU-1025), with or
without a last payment (STU-1029), as a loan names its planned payment. The field is left out of any other bill's row. A payment's
marker comes from the same lists (`entryDue`, `cardDueMarker`), so a row's form sends what Plans sends for it. A form
reads `/dashboard/due` only where it does on Plans too, such as after a "due changed" answer. The details read the
recurring entry when they open. Accounts, for the logos, come from Quick balances' own read.

## Size

Rows keep the snapshot's shapes, so the owner of the realistic dataset gets about 158 KB
(payables, upcoming and card charges about 97 KB, 64 unposted rows about 53 KB). That replaces
the snapshot (111 KB), the unposted window and the two occurrence requests the card made before.
