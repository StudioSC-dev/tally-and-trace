# A statement's dates from the printed statement

A card's statements close on one closing day (`billing_cycle_start`). The bank
sometimes closes a single statement on another day: the card usually closes on the
2nd, but one statement started on Jul 2 and another on Oct 4. The app records such
a statement's real close, so every row lands on the statement the bank printed it
on, without changing the card's closing day or the rest of its history (STU-827).

- Code: `backend/app/services/statement_dates.py` (the edit), the route in
  `backend/app/routers/cards.py`, the schemas in
  `backend/app/schemas/statement_dates.py`. The period computation is in
  `backend/app/services/statements.py` (`actual_close`, `iter_cycles_from`).
- Tests: `backend/app/tests/test_statement_dates.py` (unit) and
  `backend/app/tests/test_statement_dates_integration.py`.

## The model

- `card_statement_close_overrides` holds one row per card and month
  (`cycle_month`, the first of the month the statement closes in) with its actual
  `close_date`. A month without a row closes on its usual day.
- A statement's period runs from the day after the previous statement's actual
  close to its own actual close, so periods never leave a gap or overlap. Editing a
  statement's start therefore moves the previous statement's close.
- An actual close stays in its own month and within 7 days of that month's usual
  close (owner decision, 2026-12-05). A month still holds exactly one close.
- Everything keyed by a statement uses its actual close: the printed due, the
  minimum due, the reconciliation, the stored statements. The computed due is
  counted from the actual close (`close + days until due`, moved to the next
  banking day).
- A card installment charged on the close keeps its schedule on the usual close
  (its nominal date and `occurrence_date`); a moved close acts as a forced date for
  it, so it is due, shown and posted on the actual close. An explicit forced date
  (`payment_date_overrides`) on the same occurrence wins; forcing it to its
  nominal date while the close is moved is a 422 (an override never stores its
  nominal date, and clearing would leave it on the close). Auto-post takes in an
  installment whose month closes on or before the run's day even when its nominal
  date is later (a close moved earlier), and a new installment starts reviewed and
  auto-posting when its actual close, not its nominal date, is today or later.
- A close back on its usual day deletes its row; a row never stores the usual date.
- The closing-day change is refused while the card has any moved close
  (docs/close-day-change.md).

## The route

`POST /cards/{account_id}/statements/{close_date}/dates`, owner or admin of the
card only (a viewer, an editor, a stranger or a tag viewer gets a 404; a card that
is not a credit card, or has no cycle, a 400).

`close_date` is the statement's current actual close: a closed statement's or the
open one's. Any other date (not a close, a statement after the open one, not a
date, a date at the calendar's end) is a 404, and nothing is written.

Body (`StatementDatesChange`):

| Field | Meaning |
|---|---|
| `start` | The statement's first day. It moves the previous statement's close to the day before. Left out: unchanged. `null`: the usual date. |
| `close` | The statement's last day. Left out: unchanged. `null`: the usual date. |
| `dry_run` | Default `true`: make and check everything, write nothing. |
| `accept_history_shift` | Default `false`. Needed to save when a reconciled or paid statement would hold other rows or another total. |

"Go back to the usual dates" sends `{"start": null, "close": null}`.

Answers:

- **422** (nothing written, `detail` is a sentence to show): a close outside its own
  month or more than 7 days from its usual close (for a start, the implied previous
  close); a closed statement's close moved to today or later; the open statement's
  close moved before today; the previous statement's close (from a start) moved to
  today or later; a start with no day before it (`0001-01-01`).
- **200** with the report for a dry run, and for a save that was written. A save
  honours `Idempotency-Key` (docs/idempotency.md): an identical retry with the same
  path and key returns the first answer, even after the close has moved. The access
  check runs before the key is read, so a caller who no longer manages the card
  gets the 404, not the stored answer. It runs again once the locks are held, so
  a caller demoted or revoked while the save waited gets the 404 and nothing is
  written.
- **409** with the report, `refused: true` and every reason (nothing written), from
  a dry run or a save, when:
  - a printed due would not be after its new close, or would be out of order with
    the statements before and after it;
  - a printed due, minimum due or reconciliation is already stored on the new close;
  - a card installment row on the old close was posted after the new close, or
    another row standing for the moved month's occurrence would leave the
    statement because of its posting date (posted after the new close and on or
    before the old one, and not before its own date); a row the edit leaves on
    the same statement, or moves onto it (a close moved later), is not refused.
    An occurrence with an explicit forced date is exempt; a row linked to the
    installment by hand, with no `occurrence_date`, is checked when it is on the
    old close, though it is never re-dated;
  - an explicit forced date on a neighbouring installment payment would be out of
    order with the new close;
  - a re-dated row would fall outside the record dates;
  - on a save only, a reconciled or paid statement's rows or total would change and
    `accept_history_shift` is false.
