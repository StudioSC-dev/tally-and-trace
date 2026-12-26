"""Idempotent creates (STU-604): ``Idempotency-Key`` on every create the save outbox sends.

A client that does not know whether a create arrived (a timeout, a dropped
connection, a reload) repeats it with the same ``Idempotency-Key`` (a UUID). The
repeat must not make a second record, and must get the answer the first one got.

How it works (one dependency, ``idempotency``, and one call, ``finish``):

- No header: nothing here runs; the route behaves as it always did.
- The dependency takes the key by inserting its row (``INSERT .. ON CONFLICT DO
  NOTHING`` on the ``(user_id, key)`` primary key) in the request's own
  transaction, before the handler does anything. Two requests with the same key
  at once: the second waits on that row until the first commits or rolls back,
  then either replays the first's stored answer or, if the first failed, takes the
  key itself. So exactly one of them creates.
- ``finish`` stores the success response on that row and commits, so the key row
  and the create are one transaction: a crash leaves both or neither.
- A request that fails (any non-2xx, or a crash) rolls back, row included, so the
  same key can be retried.
- A key already answered replays the stored status, body and headers byte for byte
  (``IdempotentReplay``, answered by the handler ``install`` registers) without
  running the handler. The same key on another route, or with another body, is a
  422. Keys are per user.
- The daily job deletes rows older than ``RETENTION`` (``purge_expired``).
- ``idempotency_deferred`` is the same dependency for a route that checks access
  before it replays (STU-829): a stored answer comes back as ``Idempotency.replay``,
  no key held, for the handler to return once its check passes.
- ``finish`` also stores the route's replay metadata (``meta``) in the same update
  as the answer (STU-832): what a replay rechecks access against, independently of
  the stored body. A stored row without it (``replay_meta`` null) is a legacy-format
  record, written before the metadata existed; ``Idempotency.legacy`` says which a
  replay is, and ``Idempotency.stored`` holds the stored body.

``OUTBOX_ENDPOINTS`` lists every route the frontend's save outbox (PERF-10) sends
with a key, and the loan payments; a test fails when one of them lacks the ``idempotency`` dependency.

Edits and deletes (STU-965, ``KEYED_CHANGES``) take a key too, by the same row and the
same rules, with these differences:

- A key must come with ``expected_updated_at`` (``require_version``), so once the key is
  gone the version check (core/stale_copy.py) still refuses the repeat.
- ``idempotency_change`` also matches a delete's version, which is in its address.
- The first reply is the route's own. ``finish_change`` stores only a ``ChangeOutcome``,
  which is what a repeat gets: no amount, name or account, so nothing stored can show a
  caller more than they may see by then.
"""
import hashlib
import json
import uuid
from datetime import datetime, timedelta
from typing import Any, Literal, Mapping, Optional, Sequence

from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response
from pydantic import BaseModel, TypeAdapter
from pydantic_core.core_schema import union_schema
from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.core.auth import get_current_active_user
from app.core.database import get_db
from app.models.idempotency_key import IdempotencyKey
from app.models.user import User

RETENTION = timedelta(days=7)
# The replay metadata's format: every record ``finish`` stores carries it (STU-832).
REPLAY_FORMAT = 1
# A route that cannot recheck a legacy-format record refuses it with this (409): the
# client resends as a new request with a new key.
LEGACY_KEY_MESSAGE = "Request key format is no longer supported; resend with a new key"

