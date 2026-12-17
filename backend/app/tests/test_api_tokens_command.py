"""``scripts/api_tokens.py`` (STU-198, AC8 and AC11): issue, list and revoke API tokens.

Every run is a child process, as the owner runs it: the command moves into an empty
directory before importing the app, which must not happen to the test process. The
values it issues exist only in this test's temporary files and the throwaway database.
"""
import base64
import json
import os
import re
import socket
import stat
import subprocess
import sys
from datetime import timedelta
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlalchemy.engine import make_url

from app.mcp_server import tokens
from app.tests.conftest import sw_db_reachable
from app.tests import test_mcp_transport_integration as transport
from app.tests.test_mcp_transport_integration import bearer, initialize

pytestmark = pytest.mark.skipif(not sw_db_reachable(), reason="DATABASE_URL not reachable")

# The transport file's fixtures, used here by name.
mcp_client = transport.mcp_client
mcp_on = transport.mcp_on

BACKEND_DIR = Path(__file__).resolve().parents[2]
SCRIPT = str(BACKEND_DIR / "scripts" / "api_tokens.py")
TOKEN_SHAPE = re.compile(r"tt_[A-Za-z0-9_-]{43}")
JWT_SHAPE = re.compile(r"eyJ[A-Za-z0-9_-]+\.")
MADE_UP = "tt_" + "M" * 43  # token-shaped, never issued

# Runs the command's main() with one fault injected (API_TOKENS_FAULT), as the script does.
DRIVER = """
import importlib.util, json, os, sys
import secrets
script, fault = sys.argv[1], os.environ.get("API_TOKENS_FAULT", "")
spec = importlib.util.spec_from_file_location("api_tokens_under_test", script)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
if fault == "write":
    def failing_write(fd, value):
        os.write(fd, b"tt_partial")
        raise OSError("injected write failure")
    mod._write_value = failing_write
elif fault == "commit":
    import sqlalchemy.exc
    import sqlalchemy.orm
    def failing_commit(self):
        raise sqlalchemy.exc.OperationalError("COMMIT", {}, Exception("injected"))
    sqlalchemy.orm.Session.commit = failing_commit
elif fault == "after-commit":
    import sqlalchemy.engine
    import sqlalchemy.event
    import sqlalchemy.exc
    import sqlalchemy.orm
    real_commit = sqlalchemy.orm.Session.commit
    def refuse(*args, **kwargs):
        raise sqlalchemy.exc.OperationalError("after commit", {}, Exception("injected"))
    def commit_then_fail(self):
        real_commit(self)
        sqlalchemy.event.listen(sqlalchemy.engine.Engine, "before_cursor_execute", refuse)
    sqlalchemy.orm.Session.commit = commit_then_fail
elif fault == "record-random":
    real = secrets.token_bytes
    def recording(n=None):
        raw = real(n)
        with open(os.environ["API_TOKENS_RECORD"], "a") as f:
            f.write(json.dumps({"n": n, "hex": raw.hex()}) + "\\n")
        return raw
    secrets.token_bytes = recording
sys.exit(mod.main(sys.argv[2:]))
"""


def _target():
    url = make_url(os.environ["DATABASE_URL"])
    return ["--expect-host", url.host, "--expect-db", url.database]


def _clean_env(**extra):
    env = {k: v for k, v in os.environ.items() if not k.startswith("PG")}
    env.pop("API_TOKENS_FAULT", None)
    env.update(extra)
    return env


def run(*args, env=None, cwd=None, fault=None, umask=None, record=None):
    """The command as the owner runs it; returns the CompletedProcess (text)."""
    env = _clean_env() if env is None else env
    if fault:
        env = {**env, "API_TOKENS_FAULT": fault}
        if record:
            env["API_TOKENS_RECORD"] = str(record)
        argv = [sys.executable, "-c", DRIVER, SCRIPT, *args]
    else:
        argv = [sys.executable, SCRIPT, *args]
    preexec = (lambda: os.umask(umask)) if umask is not None else None
    return subprocess.run(argv, env=env, cwd=cwd or BACKEND_DIR, capture_output=True, text=True,
                          timeout=120, preexec_fn=preexec)


def issue(email, out, *, name="Claude", scopes="read", days=None, **kw):
    args = ["issue", *_target(), "--user-email", email, "--name", name, "--scopes", scopes,
            "--out", str(out)]
    if days is not None:
        args += ["--days", str(days)]
    return run(*args, **kw)


def rows(db):
    """Every api_tokens row, every column, for a before and after comparison."""
    db.rollback()
    return db.execute(text("SELECT * FROM api_tokens ORDER BY id")).all()


