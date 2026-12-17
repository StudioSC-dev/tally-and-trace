#!/usr/bin/env python3
"""Issue, list and revoke API tokens for the MCP connector at /mcp (STU-198).

    DATABASE_URL=... python backend/scripts/api_tokens.py issue --expect-host HOST --expect-db NAME \\
        --user-email EMAIL --name NAME --scopes read|read,write [--days N] --out PATH
    DATABASE_URL=... python backend/scripts/api_tokens.py list --expect-host HOST --expect-db NAME \\
        [--user-email EMAIL]
    DATABASE_URL=... python backend/scripts/api_tokens.py revoke --expect-host HOST --expect-db NAME --id ID

``issue`` writes the token to ``--out``, a new file (it must not exist) created with
mode 600, and prints only the token's id, name, scopes and expiry. ``--days`` is a whole
number from 1 to 365 (default 90). Only the SHA-256 hash is stored. ``list`` prints each
token's id, user, name, scopes, created, expires, last used and revoked; ``revoke`` sets
``revoked_at``. No subcommand ever prints a token value or hash.

The URL is read from the environment only; before any app module is imported the
process moves into an empty temporary directory, so no ``.env`` is ever read, and
``DATABASE_URL`` must name exactly ``--expect-host`` and ``--expect-db`` (the cutover
check's rules, ``app/cutover_check/bootstrap.py``), as ``set_settlement.py`` does.
Exit codes: 0 done, 1 refused or failed after connecting (nothing written), 2 refused
before connecting.
"""

import argparse
import os
import re
import sys

DEFAULT_DAYS = 90
MAX_DAYS = 365
SCOPE_SETS = ("read", "read,write")
NAME_MAX = 100


class Refused(Exception):
    """Refused before connecting (exit 2)."""


class Failed(Exception):
    """Refused or failed after connecting; nothing was written (exit 1)."""


class _Parser(argparse.ArgumentParser):
    """argparse, except that a refusal never echoes an argument's value (a token pasted
    into the wrong place). Only messages built from this parser's own option names pass;
    every other refusal is one fixed line. No abbreviations: ``--expect=<value>`` is not
    read as a prefix of ``--expect-host`` or ``--expect-db``."""

    REQUIRED = "the following arguments are required: "

    def __init__(self, *args, **kwargs):
        kwargs["allow_abbrev"] = False
        super().__init__(*args, **kwargs)

    def error(self, message):
        names = set()
        for action in self._actions:
            names.update({"/".join(action.option_strings), action.dest, str(action.metavar)})
        name = message[len("argument "):].split(":", 1)[0] if message.startswith("argument ") else None
        if name in names:
            message = f"argument {name}: missing or invalid value"
        elif not (message.startswith(self.REQUIRED)
                  and set(message[len(self.REQUIRED):].split(", ")) <= names):
            message = "invalid arguments"
        self.print_usage(sys.stderr)
        self.exit(2, f"{self.prog}: error: {message}\n")


def _bootstrap_module():
    backend = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
    if backend not in sys.path:
        sys.path.insert(0, backend)
    from app.cutover_check import bootstrap

    return bootstrap


def _parser() -> argparse.ArgumentParser:
    target = _Parser(add_help=False)
    target.add_argument("--expect-host", required=True)
    target.add_argument("--expect-db", required=True)
    parser = _Parser(description="Issue, list and revoke MCP API tokens")
    sub = parser.add_subparsers(dest="command", required=True)
    issue = sub.add_parser("issue", parents=[target], help="issue a token to a new file")
    issue.add_argument("--user-email", required=True)
    issue.add_argument("--name", required=True)
    issue.add_argument("--scopes", required=True, help="read or read,write")
    issue.add_argument("--days", default=str(DEFAULT_DAYS),
                       help=f"whole days until it expires, 1 to {MAX_DAYS} (default {DEFAULT_DAYS})")
    issue.add_argument("--out", required=True, help="a new file to write the token to (mode 600)")
    listing = sub.add_parser("list", parents=[target], help="list tokens (never a value or hash)")
    listing.add_argument("--user-email")
    revoke = sub.add_parser("revoke", parents=[target], help="revoke one token")
    revoke.add_argument("--id", required=True, type=int)
    return parser


def _issue_inputs(args) -> None:
    """Checks that need no database. Raises ``Refused``."""
    if not re.fullmatch(r"[0-9]+", args.days) or not 1 <= int(args.days) <= MAX_DAYS:
        raise Refused(f"--days must be a whole number from 1 to {MAX_DAYS}")
    if args.scopes not in SCOPE_SETS:
        raise Refused("--scopes must be read or read,write")
    name = args.name.strip()
    if not name or len(name) > NAME_MAX:
        raise Refused(f"--name must be 1 to {NAME_MAX} characters")
    args.name = name
    if os.path.lexists(args.out):
        raise Refused("--out already exists; name a new file")


def _when(value) -> str:
    if value is None:
        return "-"
    from datetime import timezone

    return value.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _write_value(fd: int, value: str) -> None:
    data = value.encode("ascii")
    while data:
        data = data[os.write(fd, data):]


def _write_out(path: str, value: str) -> None:
    """Create ``path`` (it must not exist) at mode 600 and write ``value``. On any
    failure the file is removed."""
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_NOFOLLOW", 0), 0o600)
    try:
        try:
            os.fchmod(fd, 0o600)
            _write_value(fd, value)
            os.fsync(fd)
        finally:
            os.close(fd)
    except BaseException:
        _remove(path)
        raise


