"""How accurate the spending estimate is (STU-981), on made-up figures only."""
import ast
import importlib.util
import os
import re
import subprocess
import sys
from collections import defaultdict
from dataclasses import fields
from datetime import date, datetime, time
from decimal import Decimal as D
from functools import lru_cache
from pathlib import Path

import pytest
from sqlalchemy import event, text
from sqlalchemy.engine import Engine

from app import estimate_check
from app.core.database import Base
from app.core.time import manila_today
from app.models.transaction import Transaction
from app.services import spending_estimate, spending_forecast
from app.services.everyday_spending import EverydaySpending, Group, SortedEntry
from app.services.recurrence import shift_month
from app.services.spending_estimate import Purchase, cents, estimate
from app.services.spending_forecast import _Source
from app.tests.conftest import PRIVATE, sw_db_reachable
from app.tests.data.spending_households import households
from app.tests.test_everyday_spending import Book, _change
from app.tests.test_spending_estimate import Home

BACKEND = Path(__file__).resolve().parents[2]
SCRIPT = BACKEND / "scripts" / "estimate_check.py"
needs_db = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

CALENDAR = (3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 1, 2)


def _book(months):
    """``months`` months of like purchases, and a large one in the first and the last."""
    purchases = [Purchase(100 * m + i, m, "food", 1, D(300 + 7 * m + i))
                 for m in range(months) for i in range(10)]
    large = {0: D(5_000), months - 1: D("3100.01")}
    purchases += [Purchase(100 * m + 99, m, "travel", 1, amount) for m, amount in large.items()]
    return purchases, CALENDAR[:months]


@pytest.fixture
def home(sw_client, sw_db, sw_people):
    """A history from January 2027. The report is told what day it is."""
    return Home(sw_db, sw_people("Alice", "Owner"), sw_client)


# --- AC1 -------------------------------------------------------------------------------------


def test_one_offs_count_from_three_months():
    for months in (3, 4, 5):
        purchases, calendar = _book(months)
        found = estimate(purchases, calendar)
        one_offs = sum((p.amount for p in found.one_offs), D(0))
        assert one_offs == D("8100.01") and found.share == one_offs / months
        assert found.month(1) == found.level + one_offs / months
        if months == 3:
            # Everyday or a one-off, every purchase is of the same three months.
            average = sum((p.amount for p in purchases), D(0)) / 3
            for h in (1, 3, 6):
                assert cents(sum(found.month(m) for m in range(1, h + 1))) == cents(h * average)


# --- AC2 -------------------------------------------------------------------------------------

HOUSEHOLDS = 2_400
HISTORY = (3, 6, 12)  # months
AHEAD = 6
CURRENCY = "PHP"


def _month(i):
    return 2000 + i // 12, i % 12 + 1


@lru_cache(maxsize=None)
def _households():
    """Each as ``{month: [(category, amount)]}``, in cents."""
    out = []
    for rows in households(HOUSEHOLDS):
        by_month = defaultdict(list)
        for month, category, amount in rows:
            by_month[month].append((category, cents(D(repr(amount)))))
        out.append(dict(by_month))
    return out


def _history(by_month, months):
    """A household's months as ``everyday_spending`` would hand them on."""
    entries, totals = [], defaultdict(lambda: defaultdict(D))
    for i in months:
        for category, amount in by_month[i]:
            group = Group("category", category)
            entries.append(SortedEntry(
                transaction_id=len(entries), day=date(*_month(i), 1), account_id=1,
                currency=CURRENCY, amount=amount, rule=None, counted=amount, group=group))
            totals[group][_month(i)] += amount
    return EverydaySpending(tuple(map(_month, months)), {CURRENCY: totals}, tuple(entries))