def _user_tokens(db, user_id):
    db.rollback()
    return db.execute(text(
        "SELECT id, user_id, name, token_hash, scopes, created_at, expires_at, revoked_at, "
        "last_used_at FROM api_tokens WHERE user_id = :u ORDER BY id"), {"u": user_id}).all()


def _outputs(*done):
    return "\n".join(d.stdout + "\n" + d.stderr for d in done)


def _no_credentials(text_, *values):
    assert not TOKEN_SHAPE.search(text_), "a token-shaped value was printed"
    assert not JWT_SHAPE.search(text_), "a JWT was printed"
    for value in values:
        assert value not in text_
        assert tokens.hash_token(value) not in text_


# AC11 ------------------------------------------------------------------------------------------


def test_issue_defaults_to_90_days_and_refuses_over_365(sw_people, sw_db, tmp_path):
    user = sw_people("Cmd", "Days")
    done = issue(user["email"], tmp_path / "default.txt")
    assert done.returncode == 0, done.stderr
    (row,) = _user_tokens(sw_db, user["id"])
    assert abs((row.expires_at - row.created_at) - timedelta(days=90)) < timedelta(minutes=1)
    assert f"expires={row.expires_at.strftime('%Y-%m-%dT%H:%M:%SZ')}" in done.stdout

    done = issue(user["email"], tmp_path / "max.txt", days=365)
    assert done.returncode == 0, done.stderr
    row = _user_tokens(sw_db, user["id"])[-1]
    assert abs((row.expires_at - row.created_at) - timedelta(days=365)) < timedelta(minutes=1)
    done = issue(user["email"], tmp_path / "one.txt", days=1)
    assert done.returncode == 0, done.stderr

    before = rows(sw_db)
    for days in ("366", "0", "-1", "1.5", "abc", "", "1e2", " 30"):
        out = tmp_path / f"refused-{abs(hash(days))}.txt"
        done = issue(user["email"], out, days=days)
        assert done.returncode != 0, days
        assert not out.exists(), days
    assert rows(sw_db) == before


def test_issue_refuses_unknown_user_and_existing_out_file(sw_people, sw_db, tmp_path):
    user = sw_people("Cmd", "Refusals")
    before = rows(sw_db)
    out = tmp_path / "unknown.txt"
    done = issue("nobody-" + user["email"], out)
    assert done.returncode != 0
    assert "no user" in done.stderr
    assert not out.exists()
    assert rows(sw_db) == before

    existing = tmp_path / "existing.txt"
    existing.write_text("keep me")
    os.chmod(existing, 0o644)
    done = issue(user["email"], existing)
    assert done.returncode != 0
    assert "already exists" in done.stderr
    assert existing.read_text() == "keep me"
    assert stat.S_IMODE(existing.stat().st_mode) == 0o644
    assert rows(sw_db) == before


@pytest.mark.parametrize("umask", [0o022, 0o000, 0o277], ids=["umask-022", "umask-000", "umask-277"])
def test_issue_writes_a_600_file_and_prints_no_token(sw_people, sw_db, tmp_path, umask):
    user = sw_people("Cmd", "File")
    out = tmp_path / "token.txt"
    done = issue(user["email"], out, umask=umask)
    assert done.returncode == 0, done.stderr
    assert stat.S_IMODE(out.stat().st_mode) == 0o600
    value = out.read_text()
    assert TOKEN_SHAPE.fullmatch(value)
    _no_credentials(_outputs(done), value)


def test_issue_creates_a_token_for_the_selected_user_and_scopes(sw_people, sw_db, tmp_path):
    other = sw_people("Cmd", "Other")
    user = sw_people("Cmd", "Chosen")
    for scopes in ("read", "read,write"):
        record = tmp_path / f"random-{scopes}.jsonl"
        out = tmp_path / f"token-{scopes}.txt"
        done = issue(user["email"].upper(), out, name=f"  Phone {scopes} ", scopes=scopes,
                     fault="record-random", record=record)
        assert done.returncode == 0, done.stderr
        value = out.read_text()
        calls = [json.loads(line) for line in record.read_text().splitlines()]
        assert [c["n"] for c in calls] == [32]
        raw = bytes.fromhex(calls[0]["hex"])
        assert value == "tt_" + base64.urlsafe_b64encode(raw).rstrip(b"=").decode()
        assert len(base64.urlsafe_b64decode(value[3:] + "=")) == 32

        row = _user_tokens(sw_db, user["id"])[-1]
        assert row.token_hash == tokens.hash_token(value)
        assert (row.user_id, row.name, row.scopes) == (user["id"], f"Phone {scopes}", scopes)
        assert done.stdout.splitlines() == [
            f"issued: id={row.id} name='Phone {scopes}' scopes={scopes} "
            f"expires={row.expires_at.strftime('%Y-%m-%dT%H:%M:%SZ')}"]
        assert done.stderr == ""
    assert _user_tokens(sw_db, other["id"]) == []
    assert len(_user_tokens(sw_db, user["id"])) == 2