def _remove(path: str) -> None:
    try:
        os.unlink(path)
    except FileNotFoundError:
        pass


def _issue(db, args) -> str:
    from datetime import timedelta

    from sqlalchemy import func, select

    from app.core.time import utc_now
    from app.mcp_server import tokens
    from app.models.api_token import ApiToken
    from app.models.user import User

    user_id = db.execute(select(User.id).where(func.lower(User.email) == args.user_email.strip().lower())).scalar()
    if user_id is None:
        raise Failed("no user with that email")
    now = utc_now()
    value = tokens.new_token_value()
    row = ApiToken(user_id=user_id, name=args.name, token_hash=tokens.hash_token(value),
                   scopes=args.scopes, expires_at=now + timedelta(days=int(args.days)))
    db.add(row)
    db.flush()
    # built now: the commit expires the row, and nothing may read the database after it
    issued = f"issued: id={row.id} name={row.name!r} scopes={row.scopes} expires={_when(row.expires_at)}"
    try:
        _write_out(args.out, value)
    except Exception as exc:
        db.rollback()
        raise Failed(f"could not write --out ({type(exc).__name__}); no token was issued") from None
    try:
        db.commit()
    except Exception as exc:
        _remove(args.out)
        db.rollback()
        raise Failed(f"could not save the token ({_error_class(exc)}); no token was issued") from None
    return issued


def _list(db, args) -> list:
    from sqlalchemy import func, select

    from app.models.api_token import ApiToken
    from app.models.user import User

    query = select(ApiToken.id, User.email, ApiToken.name, ApiToken.scopes, ApiToken.created_at,
                   ApiToken.expires_at, ApiToken.last_used_at, ApiToken.revoked_at).join(
        User, User.id == ApiToken.user_id).order_by(ApiToken.id)
    if args.user_email:
        query = query.where(func.lower(User.email) == args.user_email.strip().lower())
    lines = [
        f"id={r.id} user={r.email} name={r.name!r} scopes={r.scopes} created={_when(r.created_at)} "
        f"expires={_when(r.expires_at)} last_used={_when(r.last_used_at)} revoked={_when(r.revoked_at)}"
        for r in db.execute(query)
    ]
    db.rollback()
    return lines or ["no tokens"]


def _revoke(db, args) -> str:
    from sqlalchemy import select, update

    from app.core.time import utc_now
    from app.models.api_token import ApiToken

    now = utc_now()
    changed = db.execute(update(ApiToken).where(ApiToken.id == args.id, ApiToken.revoked_at.is_(None))
                         .values(revoked_at=now)).rowcount
    if changed != 1:
        db.rollback()
        revoked_at = db.execute(select(ApiToken.revoked_at).where(ApiToken.id == args.id)).first()
        db.rollback()
        if revoked_at is None:
            raise Failed(f"no token with id {args.id}")
        return f"already revoked: id={args.id} revoked={_when(revoked_at[0])}"
    db.commit()
    return f"revoked: id={args.id} revoked={_when(now)}"


def _error_class(exc: BaseException) -> str:
    orig = getattr(exc, "orig", None)
    return type(orig).__name__ if orig is not None else type(exc).__name__


def main(argv=None) -> int:
    args = _parser().parse_args(argv)
    if args.command == "issue":
        args.out = os.path.abspath(args.out)  # before the move into an empty directory

    bootstrap = _bootstrap_module()
    try:
        bootstrap.hermetic()
        for option, value in (("--expect-host", args.expect_host), ("--expect-db", args.expect_db)):
            if not value.strip():
                raise Refused(f"{option} is blank")
        url = bootstrap.validate_url(os.environ.get("DATABASE_URL"), args.expect_host,
                                     args.expect_db, os.environ)
        if not (url.database or "").strip():
            raise Refused("DATABASE_URL names no database")
        if args.command == "issue":
            _issue_inputs(args)
    except (bootstrap.BootstrapError, Refused) as exc:
        print(f"refused: {exc}", file=sys.stderr)
        return 2
    except Exception as exc:  # e.g. a filesystem error: its message may carry a path
        print(f"refused: {bootstrap.error_class(exc)}", file=sys.stderr)
        return 2

    # Only now: the rest of the app (settings read the environment, never a .env).
    try:
        from sqlalchemy import text
        from sqlalchemy.orm import Session

        from app.core.database import make_engine
    except Exception as exc:
        print(f"refused: {bootstrap.error_class(exc)}", file=sys.stderr)
        return 2

    engine = make_engine(url)
    try:
        with Session(engine) as db:
            if db.execute(text("SELECT current_database()")).scalar() != args.expect_db:
                print(f"refused: connected database is not --expect-db '{args.expect_db}'", file=sys.stderr)
                return 2
            db.rollback()
            if args.command == "issue":
                lines = [_issue(db, args)]
            elif args.command == "list":
                lines = _list(db, args)
            else:
                lines = [_revoke(db, args)]
    except Failed as exc:
        print(f"refused: {exc}", file=sys.stderr)
        return 1
    except Exception as exc:  # driver errors may carry the DSN: class name only
        print(f"error: {_error_class(exc)}", file=sys.stderr)
        return 1
    finally:
        engine.dispose()
    for line in lines:
        print(line)
    return 0


if __name__ == "__main__":
    sys.exit(main())