@lru_cache(maxsize=None)
def _figures(history):
    """Six months ahead from ``history`` months, the start months spread over the
    calendar: the same households and starts for every method and length of history."""
    cases = []
    for i, by_month in enumerate(_households()):
        start = 12 + i % 12
        ahead = range(start, start + AHEAD)
        found = _history(by_month, range(start - history, start))
        spent = sum((amount for m in ahead for _, amount in by_month[m]), D(0))
        cases.append(estimate_check.score(
            found, CURRENCY, found.months, [_month(m) for m in ahead], spent, start))
    return estimate_check.figures(cases, AHEAD)


def test_chosen_method_passes():
    assert len(_households()) >= 600
    for history in HISTORY:
        found = _figures(history)
        assert estimate_check.in_bounds(found.held, found.starts), (history, found)
        assert found.typical <= found.plain_typical, (history, found)
        if history >= 6:
            assert found.typical < found.plain_typical, (history, found)


def test_fallback_range_passes():
    for history in HISTORY:
        found = _figures(history)
        assert estimate_check.in_bounds(found.fallback_held, found.starts), (history, found)


def test_fallback_uses_the_t_of_its_history():
    """Twelve months of 900 and 1,100 in turn: a deviation of 104.447, and a mean of
    3,100 for the next three months. The half width is T80[11], 1.363, x 104.447 x
    the root of 3 + 9 / 3: 348.71. T80[2] would make it 482.51, T80[10] 351.01 and
    T80[12] 346.92: the figures just inside and just outside tell those three apart."""
    by_month = {i: [("food", D(1_100 if i % 2 else 900))] for i in range(12)}
    found = _history(by_month, range(12))

    def held(spent):
        ahead = [_month(i) for i in (12, 13, 14)]
        return estimate_check.score(found, CURRENCY, found.months, ahead, D(spent)).fallback_held

    assert [held(x) for x in (3_448, 3_449, 3_500)] == [True, False, False]
    assert [held(x) for x in (2_752, 2_751, 2_700)] == [True, False, False]


# --- AC3 -------------------------------------------------------------------------------------


@needs_db
def test_runs_served_code(home, monkeypatch):
    _spend(home, _months((2027, 1), 9))
    home.buy(9_000, "03-12", category_id=home.category("Travel"))

    def made_up():
        found = _figures.__wrapped__(6)  # not the saved figures
        return found.typical, found.lean, found.plain_typical

    def real():
        """Each length's (typical miss and lean, the plain average's typical miss)."""
        lines = estimate_check.report(home.db, home.who["id"], date(2027, 10, 1))
        served = [x.split(", range held")[0] for x in lines if x.startswith("    typical miss")]
        return served, [x for x in lines if x.startswith("    plain average")]

    before, told = made_up(), real()
    served = spending_forecast._estimate

    class Tripled(spending_estimate.Estimate):
        def month(self, calendar_month):
            return 3 * super().month(calendar_month)

    def tripled(history, source):
        found = served(history, source)
        return Tripled(**{f.name: getattr(found, f.name) for f in fields(found)})

    # The forecast's estimator, and the monthly figure alone: the width is as it was.
    monkeypatch.setattr(spending_forecast, "_estimate", tripled)
    after, now = made_up(), real()
    assert after[0] != before[0] and after[1] != before[1]
    assert len(told[0]) == 3 and all(x != y for x, y in zip(now[0], told[0]))
    assert (after[2], now[1]) == (before[2], told[1])  # the plain average isn't the estimate