def test_issue_refuses_invalid_scopes(sw_people, sw_db, tmp_path):
    user = sw_people("Cmd", "Scopes")
    before = rows(sw_db)
    for scopes in ("write", "read,read", "write,read", "", "READ", "read, write", "admin"):
        out = tmp_path / f"scopes-{len(scopes)}-{abs(hash(scopes))}.txt"
        done = issue(user["email"], out, scopes=scopes)
        assert done.returncode != 0, scopes
        assert not out.exists(), scopes
    out = tmp_path / "no-scopes.txt"
    done = run("issue", *_target(), "--user-email", user["email"], "--name", "x", "--out", str(out))
    assert done.returncode != 0
    assert not out.exists()
    assert rows(sw_db) == before


@pytest.mark.parametrize("fault", ["write", "commit"])
def test_issue_cleans_up_after_file_write_or_database_failure(sw_people, sw_db, tmp_path, fault):
    user = sw_people("Cmd", "Faults")
    before = rows(sw_db)
    out = tmp_path / "token.txt"
    done = issue(user["email"], out, fault=fault)
    assert done.returncode == 1, done.stderr
    assert "no token was issued" in done.stderr
    assert not out.exists()
    assert list(tmp_path.iterdir()) == []
    assert rows(sw_db) == before
    _no_credentials(_outputs(done))


def test_issue_reports_success_when_the_database_fails_after_the_commit(sw_people, sw_db, tmp_path):
    user = sw_people("Cmd", "AfterCommit")
    out = tmp_path / "token.txt"
    done = issue(user["email"], out, fault="after-commit")
    assert done.returncode == 0, done.stderr
    (row,) = _user_tokens(sw_db, user["id"])
    assert done.stdout.startswith(f"issued: id={row.id} name=")
    assert "not issued" not in done.stdout + done.stderr
    assert tokens.hash_token(out.read_text()) == row.token_hash
    _no_credentials(_outputs(done), out.read_text())


def test_list_prints_no_value_or_hash(sw_people, sw_db, tmp_path):
    user = sw_people("Cmd", "List")
    values = []
    for i in range(2):
        out = tmp_path / f"t{i}.txt"
        assert issue(user["email"], out, name=f"t{i}").returncode == 0
        values.append(out.read_text())
    done = run("list", *_target())
    assert done.returncode == 0, done.stderr
    filtered = run("list", *_target(), "--user-email", user["email"])
    assert filtered.returncode == 0, filtered.stderr
    _no_credentials(_outputs(done, filtered), *values)
    for row in _user_tokens(sw_db, user["id"]):
        assert row.token_hash not in done.stdout


def test_list_shows_metadata_and_filters_by_user_email(sw_people, sw_db, tmp_path):
    from app.core.time import utc_now

    a = sw_people("Cmd", "ListA")
    b = sw_people("Cmd", "ListB")
    assert issue(a["email"], tmp_path / "a.txt", name="Laptop", scopes="read,write").returncode == 0
    assert issue(b["email"], tmp_path / "b.txt", name="Phone").returncode == 0
    (a_row,) = _user_tokens(sw_db, a["id"])
    (b_row,) = _user_tokens(sw_db, b["id"])
    used = utc_now().replace(microsecond=0)
    sw_db.execute(text("UPDATE api_tokens SET last_used_at = :t, revoked_at = :t WHERE id = :i"),
                  {"t": used, "i": a_row.id})
    sw_db.commit()

    def iso(value):
        return value.strftime("%Y-%m-%dT%H:%M:%SZ")

    a_line = (f"id={a_row.id} user={a['email']} name='Laptop' scopes=read,write "
              f"created={iso(a_row.created_at)} expires={iso(a_row.expires_at)} "
              f"last_used={iso(used)} revoked={iso(used)}")
    b_line = (f"id={b_row.id} user={b['email']} name='Phone' scopes=read "
              f"created={iso(b_row.created_at)} expires={iso(b_row.expires_at)} "
              f"last_used=- revoked=-")
    everything = run("list", *_target())
    assert everything.returncode == 0, everything.stderr
    assert a_line in everything.stdout.splitlines()
    assert b_line in everything.stdout.splitlines()

    only_a = run("list", *_target(), "--user-email", a["email"].upper())
    assert only_a.returncode == 0, only_a.stderr
    assert only_a.stdout.splitlines() == [a_line]
    nobody = run("list", *_target(), "--user-email", "nobody-" + a["email"])
    assert nobody.stdout.splitlines() == ["no tokens"]