- A change in a card installment or its rows while the edit waited for its locks is
  a 409 with a `detail` ("run it again").

The report (`StatementDatesReport`):

| Field | Meaning |
|---|---|
| `card_id`, `dry_run` | As sent. |
| `changed` | The edit moves at least one close (on a dry run, would move). |
| `refused`, `reasons` | Refused, and why (sentences to show). |
| `close_date_before`, `close_date_after` | The statement's close now and after the edit. |
| `period_start` | The statement's first day after the edit. |
| `usual_start`, `usual_close` | Its boundaries with no moved close. |
| `statements[]` | Each statement whose period changes, oldest first: `close_before`, `close_after`, `period_start_before`, `period_start_after`, `total_before`, `total_after` (line-item balance), `line_count_before`, `line_count_after`, `reconciled`, `paid` (a closed statement that holds rows and owes nothing), `needs_acknowledgement`. |
| `moved_rows[]` | Each line item that changes statement: `transaction_id`, `day`, `description` (the statement detail's description rule), `amount` (a credit is negative), `original_amount`, `original_currency`, `from_close`, `to_close`. A foreign-currency row with no stored rate (the statement detail's `unconverted_lines`) is listed with `amount` null and its face in `original_amount` and `original_currency` (null on every other row); it is in no total or line count. |
| `redated_installment_rows[]` | Each card installment row moved onto the new close: `transaction_id`, `old_date`, `new_date`. |
| `rekeyed` | `{due, minimum, reconciliation}`: how many move with their statement. |
| `needs_acknowledgement` | Any statement needs it. |
| `history_shift_accepted` | As sent. |

`GET /cards/{id}/credit` gives each closed statement and the open cycle
`period_start`, `usual_start`, `usual_close`, `close_overridden` and
`start_overridden`. Its closed statements are the six most recent plus any older
one still owed or whose close or start is moved, so a moved date stays editable.
A moved statement (or the one after it, its start moved) closing before the card's
first recorded statement is listed too, first, with `dates_only: true`: its period
and dues, a zero total, nothing owed, no minimum, and never the statement to pay
(STU-830). A card with no moved close lists exactly what it did.
The account payload lists a card's moved closes as `statement_closes`
(`[{month: "YYYY-MM", close}]`).

## What a save writes

In one transaction, after taking the locks in `core/locking.py` order (the budget
lock of each card installment's creator, each installment charged on the close in
any state, each linked row, then the card):

1. The override row of each month whose close moves (upserted, or deleted when back
   on the usual day), with `created_by_actor` the caller.
2. Each printed due, minimum due and reconciliation moves from the old close to the
   new close of the same month. The printed due order is checked first.
3. Each linked row of a card installment charged on the close, dated on the old
   close of a moved month and standing for that month's occurrence, moves onto the
   new close (`installment_redate.redate_row`; time of day, `occurrence_date` and
   posting date kept, budgets recomputed). Rows of an occurrence with an explicit
   forced date are left alone, and so is a row linked by hand with no
   `occurrence_date` (after the posting-date check).
4. `statements_store.reset_cards` forgets the card's stored statements; the next
   read rebuilds them under the new closes.

Other cards, statements whose period does not change, payments and explicit forced
dates are not touched.

## Writes and reads while a save runs

- The printed minimum's PUT and DELETE check the close, take the card's lock (the
  one a save holds to its commit) and check it again on the moved closes read
  afresh: a close moved while they waited is a 409 and nothing is written. The
  printed due's PUT and DELETE take the lock before they check the close, so a
  moved close is their usual 422.
- A stored-statements read takes the moved closes before its shared hold on the
  store, and reads them again under the hold with the stored rows
  (`statements_store._lock_and_read`). A card whose closes differ (a save and a
  rebuild committed in between) has its rows replayed under the closes the read
  uses, never its stored rows. A card read from the store has its cycles built
  under the closes and printed dues read with its stored rows
  (`StoredCycles.closes`, `StoredCycles.dues`), never under ones read later, so a
  save committing after the store read drops no balance and keeps each kept
  close's printed due (its status, and its payable's date).
- The closing-day change checks for moved closes before anything else about the
  card, so a card with only a legacy due day gets the same refusal.

## Out of scope (follow-ups)

- The reconcile endpoint writing the printed close itself.
- Keeping moved closes through a closing-day change.
- A close in another month than its usual one.