@needs_db
def test_never_looks_ahead(home, monkeypatch):
    _spend(home, _months((2027, 1), 12))
    card, fun = home.billed(), home.category("Fun")
    home.buy(4_000, "02-05", category_id=fun)
    changed = home.buy(700, "07-06", category_id=fun)
    made = {}
    served = estimate_check.score

    def spy(history, currency, months, ahead, total, start=0):
        # The estimate, by the month it starts in.
        made[ahead[0]] = spending_forecast._estimate(history, _Source(currency, list(months)))
        return served(history, currency, months, ahead, total, start)

    def estimates():
        made.clear()
        home.db.expire_all()
        estimate_check.report(home.db, home.who["id"], date(2028, 1, 1))
        return dict(made)

    monkeypatch.setattr(estimate_check, "score", spy)
    before = estimates()
    assert (2027, 7) in before and (2027, 11) in before
    # Everything changed is dated from July on. The refund is big enough to reach back
    # past July in what was really spent, which the estimates must not feel.
    _change(home.db, Transaction, changed, amount=D(9_999))
    home.buy(8_000, "07-01", card, category_id=home.food)
    home.credit(2_500, "07-02", category_id=fun)
    home.credit(20_000, "08-20", card, category_id=home.food)
    for m in (7, 8, 9):  # a monthly repeat
        home.buy(1_234, f"{m:02}-09")
    after = estimates()
    earlier = [start for start in before if start <= (2027, 7)]
    assert len(earlier) > 3
    assert {m: after[m] for m in earlier} == {m: before[m] for m in earlier}
    assert after[(2027, 11)] != before[(2027, 11)]  # the changes do count, later


# --- AC7 -------------------------------------------------------------------------------------


def test_estimate_unchanged_outside_three_to_five(monkeypatch):
    now = {months: estimate(*_book(months)) for months in range(1, 13)}
    monkeypatch.setattr(spending_estimate, "SPREAD_MONTHS", 6)  # the rule before STU-981
    for months, found in now.items():
        assert (estimate(*_book(months)) == found) == (months not in (3, 4, 5)), months


def _imports(path):
    for node in ast.walk(ast.parse(path.read_text())):
        if isinstance(node, ast.Import):
            yield from (name.name for name in node.names)
        elif isinstance(node, ast.ImportFrom):
            yield from (f"{node.module}.{name.name}" for name in node.names)


def test_not_reachable_from_the_app():
    own = {BACKEND / "app" / "estimate_check.py"}
    found = [p for p in (BACKEND / "app").rglob("*.py")
             if "tests" not in p.parts and p not in own]
    found += [BACKEND / "main.py"] if (BACKEND / "main.py").exists() else []
    assert len(found) > 50
    assert not [p for p in found if any("estimate_check" in name for name in _imports(p))]
    # Nor by any other way in: the app, its endpoints and jobs included, never loads it.
    loaded = subprocess.run(
        [sys.executable, "-c",
         "import sys, app.main; print('app.estimate_check' in sys.modules)"],
        cwd=BACKEND, env=os.environ, capture_output=True, text=True, check=True)
    assert loaded.stdout.strip().splitlines()[-1] == "False"


# --- AC4 -------------------------------------------------------------------------------------

NUMBER = r"[0-9]+\.[0-9]%"
ALLOWED = [re.escape(line) for line in estimate_check.LIMITS] + [
    r"currency [0-9]+",
    r"  full months: [0-9]+",
    r"  can't test yet: [0-9]+ more month\(s\) needed",
    r"  [136] month\(s\) ahead: (no test dates|start months [0-9]+, not overlapping [0-9]+)",
    rf"    typical miss {NUMBER}, lean [+-]{NUMBER}, range held {NUMBER}",
    rf"    plain average's typical miss {NUMBER}",
    r"    6 months: (pass|fail|too few to judge)",
]


def _run(*args, env=None, cwd=None):
    env = {**os.environ} if env is None else env
    return subprocess.run([sys.executable, str(SCRIPT), *map(str, args)], env=env, cwd=cwd,
                          capture_output=True, text=True, timeout=120)


