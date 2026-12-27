"""The mark of a bill on a bank account whose amount varies, ``billing_kind`` "bill" (STU-1020).

The form offers it, and Mark paid then asks for the amount. Nothing the server works out may depend
on it: two people have the same household but for the mark, and are told the same but for ids. Skips
without a database.
"""
import re

import pytest

from app.tests import test_mcp_transport_integration as transport
from app.tests.conftest import API, sw_db_reachable, sw_post
from app.tests.test_mcp_read_tools_integration import token_for, tool
from app.tests.test_recurring_missed_integration import _account, _entry
from app.tests.test_settlement_autopay_integration import REF, TOKEN, _job, on_day, pin_clock

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

mcp_client = transport.mcp_client
mcp_on = transport.mcp_on

ENDS = {"never": {}, "after payments": {"end_mode": "after_occurrences", "max_occurrences": 4},
        "on a date": {"end_mode": "on_date", "end_date": "2027-03-31T00:00:00"}}
# What stands for an id and for a time of writing.
ID, STAMP = "<id>", "<stamp>"


def _plain(value, key=""):
    """``value`` with no id, no digest of one and no time of writing."""
    if isinstance(value, dict):
        return {k: _plain(v, k) for k, v in value.items()}
    if isinstance(value, list):
        return [_plain(v, key) for v in value]
    if value is not None and (key == "id" or key.endswith(("_id", "_ids"))):
        return ID
    if value is not None and key in ("created_at", "updated_at"):
        return STAMP
    if isinstance(value, str) and re.fullmatch(r"[0-9a-f]{32,}", value):
        return ID
    return value


@pytest.mark.parametrize("missed", [True, False], ids=["one missed", "none missed"])
@pytest.mark.parametrize("settles", ["manual", "autopay"])
@pytest.mark.parametrize("end", ENDS)
def test_the_mark_changes_no_figure(sw_client, sw_db, sw_people, monkeypatch, mcp_client, mcp_on,
                                    end, settles, missed):
    from app.core.config import settings

    monkeypatch.setattr(settings, "JOB_TOKEN", TOKEN)
    pin_clock(monkeypatch, REF)  # 2026-10-18 in Manila
    day = "2026-10-05" if missed else "2026-10-25"
    homes = []
    for mark in (None, "bill"):
        who = sw_people("Olive", "Owner")
        account = _account(sw_client, who)
        bill = _entry(sw_client, who, account, day, "Electricity", 1_500, billing_kind=mark, **ENDS[end])
        homes.append((who, account, bill))

    def ask(who, path):
        r = sw_client.get(f"{API}{path}", headers=who["headers"])
        assert r.status_code == 200, (path, r.text)
        return r.json()

    def same() -> dict:
        """What both are told, which is the same but for the mark on the bill itself."""
        told = []
        for who, account, bill in homes:
            entry = ask(who, f"/budget-entries/{bill}")
            told.append((entry.pop("billing_kind"), _plain({
                "bill": entry,
                "due list": ask(who, "/dashboard/due"),
                "forecast and missed": ask(who, "/dashboard/snapshot"),
                "coming up": ask(who, "/budget-entries/upcoming-occurrences"),
                "its dates": ask(who, f"/budget-entries/{bill}/occurrences"),
                "payments": ask(who, "/transactions/"),
                "account": ask(who, f"/accounts/{account}"),
                "connector": tool(mcp_client, token_for(sw_db, who), "upcoming_bills")[2]})))
        (none, plain), (mark, marked) = told
        assert (none, mark) == (None, "bill")
        assert marked == plain
        return plain

    before = same()
    assert "Electricity" in str(before["due list"]) and "Electricity" in str(before["connector"])
    assert len(before["forecast and missed"]["missed"]) == (1 if missed else 0)

    if settles == "autopay":
        for who, _, bill in homes:
            r = sw_client.post(f"{API}/budget-entries/{bill}/auto-post", headers=who["headers"],
                               json={"enabled": True, "expected_due": int(missed)})
            assert r.status_code == 200, r.text
        # A missed date is paid as Auto-pay goes on, any other by the job on its day.
        same()
        on_day(monkeypatch, "2026-10-25")
        assert _job(sw_client)["posted"] == (0 if missed else 2)
    else:
        replies = []
        for who, _, bill in homes:
            r = sw_client.post(f"{API}/budget-entries/{bill}/materialize", headers=who["headers"], json={
                "occurrence_date": f"{day}T00:00:00", "transaction_date": "2026-10-18T00:00:00",
                "confirmed_due_date": day, "confirmed_amount": 1_500})
            assert r.status_code == 201, r.text
            replies.append((r.headers["X-Occurrence-Outcome"], _plain(r.json())))
        assert replies[0] == replies[1]
        assert (replies[0][0], replies[0][1]["amount"]) == ("created", 1_500)
    after = same()
    assert [(t["amount"], t["is_posted"]) for t in after["payments"]["items"]] == [(1_500, True)]
    assert after["account"]["balance"] == 48_500


def test_who_sets_and_sees_the_mark(sw, sw_client):
    owner, admin, editor, viewer, stranger = (sw[k] for k in ("a", "d", "b", "v", "s"))
    bill = sw_post(sw_client, owner, "/budget-entries/", {
        "name": "Electricity", "entry_type": "expense", "amount": 1_500, "cadence": "monthly",
        "next_occurrence": "2027-01-05T00:00:00", "account_id": sw["joint"]})["id"]
    path = f"{API}/budget-entries/{bill}"

    def seen(who):
        r = sw_client.get(path, headers=who["headers"])
        return r.json().get("billing_kind", "not told") if r.status_code == 200 else r.status_code

    def put(who, mark):
        return sw_client.put(path, headers=who["headers"], json={"billing_kind": mark}).status_code

    for who in (owner, admin, editor):
        for mark in ("bill", None):
            assert put(who, mark) == 200
            assert [seen(p) for p in (owner, admin, editor)] == [mark] * 3
            # The viewer sees part of the bill, and nothing of its kind.
            assert (seen(viewer), seen(stranger)) == ("not told", 404)

    assert (put(viewer, "bill"), put(stranger, "bill")) == (404, 404)
    assert seen(owner) is None
