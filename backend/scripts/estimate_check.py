#!/usr/bin/env python3
"""How accurate the spending estimate has been for one person (STU-981). Read-only.

    DATABASE_URL=... python backend/scripts/estimate_check.py --user-id ID

The URL is read from the environment only, and the process moves into an empty temporary
directory before any app module is imported, so no ``.env`` is ever read. Before any
engine is made the URL passes the cutover check's rules and names a database. It prints
percentages and counts of months, and of an error only its type; stderr is discarded.
Exit codes: 0 it ran, whatever it found; 2 refused or failed. The rules are in
``app/estimate_check.py``.

Because the URL follows the cutover check's rules, it must be a direct or session
connection (port 5432): the transaction pooler's port, 6543, is refused.
"""

import argparse
import logging
import os
import sys
import warnings


class _Parser(argparse.ArgumentParser):
    def error(self, message):  # argparse's own message repeats the argument
        raise argparse.ArgumentError(None, "bad arguments")


def _bootstrap_module():
    backend = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
    if backend not in sys.path:
        sys.path.insert(0, backend)
    from app.cutover_check import bootstrap

    return bootstrap


def main(argv=None) -> int:
    bootstrap = _bootstrap_module()
    parser = _Parser(description="Read-only accuracy check of the spending estimate")
    parser.add_argument("--user-id", type=int, required=True)
    try:
        args = parser.parse_args(argv)
        bootstrap.hermetic()
        from sqlalchemy.engine.url import make_url

        url = os.environ.get("DATABASE_URL")
        named = make_url(url) if url else None
        # There is no --expect-host here: the URL itself says what is expected.
        bootstrap.validate_url(url, named and named.host, named and (named.database or ""),
                               os.environ)
        if not named.database:
            raise bootstrap.BootstrapError("DATABASE_URL must name a database")
        # Only now: the app's settings read the environment, never a .env.
        from app import estimate_check

        with estimate_check.readonly_session(url) as db:
            lines = estimate_check.report(db, args.user_id)
    except bootstrap.BootstrapError as exc:  # fixed text, never a part of the URL
        print(f"refused: {exc}")
        return 2
    except Exception as exc:  # its message may carry anything: the type only
        print(f"error: {bootstrap.error_class(exc)}")
        return 2
    print("\n".join(lines))
    return 0


if __name__ == "__main__":
    # A warning or a driver's log line could carry a value. libpq writes to the file
    # descriptor itself (a password file's path, say), past anything Python can filter.
    os.dup2(os.open(os.devnull, os.O_WRONLY), 2)
    warnings.simplefilter("ignore")
    logging.disable(logging.CRITICAL)
    sys.exit(main())