# (method, route path under /api/v1, as declared). The outbox's create paths, the Due card's
# record action, and the loan payments (STU-982). The outbox sends its edits and deletes
# without a key, so they are not here.
OUTBOX_ENDPOINTS: tuple[tuple[str, str], ...] = (
    ("POST", "/transactions/"),
    ("POST", "/transactions/repeating"),
    ("POST", "/transactions/{transaction_id}/repeat"),
    ("POST", "/cards/{account_id}/payments"),
    ("POST", "/cards/{account_id}/statements/reconcile"),
    ("POST", "/cards/{account_id}/closing-day"),
    ("POST", "/cards/{account_id}/statements/{close_date}/dates"),
    ("POST", "/accounts/{account_id}/statements/reconcile"),
    ("POST", "/accounts/{account_id}/loan-payment"),
    ("POST", "/accounts/{account_id}/loan-prepayment"),
    ("POST", "/budget-entries/"),
    ("POST", "/budget-entries/{entry_id}/materialize"),
    ("POST", "/budget-entries/{entry_id}/materialize-due"),
    ("POST", "/budget-entries/{entry_id}/materialize/undo"),  # STU-1020
)
# The edits and deletes that take a key (STU-965): a repeat gets a ``ChangeOutcome``.
KEYED_CHANGES: tuple[tuple[str, str], ...] = (
    ("PUT", "/transactions/{transaction_id}"),
    ("DELETE", "/transactions/{transaction_id}"),
)
VERSION_FIELD = "expected_updated_at"
VERSION_NEEDED_MESSAGE = f"An Idempotency-Key on an edit or delete needs {VERSION_FIELD}"


class ChangeOutcome(BaseModel):
    """What a repeated edit or delete is told (STU-965), and all that is stored of it.

    ``updated_at`` is the version the edit saved, or the deleted row's last one (null
    when it was never edited)."""
    outcome: Literal["saved", "deleted"]
    id: int
    updated_at: Optional[datetime]


class OrOutcome:
    """``Annotated[Reply, OrOutcome()]``: the route's own reply, shown in OpenAPI as that or
    a ``ChangeOutcome``. Only the description: it validates and serialises as ``Reply``."""

    def __get_pydantic_json_schema__(self, core_schema, handler):
        # As a union's member it is named in the components; given alone it is written inline.
        outcome = handler(union_schema([TypeAdapter(ChangeOutcome).core_schema]))
        return {"oneOf": [handler(core_schema), outcome]}


class IdempotentReplay(Exception):
    """Raised by the dependency to answer with a stored response, handler unrun."""

    def __init__(self, response: Response):
        self.response = response


class Idempotency:
    """What the dependency hands a handler: the key it holds, or none; from
    ``idempotency_deferred``, the stored answer to replay instead (``replay``), with
    its stored body (``stored``) and replay metadata (``replay_meta``, None for a
    legacy-format record)."""

    def __init__(self, user_id: Optional[int] = None, key: Optional[uuid.UUID] = None,
                 replay: Optional[Response] = None, stored: Any = None,
                 replay_meta: Optional[dict] = None):
        self.user_id = user_id
        self.key = key
        self.replay = replay
        self.stored = stored
        self.replay_meta = replay_meta

    @property
    def active(self) -> bool:
        return self.key is not None

    @property
    def legacy(self) -> bool:
        """Whether the answer to replay is a legacy-format record (no replay metadata)."""
        return self.replay is not None and self.replay_meta is None


class _Stored:
    """A stored answer, as ``_take`` reads it."""

    def __init__(self, status_code: int, payload: Any, headers: Optional[Mapping[str, str]],
                 meta: Optional[dict]):
        self.status_code = status_code
        self.payload = payload
        self.headers = headers
        self.meta = meta

    def response(self) -> Response:
        return _response(self.status_code, self.payload, self.headers)


def _canonical(body: bytes) -> str:
    """The body as canonical JSON (parsed, keys sorted, no whitespace); the raw text when it
    is not JSON (the route will refuse it)."""
    if not body:
        return ""
    try:
        return json.dumps(json.loads(body), sort_keys=True, separators=(",", ":"))
    except ValueError:
        return body.decode("utf-8", "replace")


def request_hash(body: bytes, versions: Sequence[str] = ()) -> str:
    """The request's content: its body, and the versions its address names, if any (as
    sent). Without one it is the body's hash alone, as every stored create has it."""
    content = _canonical(body)
    if versions:
        content = json.dumps([content, list(versions)])
    return hashlib.sha256(content.encode()).hexdigest()