def test_revoked_token_gets_401(sw_people, sw_db, tmp_path, mcp_client, mcp_on):
    user = sw_people("Cmd", "Revoke")
    for name in ("kept", "chosen", "also kept"):
        assert issue(user["email"], tmp_path / f"{name}.txt", name=name).returncode == 0
    values = {name: (tmp_path / f"{name}.txt").read_text() for name in ("kept", "chosen", "also kept")}
    for value in values.values():
        assert initialize(mcp_client, headers=bearer(value)).status_code == 200
    before = {r.id: r for r in _user_tokens(sw_db, user["id"])}
    chosen = next(r for r in before.values() if r.name == "chosen")
    everyone_before = [r for r in rows(sw_db) if r.id != chosen.id]

    done = run("revoke", *_target(), "--id", str(chosen.id))
    assert done.returncode == 0, done.stderr
    assert done.stdout.startswith(f"revoked: id={chosen.id} ")
    after = {r.id: r for r in _user_tokens(sw_db, user["id"])}
    assert after[chosen.id].revoked_at is not None
    assert {**after[chosen.id]._asdict(), "revoked_at": None} == before[chosen.id]._asdict()
    assert [r for r in rows(sw_db) if r.id != chosen.id] == everyone_before

    refused = initialize(mcp_client, headers=bearer(values["chosen"]))
    assert refused.status_code == 401
    assert refused.headers["www-authenticate"] == "Bearer"
    for name in ("kept", "also kept"):
        assert initialize(mcp_client, headers=bearer(values[name])).status_code == 200

    again = run("revoke", *_target(), "--id", str(chosen.id))
    assert again.returncode == 0
    assert again.stdout.startswith(f"already revoked: id={chosen.id} ")
    assert _user_tokens(sw_db, user["id"])[1] == after[chosen.id]
    _no_credentials(_outputs(done, again), *values.values())


def test_revoke_refuses_unknown_id(sw_people, sw_db, tmp_path):
    user = sw_people("Cmd", "Unknown")
    assert issue(user["email"], tmp_path / "t.txt").returncode == 0
    before = rows(sw_db)
    missing = sw_db.execute(text("SELECT COALESCE(MAX(id), 0) + 1000 FROM api_tokens")).scalar()
    sw_db.rollback()
    done = run("revoke", *_target(), "--id", str(missing))
    assert done.returncode == 1
    assert f"no token with id {missing}" in done.stderr
    assert rows(sw_db) == before


class Listener:
    """A local TCP port that only records whether anything connected to it."""

    def __init__(self):
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.sock.bind(("127.0.0.1", 0))
        self.sock.listen(8)
        self.sock.setblocking(False)
        self.port = self.sock.getsockname()[1]

    def connections(self) -> int:
        count = 0
        while True:
            try:
                conn, _ = self.sock.accept()
            except BlockingIOError:
                return count
            conn.close()
            count += 1


@pytest.fixture
def listener():
    lis = Listener()
    try:
        yield lis
    finally:
        lis.sock.close()


