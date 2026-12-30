# Idempotent creates (`Idempotency-Key`)

STU-604 (PERF-9). The contract the save outbox (PERF-10) relies on. Code: `backend/app/core/idempotency.py`.

## For a client

Send `Idempotency-Key: <uuid>` on a create. Make the UUID once per save and send the same one on every retry of
that save. The routes that honour it are listed in `OUTBOX_ENDPOINTS` (`core/idempotency.py`):

| Route | Used for |
|---|---|
| `POST /transactions/` | add a transaction |
| `POST /transactions/repeating` | add a transaction that repeats |
| `POST /transactions/{id}/repeat` | make a saved transaction repeat |
| `POST /cards/{id}/payments` | pay a card (one transfer) |
| `POST /cards/{id}/statements/reconcile` | reconcile a card statement (an apply) |
| `POST /cards/{id}/closing-day` | change a card's closing day (an apply; a dry run writes nothing and stores nothing) |
| `POST /cards/{id}/statements/{close}/dates` | set one statement's dates from the printed statement (a save; a dry run writes nothing and stores nothing) |
| `POST /accounts/{id}/statements/reconcile` | reconcile a savings, checking or e-wallet statement (an apply) |
| `POST /accounts/{id}/loan-payment` | pay a loan (one transfer). Replayed while the caller can still edit the loan and the account that paid |
| `POST /accounts/{id}/loan-prepayment` | pay extra into a loan, replayed on the same terms |
| `POST /budget-entries/` | add a recurring entry |
| `POST /budget-entries/{id}/materialize` | Mark paid, Charged (Due card Record) |
| `POST /budget-entries/{id}/materialize-due` | Post N due |
| `POST /budget-entries/{id}/materialize/undo` | undo a Mark paid (see "Undo of a Mark paid") |

The due list's Post of a pending row, in Plans, is `PUT /transactions/{id}` with `{"is_posted": true}`, and its row's
`due_marker` when it pays a card or loan (see "Payments from the due list"). The web
app sends its queued edits, Posts and deletes of a transaction with a key and the version of the copy they were made
from (STU-973), and without either when the copy has no `updated_at`; Mark as not posted sends the version alone. A retried `DELETE` that gets 404 is a
success.

| Request | Answer |
|---|---|
| no header | as before |
| first request with a key | the route's normal answer; the answer is stored with the create |
| same user, key, route and body again | the stored status, body and headers, byte for byte; nothing is created |
| same key, other route (path included) or other body | 422 |
| key not a UUID | 422 |
| same key, another user | independent |
| first attempt failed (any non-2xx) | nothing stored; retry with the same key |
| same key while the first request is still running | waits for it, then replays its answer (or runs, if it failed) |

The body is compared as canonical JSON (parsed, keys sorted), so key order and spacing do not matter. A Mark paid
replay also returns the `X-Occurrence-*` headers. Keys live 7 days (the daily `post-due-installments` job deletes
older rows).

### Edits and deletes of a transaction (STU-965)

`PUT` and `DELETE /transactions/{id}` honour a key too (`KEYED_CHANGES`). The table above holds, except:

- A key needs `expected_updated_at` (null counts; `null` in a delete's address), else 422.
- The first reply is the route's normal one. The same request again changes nothing and gets only
  `{"outcome": "saved" | "deleted", "id": ..., "updated_at": ...}`: the version the edit saved, or the deleted row's
  last one (null if it was never edited). Nothing else of the reply is stored; read the row again for the rest. That
  goes for `bill_due_again` too (see "A deleted or unlinked payment"): only the first reply says it.
- A repeated edit is answered only while the caller can still read the row, else 404. A repeated delete is always
  answered.
- The version in a delete's address is matched as well as the body. It is compared as text, so repeat the request
  exactly: the same instant written another way is a 422.
- Once the key is gone, the version decides: a repeated edit is a 409 `stale_copy` (404 if the row is gone or out of
  reach), a repeated delete a 404.

### Payments from the due list (STU-982)

A key stops one request from running twice. It does not stop two people, or one person on two devices, from each
paying the same thing with a key of their own. The due list's `due_marker` does (`backend/app/services/due_marker.py`):
send the row's marker with the payment, and it is refused with a 409 when what the card or loan owes, or its payments,
changed since the list was read.

- **Read** in `GET /dashboard/due` and `GET /dashboard/snapshot`, on each row the caller can pay a card or loan from.
- **Sent** as `due_marker` on `POST /cards/{id}/payments`, `POST /accounts/{id}/loan-payment` and `/loan-prepayment`,
  `PUT /transactions/{id}` with `is_posted: true`, and `POST /budget-entries/{id}/materialize`.
- **Mark paid** also takes `confirmed_due_date` and `confirmed_amount`, what the list showed, together with
  `occurrence_date`; a marker needs all three (422). An occurrence already paid is a 200 with
  `X-Occurrence-Outcome: already_posted`, whatever became of the schedule since.
  Only a posted row that pays it counts: a transfer needs one between the same two accounts. A payment the caller can't
  read is a `due_changed` that leaves the day out and doesn't mention it.
- **A refund is no payment** (STU-1027). A refund is money coming in that is tied to an expense, a recurring transfer
  included. Posted or not, it stands for none of the expense's dates: Autopay, each press, the due lists and the forecast
  treat the date as if the refund weren't there. It keeps its tie, and one that isn't posted stays in Due and Activity as
  money to post. Two things still see it: Pay from without a confirmation is refused by any row tied to the date, and
  Undo of a payment by any tied row that changed since.
- **The order:** the access check, the repeated key, already paid, `stale_copy`, then `due_changed`. So a repeat with the
  same key gets its first answer even though that payment changed the marker.
- **Refused:** `{"detail": {"code": "due_changed", "message", "source", "source_id", "name", "currency", "items":
  [{"due_date", "amount"}], "total"}}`, what is owed now. A loan with nothing due in the next 30 days shows its next
  payment. Nothing is stored, so the same key may be used again.
- **Without a confirmation** what the list showed isn't checked, and without a marker the card or loan isn't. A date of an
  expense that is already paid is still never recorded again, whatever account paid it (STU-1018):
  - Post all due moves the schedule past it. The payment is in `results` as `already_posted`, or left out of them, and of
    what is stored for the key, when the caller can't read it.
  - Mark paid is a 200 `already_posted` that moves the schedule on. With `advance` false it is a 409 "This occurrence is
    already recorded".
  - Charged is a 409 "This occurrence is already recorded".
  - When the caller can't read the payment, Mark paid and Charged are the `due_changed` above, without that date.
- **An expense with a last payment** (STU-1029) uses up one of its payments for each date its schedule passes, whatever
  account paid it. So here a confirmed Mark paid of a paid date, `already_posted` too, moves the schedule on when every
  date before it is paid. And Mark paid or Charged of a later date passes the paid ones before it in the same commit, for
  a caller who can't read those payments as well. While one before it is unpaid or only held, it is the 409 "Record the
  oldest unrecorded month first". Undo puts the schedule back as it was before all of them. A press that only moved the
  schedule on has nothing to undo.
- **The amount's currency** (STU-1023): `amount_currency` on Mark paid says what `amount` is in. It must be the currency of
  the payment the amount is recorded on: a held payment's own (`held_currency` of the date in `GET
  /budget-entries/{id}/occurrences`), or for a new one its account's, with Pay from and Charged too. Another one is a 400
  "This payment is in USD. Enter the amount in USD."
  - An `amount` without it is read in the currency of the entry's account as it is now, or of the account chosen in Pay
    from. When the date's payment is held in another one it is a 400 "This payment is held in USD. Leave the amount out
    to keep the held one, or change it in Activity."
  - It is checked last, just before anything is written. A date already paid answers as it always has. Nothing is stored,
    so the same key may be used again.
- **A payment held on another account** (STU-1023). A bill on a shared account doesn't count a payment that its maker
  holds, not posted yet, on another account. For that person, and nobody else, the date has `held_elsewhere: true` in `GET
  /budget-entries/{id}/occurrences`, and recording it again is refused after "already paid" and `due_changed`:
  - Mark paid and Charged are a 409 "You already have a payment for Oct 5 on another account. It isn't posted yet, so
    nothing was recorded. To add a second one, use Mark paid in the app." With `second_payment: true`, sent only when the
    person was told of it, the payment is recorded and the held one stays. Pay from is refused as before, with or without
    the field.
  - Post all due is a 409 "You already have a payment for Oct 5 on another account. Mark these dates paid one at a time."
    when any due date has one. None of the dates is recorded.
  - Nothing is stored, so the same key records once the held payment is gone.
  - Autopay asks nobody, so it waits (STU-1025), and so does the review of a card installment. Whoever starts the run,
    the dates before that one are paid, and it and the later ones stay due until the held payment is posted, moved,
    untied or deleted, or a second one is recorded with Mark paid. The reason, `planned_payment`, is told only to the person who
    holds the payment. Anyone else who starts the run gets the number of payments posted, and the reason that their own
    list gives. The review that waits, sent again as it was, is a 409 "This installment changed since you opened the
    review", since dates are still due: nothing is recorded, and the app reads the review again.
  - An installment's lists give the same person `planned_payment` as its `block_reason`, and its review says why it
    doesn't record a month (`not_recorded`): `paid_elsewhere`, `planned_payment`, or `stays_due` for one after such a
    held payment. For anyone else both are null, and the review is as without the payment.
- **The same key again**, for Mark paid and Post all due, is a 404 once the caller can no longer read a payment in the
  answer, however little of it the answer showed.
- **The web app** (STU-993) sends what the person was looking at when the form opened, and never a newer marker than the
  form showed. Mark paid, Mark received and Posted send the chosen occurrence's date and amount, and the marker of the
  entry's row when it pays a card or loan. Pay on a card's row, and posting a held payment into a card or loan in Plans,
  send the row's marker. Charged, Post all due, any other held row, a payment from an account page and posting on
  Activity send neither. So does Mark paid of an entry that pays a card or loan when no row of the list has its marker,
  or from Activity's Scheduled view, whose rows have none. After a
  `due_changed`, Edit reads the list again and shows `items` as "What is owed now", and the next press sends the new values
  with a new key. A payment that went with a marker is never sent again without one.
  It sends `amount_currency` with every `amount`, and `second_payment` only from the form, while that says that the date
  has a held payment on another account. One press never sends it.

### Undo of a Mark paid (STU-1020)

`POST /budget-entries/{id}/materialize/undo` deletes the payment and gives the bill its next date, its count of
payments left and its active state from before, in one commit. Autopay stays as it is. Code:
`backend/app/services/payment_undo.py`.

- **Send** `{"payment_key": <the Idempotency-Key the payment was sent with>}`, and an `Idempotency-Key` of its own.
  The reply is `{"entry_id", "transaction_id"}`, the payment that is gone.
- **What can be undone:** a posted payment that `materialize` created, of an expense that isn't a transfer, on the
  bill's own account, sent with a key, by the person who sent it, within 7 days. `materialize` then keeps three more
  things in the key's `replay_meta`, under `undo`: the bill's next date, count and active state from before, the bill
  as the payment left it, and the payment's version. Its reply is the same. The payments tied to the bill are kept as
  a digest only, because some may be on accounts the person can't see.
- **The order:** the bill's write rule and the right to delete the payment (404 "Budget entry not found"), then the
  repeated key, then 409 "This payment or its bill changed, so it can't be undone". A key that has no `undo` for this
  bill is a 404 "There is nothing to undo": someone else's, another bill's, too old, or saved for any other payment or
  before this existed. The state from before is never worked out from the bill as it is.
- **Changed** means the payment was edited or deleted, or the bill was edited, paid again, moved or paused, or a
  payment was tied to it, taken off it or posted, on any account. The refusal doesn't say which.
- **The same key again** gets the first answer while the person may still edit the bill and delete a payment on the
  account it was on. That account is kept with the Undo's key. Another key gets the 409.
- **The payment's own request again** after an Undo is the 409 of any deleted payment, and records nothing.

### A deleted or unlinked payment (STU-1043)

`DELETE /transactions/{id}`, and `PUT /transactions/{id}` with another `budget_entry_id` or null, need no
`payment_key`: they work the date out from the bill as it is. The bill is due again on the date the payment was
recorded for, a plan has one more payment left, and a bill that ended by it is active again, in the same commit.
Code: `backend/app/services/bill_due_again.py`.

- **Only when it is safe:** the bill is an expense that isn't a transfer, the payment was recorded for one of its dates
  (`occurrence_date`), that date is the last one the schedule used, no other payment stands for it, a plan has fewer
  than 360 payments left, and the person may edit the bill. Otherwise the payment goes and the bill stays as it is.
- **Dates that Mark paid skipped over** don't come back, only the payment's own one.
- **Autopay is turned off,** or its next run would record the same payment again.
- **The reply** then has `bill_due_again`: `{"entry_id", "due_date", "autopay_off"}`. `due_date` is the date the lists
  show, so the day it was moved to if it was. `autopay_off` is true only when autopay was on. In every other case the
  field is left out.

## For a route author

Add `idem: Idempotency = Depends(idempotency)` and replace the final `db.commit()` with `finish(idem, db, payload,
model=<response model>, status_code=...)`, building `payload` after `db.flush()`. Add the route to
`OUTBOX_ENDPOINTS`; `test_idempotent_creates_integration.py` fails if a listed route lacks the dependency or an
unlisted one has it. An edit or delete takes `idempotency_change`, calls `require_version` first, commits with
`finish_change`, returns `idem.replay` after its access check, and is listed in `KEYED_CHANGES`.

## Notes

- Table `idempotency_keys` (migration `c3d5e7a9b1f4`). It has one column beyond the plan's, `response_headers`, for
  Mark paid's headers. PERF-7's data-version trigger must exclude this table.
- Retention is by `created_at`; there is no per-row expiry.