def _encode(payload: Any) -> bytes:
    """The one serialisation of a stored response, first answer and replay alike."""
    return json.dumps(payload, sort_keys=True, separators=(",", ":"),
                      ensure_ascii=False).encode()


def _response(status_code: int, payload: Any, headers: Optional[Mapping[str, str]]) -> Response:
    return Response(content=_encode(payload), status_code=status_code,
                    headers=dict(headers or {}), media_type="application/json")


async def _raw_body(request: Request) -> bytes:
    return await request.body()


def _take(request: Request, body: bytes, db: Session, current_user: User,
          idempotency_key: Optional[str], versions: Sequence[str] = ()) -> Idempotency | _Stored:
    """The held key (or none), or the stored answer the key already has. ``versions`` are
    those in the request's address, part of what a repeat must match."""
    if idempotency_key is None:
        return Idempotency()
    try:
        key = uuid.UUID(idempotency_key)
    except ValueError:
        raise HTTPException(status_code=422, detail="Idempotency-Key must be a UUID")
    route = f"{request.method} {request.url.path}"
    digest = request_hash(body, versions)
    taken = db.execute(
        pg_insert(IdempotencyKey)
        .values(user_id=current_user.id, key=key, route=route, request_hash=digest)
        .on_conflict_do_nothing(index_elements=["user_id", "key"])
        .returning(IdempotencyKey.key)
    ).first()
    if taken is not None:
        return Idempotency(current_user.id, key)
    # Someone has it, and has committed by now (the insert waited): read it afresh.
    row = db.execute(
        select(IdempotencyKey.route, IdempotencyKey.request_hash, IdempotencyKey.status_code,
               IdempotencyKey.response_json, IdempotencyKey.response_headers,
               IdempotencyKey.replay_meta)
        .where(IdempotencyKey.user_id == current_user.id, IdempotencyKey.key == key)
    ).first()
    if row is None:  # purged between the two statements: take it as new
        return _take(request, body, db, current_user, idempotency_key, versions)
    if row.route != route or row.request_hash != digest:
        raise HTTPException(
            status_code=422,
            detail="This Idempotency-Key was already used for a different request")
    if row.status_code is None:  # never stored by a finished create: not a replayable answer
        raise HTTPException(status_code=409, detail="This request is still being processed")
    return _Stored(row.status_code, row.response_json, row.response_headers, row.replay_meta)


def idempotency(
    request: Request,
    body: bytes = Depends(_raw_body),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    idempotency_key: Optional[str] = Header(
        None, alias="Idempotency-Key",
        description="A UUID the client makes once per save and repeats on every retry."),
) -> Idempotency:
    """Take the request's idempotency key, or replay the answer it already has."""
    taken = _take(request, body, db, current_user, idempotency_key)
    if isinstance(taken, _Stored):
        raise IdempotentReplay(taken.response())
    return taken


def idempotency_deferred(
    request: Request,
    body: bytes = Depends(_raw_body),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    idempotency_key: Optional[str] = Header(
        None, alias="Idempotency-Key",
        description="A UUID the client makes once per save and repeats on every retry."),
) -> Idempotency:
    """``idempotency``, but a stored answer is handed over as ``replay`` (no key held)
    for the handler to return after its access check (STU-829), with its stored body
    and replay metadata (STU-832)."""
    return _deferred(_take(request, body, db, current_user, idempotency_key))


def idempotency_change(
    request: Request,
    body: bytes = Depends(_raw_body),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    idempotency_key: Optional[str] = Header(
        None, alias="Idempotency-Key",
        description="A UUID the client makes once per edit or delete and repeats on every "
                    "retry. Needs expected_updated_at (422 without it). A repeat changes "
                    "nothing and gets only outcome (saved or deleted), id and updated_at."),
) -> Idempotency:
    """``idempotency_deferred`` for an edit or delete (STU-965): a delete's version, which
    is in its address, is matched with the body (an edit's is in the body already). The
    handler calls ``require_version`` first."""
    versions = request.query_params.getlist(VERSION_FIELD) if request.method == "DELETE" else ()
    return _deferred(_take(request, body, db, current_user, idempotency_key, versions))