def test_commands_refuse_missing_or_mismatched_database_target(sw_people, sw_db, tmp_path, listener):
    user = sw_people("Cmd", "Target")
    assert issue(user["email"], tmp_path / "existing-token.txt").returncode == 0
    (token_row,) = _user_tokens(sw_db, user["id"])
    before = rows(sw_db)
    trap_url = f"postgresql://trap_user:trap_pw@127.0.0.1:{listener.port}/trapdb"
    trap = ["--expect-host", "127.0.0.1", "--expect-db", "trapdb"]
    no_db_url = f"postgresql://trap_user:trap_pw@127.0.0.1:{listener.port}"

    def subcommand(name, out):
        if name == "issue":
            return ["issue", "--user-email", user["email"], "--name", "n", "--scopes", "read",
                    "--out", str(out)]
        if name == "list":
            return ["list"]
        return ["revoke", "--id", str(token_row.id)]

    for name in ("issue", "list", "revoke"):
        out = tmp_path / f"{name}-out.txt"
        cases = {
            "missing --expect-host": (subcommand(name, out) + ["--expect-db", "trapdb"], trap_url),
            "missing --expect-db": (subcommand(name, out) + ["--expect-host", "127.0.0.1"], trap_url),
            "missing both": (subcommand(name, out), trap_url),
            "mismatched host": (subcommand(name, out) + ["--expect-host", "localhost", "--expect-db", "trapdb"],
                                trap_url),
            "mismatched db": (subcommand(name, out) + ["--expect-host", "127.0.0.1", "--expect-db", "otherdb"],
                              trap_url),
            "blank --expect-db, no database in the URL": (
                subcommand(name, out) + ["--expect-host", "127.0.0.1", "--expect-db", ""], no_db_url),
            "whitespace --expect-db, no database in the URL": (
                subcommand(name, out) + ["--expect-host", "127.0.0.1", "--expect-db", " "], no_db_url),
            "blank --expect-host": (subcommand(name, out) + ["--expect-host", "", "--expect-db", "trapdb"],
                                    trap_url),
            "whitespace --expect-host": (subcommand(name, out) + ["--expect-host", " ", "--expect-db", "trapdb"],
                                         trap_url),
            "no database in the URL": (subcommand(name, out) + trap, no_db_url),
        }
        for case, (args, url) in cases.items():
            # a connection attempt to the listener would hang, so bound it
            done = run(*args, env=_clean_env(DATABASE_URL=url, PGCONNECT_TIMEOUT="3"))
            assert done.returncode == 2, (name, case, done.returncode, done.stderr)
            assert not out.exists(), (name, case)
            assert listener.connections() == 0, (name, case)

        # DATABASE_URL only in a local .env, never in the environment: still refused
        workdir = tmp_path / f"dotenv-{name}"
        workdir.mkdir()
        (workdir / ".env").write_text(f"DATABASE_URL={trap_url}\n")
        env = _clean_env()
        env.pop("DATABASE_URL", None)
        done = run(*subcommand(name, out), *trap, env=env, cwd=workdir)
        assert done.returncode == 2, (name, done.stderr)
        assert "DATABASE_URL is not set" in done.stderr
        assert not out.exists()
        assert sorted(p.name for p in workdir.iterdir()) == [".env"]
        assert listener.connections() == 0, name
    assert rows(sw_db) == before


# AC8 -------------------------------------------------------------------------------------------


def test_commands_keep_credentials_out_of_stdout_and_stderr(sw_people, sw_db, tmp_path):
    user = sw_people("Cmd", "Secrets")
    outs = [tmp_path / "a.txt", tmp_path / "b.txt"]
    runs = [issue(user["email"], outs[0]), issue(user["email"], outs[1], scopes="read,write")]
    values = [o.read_text() for o in outs]
    first_id = _user_tokens(sw_db, user["id"])[0].id
    runs += [
        run("list", *_target()),
        run("list", *_target(), "--user-email", user["email"]),
        run("revoke", *_target(), "--id", str(first_id)),
        run("revoke", *_target(), "--id", str(first_id)),            # already revoked
        run("revoke", *_target(), "--id", "999999999"),               # refused: unknown id
        issue(user["email"], outs[0]),                                # refused: --out exists
        issue("nobody-" + user["email"], tmp_path / "c.txt"),         # refused: unknown user
        issue(user["email"], tmp_path / "d.txt", scopes="write"),     # refused: scopes
        issue(user["email"], tmp_path / "e.txt", days=400),           # refused: days
        issue(user["email"], tmp_path / "f.txt", fault="write"),      # failed write
        issue(user["email"], tmp_path / "g.txt", fault="commit"),     # failed commit
        run("list", "--expect-host", "elsewhere", "--expect-db", "x"),  # refused target
        # parser refusals: a made-up token pasted in the wrong place is not echoed
        run("revoke", *_target(), "--id", MADE_UP),
        run("list", *_target(), MADE_UP),
        issue(user["email"], tmp_path / "h.txt", scopes=MADE_UP),
        run("list", f"--expect={MADE_UP}", "--expect-db", "x"),        # an ambiguous abbreviation
        run("list", f"--expect-host={MADE_UP}"),                        # --expect-db missing
        run("list", *_target(), f"--nope={MADE_UP}"),                   # an unknown option
    ]
    assert [r.returncode for r in runs] == [0, 0, 0, 0, 0, 0, 1, 2, 1, 2, 2, 1, 1, 2, 2, 2, 2, 2, 2, 2]
    assert "required: --expect-db" in runs[-2].stderr
    assert "--id" in runs[-6].stderr and "invalid arguments" in runs[-5].stderr
    _no_credentials(_outputs(*runs), *values, MADE_UP)