@pytest.fixture
def made_up(sw_client, sw_db, sw_people):
    """A book in the months before the real today, which the script runs on: fifteen full
    months in pesos, three in dollars, and private names and figures."""
    who = sw_people(f"{PRIVATE}first", f"{PRIVATE}last")
    book = Book(sw_db, who)
    today = manila_today()

    def day(ago, of_month=10):
        return datetime.combine(date(*shift_month(today.year, today.month, -ago), of_month),
                                time(4))

    travel = book.category(f"{PRIVATE} travel")
    dollars = book.account(f"{PRIVATE} dollars", currency="USD")
    card = book.account(f"{PRIVATE} card", "credit", billing_cycle_start=15,
                        days_until_due_date=10, payment_account_id=book.bank)
    for ago in range(16, 0, -1):
        for n in range(3):
            book.buy(D("7777.77") + ago * 10 + n, day(ago, 5 + n), category_id=book.food,
                     description=f"{PRIVATE} groceries")
        if ago % 5 == 0:
            book.buy(D("45678.91"), day(ago, 20), card, category_id=travel)
        if ago <= 4:
            book.buy(D("333.33") + ago, day(ago), dollars, currency="USD")
    return book


def _snapshot(db):
    db.expire_all()
    rows = {table.name: sorted(map(repr, db.execute(table.select()).all()))
            for table in Base.metadata.sorted_tables}
    db.rollback()
    return rows


@needs_db
def test_output_has_percentages_only(made_up):
    done = _run("--user-id", made_up.id)
    assert (done.returncode, done.stderr) == (0, ""), done.stdout
    lines = done.stdout.splitlines()
    for line in lines:
        assert any(re.fullmatch(pattern, line) for pattern in ALLOWED), line
    for private in (PRIVATE, "7777", "45678", "333.", "PHP", "USD", "Food", "@example"):
        assert private not in done.stdout
    # Pesos first, with more entries. Both kinds of answer are there.
    assert lines[len(estimate_check.LIMITS):][:2] == ["currency 1", "  full months: 15"]
    assert lines[lines.index("currency 2") + 1:][:2] == [
        "  full months: 3", "  can't test yet: 6 more month(s) needed"]
    assert any(line.startswith("    typical miss") for line in lines)

    secret = f"{PRIVATE}secret"
    unreachable = f"postgresql://{secret}:{secret}@127.0.0.1:1/{secret}"
    for args, url, kind in (
            (("--user-id", secret), None, "ArgumentError"),
            (("--user-id", made_up.id, secret), None, "ArgumentError"),
            ((f"--{secret}",), None, "ArgumentError"),
            (("--user-id", 2_000_000_000), None, "LookupError"),
            (("--user-id", made_up.id), unreachable, "OperationalError"),
            (("--user-id", made_up.id), secret, "ArgumentError")):
        done = _run(*args, env=None if url is None else {**os.environ, "DATABASE_URL": url})
        assert done.returncode == 2 and done.stderr == "", (args, done.stderr)
        assert secret not in done.stdout
        assert done.stdout == f"error: {kind}\n", (args, done.stdout)