def _deferred(taken: Idempotency | _Stored) -> Idempotency:
    if isinstance(taken, _Stored):
        return Idempotency(replay=taken.response(), stored=taken.payload,
                           replay_meta=taken.meta)
    return taken


def require_version(idem: Any, sent: bool) -> None:
    """422 when an edit or delete holds a key but ``sent`` no version (null is one).
    Call it before reading the row, so the refusal says nothing about it."""
    if isinstance(idem, Idempotency) and idem.active and not sent:
        raise HTTPException(status_code=422, detail=VERSION_NEEDED_MESSAGE)


def finish(
    idem: Any,
    db: Session,
    payload: Any,
    *,
    model: Any,
    status_code: int = 200,
    headers: Optional[Mapping[str, str]] = None,
    response: Optional[Response] = None,
    meta: Optional[Mapping[str, Any]] = None,
) -> Any:
    """Commit the create, storing its answer when the request holds a key.

    Call it where the handler used to ``db.commit()``, with the response built from the
    flushed (uncommitted) rows: the stored answer is committed with them. ``model`` is the
    route's response model. Without a key (or called directly, ``idem`` not a held key) it
    only commits and returns ``payload`` for FastAPI to serialise, setting ``status_code``
    and ``headers`` on ``response`` when one is given; with one it returns the response itself.
    ``meta`` is the route's replay metadata (JSON), stored in the same update as the
    answer under ``REPLAY_FORMAT`` (STU-832).
    """
    if not isinstance(idem, Idempotency) or not idem.active:
        db.commit()
        if response is not None:
            response.status_code = status_code
            response.headers.update(headers or {})
        return payload
    adapter = TypeAdapter(model)
    stored = adapter.dump_python(adapter.validate_python(payload), mode="json", by_alias=True)
    stored = json.loads(_encode(stored))  # what the column will hold, so both answers match
    _commit_answer(idem, db, stored, status_code=status_code, headers=headers, meta=meta)
    return _response(status_code, stored, headers)


def finish_change(idem: Any, db: Session, outcome: ChangeOutcome) -> None:
    """Commit an edit or delete (STU-965), storing only ``outcome`` when the request holds
    a key. Call it where the handler used to ``db.commit()``; the handler then sends its
    own reply, the same with a key as without one."""
    if not isinstance(idem, Idempotency) or not idem.active:
        db.commit()
        return
    _commit_answer(idem, db, outcome.model_dump(mode="json"))


def _commit_answer(idem: Idempotency, db: Session, stored: Any, *, status_code: int = 200,
                   headers: Optional[Mapping[str, str]] = None,
                   meta: Optional[Mapping[str, Any]] = None) -> None:
    """Store the answer on the key's row and commit it with the change it answers for."""
    result = db.execute(
        update(IdempotencyKey)
        .where(IdempotencyKey.user_id == idem.user_id, IdempotencyKey.key == idem.key,
               IdempotencyKey.status_code.is_(None))
        .values(status_code=status_code, response_json=stored,
                response_headers=dict(headers) if headers else None,
                replay_meta={"format": REPLAY_FORMAT, **(meta or {})})
    )
    if result.rowcount != 1:
        # The handler rolled the key's row away: committing would leave an unguarded change.
        db.rollback()
        raise HTTPException(status_code=500, detail="Could not store the idempotency key")
    db.commit()


def purge_expired(db: Session, now_cutoff=None) -> int:
    """Delete rows older than ``RETENTION``; the count. Commits."""
    cutoff = now_cutoff or (func.now() - RETENTION)
    count = db.execute(delete(IdempotencyKey).where(IdempotencyKey.created_at < cutoff)).rowcount
    db.commit()
    return count


def install(app: FastAPI) -> None:
    """Register the replay answer on the app."""
    @app.exception_handler(IdempotentReplay)
    async def _replay(_request: Request, exc: IdempotentReplay) -> Response:
        return exc.response