def _script():
    spec = importlib.util.spec_from_file_location("estimate_check_script", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@needs_db
def test_writes_nothing(made_up, monkeypatch, capsys):
    before = _snapshot(made_up.db)
    assert _run("--user-id", made_up.id).returncode == 0
    assert _snapshot(made_up.db) == before

    sent = []

    def heard(conn, cursor, statement, *args):
        sent.append(" ".join(statement.split()))

    script = _script()
    monkeypatch.chdir(BACKEND)  # main() moves away, and this moves back
    event.listen(Engine, "before_cursor_execute", heard)
    try:
        assert script.main(["--user-id", str(made_up.id)]) == 0
    finally:
        event.remove(Engine, "before_cursor_execute", heard)
    assert "SET TRANSACTION READ ONLY" in sent
    first_read = next(i for i, s in enumerate(sent) if s.startswith("SELECT users"))
    assert sent.index("SET TRANSACTION READ ONLY") < first_read
    assert not [s for s in sent if s.split()[0] in ("INSERT", "UPDATE", "DELETE", "COMMIT")]

    # And the database itself refuses a write from where the report runs.
    def writes(db, user_id):
        db.execute(text("UPDATE users SET first_name = first_name WHERE id = :id"),
                   {"id": user_id})
        return []

    capsys.readouterr()
    monkeypatch.setattr(estimate_check, "report", writes)
    assert script.main(["--user-id", str(made_up.id)]) == 2
    assert capsys.readouterr().out == "error: ReadOnlySqlTransaction\n"


@needs_db
def test_database_url_from_environment_only(made_up, tmp_path):
    env = {k: v for k, v in os.environ.items() if k != "TT_DISABLE_DOTENV"}
    url = env.pop("DATABASE_URL")
    (tmp_path / ".env").write_text(f"DATABASE_URL={url}\n")
    done = _run("--user-id", made_up.id, env=env, cwd=tmp_path)
    assert (done.returncode, done.stderr) == (2, "")
    assert done.stdout == "refused: DATABASE_URL is not set\n"

    # With it set, the file still isn't read: this one would stop the settings loading.
    (tmp_path / ".env").write_text("ENVIRONMENT=production\n")
    env = {k: v for k, v in env.items() if k not in ("ENVIRONMENT", "SECRET_KEY")}
    done = _run("--user-id", made_up.id, env={**env, "DATABASE_URL": url}, cwd=tmp_path)
    assert done.returncode == 0, done.stdout

    done = _run("--user-id", made_up.id, env={**env, "DATABASE_URL": url, "PGHOST": "x"})
    assert done.returncode == 2 and done.stdout.startswith("refused: PGHOST")


@pytest.mark.parametrize("route", ["PGPASSFILE", "HOME"])
def test_stderr_carries_no_private_path(tmp_path, route):
    """libpq itself warns, on the file descriptor, of a password file others can read."""
    folder = tmp_path / f"{PRIVATE}folder"
    folder.mkdir()
    secrets = folder / ".pgpass"
    secrets.write_text("nowhere:1:none:nobody:nothing\n")
    secrets.chmod(0o644)
    env = {**os.environ, "DATABASE_URL": "postgresql://nobody@127.0.0.1:1/none",
           route: str(secrets if route == "PGPASSFILE" else folder)}
    if route == "HOME":
        env.pop("PGPASSFILE", None)
    done = _run("--user-id", 1, env=env)
    assert (done.returncode, done.stderr) == (2, "")
    assert done.stdout == "error: OperationalError\n"


def test_only_a_named_postgresql_target(tmp_path):
    file = tmp_path / f"{PRIVATE}.db"
    for url in (f"sqlite:///{file}", f"mysql://u:p@{PRIVATE}/db", f"postgresql:///{PRIVATE}",
                f"postgresql://{PRIVATE}@127.0.0.1:1", f"postgresql://u@a,b/{PRIVATE}",
                f"postgresql://u@127.0.0.1:1/d?passfile={file}"):
        done = _run("--user-id", 1, env={**os.environ, "DATABASE_URL": url})
        assert (done.returncode, done.stderr) == (2, ""), url
        assert done.stdout.startswith("refused: DATABASE_URL "), (url, done.stdout)
        assert PRIVATE not in done.stdout and str(tmp_path) not in done.stdout
    assert not file.exists()


# --- AC5 -------------------------------------------------------------------------------------


@needs_db
def test_says_what_it_cannot_test(home):
    said = [
        "This tests unplanned spending only.",
        "Past recurring links and left-out choices can't be recovered: only today's are stored.",
        "A link made up to about a month after a start month can still change that start's result."]
    assert list(estimate_check.LIMITS) == said
    # Said every time: with no full month, too few, and figures.
    for today in (date(2026, 12, 20), date(2027, 3, 1), date(2027, 10, 1)):
        assert estimate_check.report(home.db, home.who["id"], today)[:len(said)] == said


# --- AC6 -------------------------------------------------------------------------------------


def _months(first, count):
    return [shift_month(*first, i) for i in range(count)]


def _spend(home, months, monthly=3_000):
    for year, month in months:
        for n in range(2):
            home.buy(D(monthly) / 2, datetime(year, month, 10 + n, 4), category_id=home.food)


def _told(home, today):
    home.db.expire_all()
    return estimate_check.report(home.db, home.who["id"], today)[len(estimate_check.LIMITS):]


def _starts(lines, length):
    (line,) = [x for x in lines if x.startswith(f"  {length} month(s) ahead")]
    return line.split(": ")[1]


@needs_db
def test_too_little_history(home):
    _spend(home, _months((2027, 1), 9))
    assert _told(home, date(2027, 9, 1)) == [
        "currency 1", "  full months: 8", "  can't test yet: 1 more month(s) needed"]
    nine = _told(home, date(2027, 10, 1))
    assert nine[:2] == ["currency 1", "  full months: 9"]
    assert _starts(nine, 6) == "start months 1, not overlapping 1"
    assert _starts(nine, 3) == "start months 4, not overlapping 2"
    assert _starts(nine, 1) == "start months 6, not overlapping 6"
    assert nine[-1] == "    6 months: too few to judge"


@needs_db
def test_real_data_actuals(home, monkeypatch):
    spent = {}
    served = estimate_check.score

    def spy(history, currency, months, ahead, total, start=0):
        spent[len(ahead), start] = total
        return served(history, currency, months, ahead, total, start)

    monkeypatch.setattr(estimate_check, "score", spy)
    _spend(home, _months((2027, 1), 4))
    # Nothing is spent from May: every start has nothing ahead of it but April's.
    lines = _told(home, date(2027, 10, 1))
    assert _starts(lines, 1) == "start months 1, not overlapping 1"
    assert spent[1, 3] == 3_000 and spent[6, 3] == 3_000

    # Money back in a finished month after April lowers what April came to; in the
    # month that isn't finished it doesn't.
    home.credit(1_000, "06-10", category_id=home.food)
    home.credit(500, "10-01", category_id=home.food)
    _told(home, date(2027, 10, 2))
    assert spent[1, 3] == 2_000 and spent[3, 3] == 2_000

    # An unposted entry from before the first posted one moves no month.
    home.buy(50, datetime(2026, 6, 5, 4), is_posted=False)
    assert _told(home, date(2027, 10, 2))[1] == "  full months: 9"
    home.buy(50, datetime(2026, 6, 5, 4))  # a posted one does
    assert _told(home, date(2027, 10, 2))[1] == "  full months: 15"


@needs_db
def test_real_data_no_test_dates(home):
    _spend(home, _months((2027, 1), 3))
    lines = _told(home, date(2027, 10, 1))
    assert lines == ["currency 1", "  full months: 9",
                     *(f"  {h} month(s) ahead: no test dates" for h in (1, 3, 6))]


@needs_db
def test_real_data_verdict(home):
    _spend(home, _months((2027, 1), 18))
    nine_starts = _told(home, date(2028, 6, 1))
    assert _starts(nine_starts, 6).startswith("start months 9,")
    assert nine_starts[-1] == "    6 months: too few to judge"
    ten = _told(home, date(2028, 7, 1))
    assert _starts(ten, 6) == "start months 10, not overlapping 2"
    # The same every month: the range holds every time, which is too often.
    assert "range held 100.0%" in ten[-3] and ten[-1] == "    6 months: fail"

    def of(held, typical="0.1", starts=100):
        return estimate_check.verdict(estimate_check.Figures(
            starts, 1, D(typical), D(0), held, D("0.2"), 0))

    assert [of(h) for h in (69, 70, 90, 91)] == ["fail", "pass", "pass", "fail"]
    assert (of(80, "0.2"), of(80, "0.3")) == ("fail", "fail")  # a tie, and worse
    assert of(8, starts=9) == "too few to judge"
    assert of(8, starts=10) == "pass"
