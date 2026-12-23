"""Projection views. Each takes ``?tag=`` (``app/core/tags.py``).

With a tag, the projection is built as usual and only the events whose source
carries the tag effectively are kept: a transaction or recurring entry by its
own tags plus its owner's tags on the accounts it is booked on, a card
statement or loan due by the card's or loan's own tags. The scope is the same
(the same accounts and opening balances), so the per-account closings are
today's balances moved by the tagged events alone. A tag the caller can't use
gives the result of a tag with no records, as an unknown id does.

Every projection is split by account currency (STU-236): the scalars are the
user's default currency, ``by_currency`` carries one row per currency (default
first), full listed rows carry their ``currency`` and, when estimated at a
stored rate, the estimate labels, and ``currencies`` and ``fx`` describe the
response. ``/upcoming`` has no totals, so no ``by_currency``.
"""
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy.orm import Session

from app.core.auth import get_current_active_user
from app.core.context import RequestContext, request_context
from app.core.database import get_db
from app.core.tags import TAG_FILTER_HELP, filter_tag_id
from app.models.user import User
from app.schemas.forecast import ForecastTimeline
from app.services import forecast as forecast_svc
from app.services.fx import FxRates, get_fx
from app.services.spending_forecast import timeline_with_estimate

router = APIRouter()


@router.get("/cashflow")
def get_cashflow(
    months: int = Query(6, ge=1, le=24, description="Number of months to project"),
    ctx: RequestContext = Depends(request_context),
    tag: Optional[int] = Query(None, description=TAG_FILTER_HELP),
):
    """
    Forward-looking cash-flow projection.
    Returns per-period breakdown: income, expenses, unposted debits, net, running balance.
    """
    result = forecast_svc.cashflow_by_currency(
        ctx,
        months=months,
        tag_id=filter_tag_id(ctx.db, ctx.user, tag),
    )
    return {"periods": result["periods"], "months": months,
            "currencies": result["currencies"], "fx": result["fx"]}


@router.get("/upcoming")
def get_upcoming(
    days: int = Query(30, ge=1, le=365, description="Look-ahead window in days"),
    ctx: RequestContext = Depends(request_context),
    tag: Optional[int] = Query(None, description=TAG_FILTER_HELP),
):
    """
    Chronological list of upcoming bills/income from BudgetEntry.next_occurrence
    + unposted transactions within the next N days.
    """
    result = forecast_svc.upcoming_by_currency(
        ctx,
        days=days,
        tag_id=filter_tag_id(ctx.db, ctx.user, tag),
    )
    return {"items": result["items"], "days": days, "currencies": result["currencies"],
            "fx": result["fx"]}


@router.get("/timeline", responses={200: {"model": ForecastTimeline}})
def get_timeline(
    request: Request,
    days: int = Query(60, ge=1, le=365, description="Look-ahead window in days"),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_active_user),
    tag: Optional[int] = Query(None, description=TAG_FILTER_HELP),
    fx: FxRates = Depends(get_fx),
    account_id: Optional[int] = Query(
        None, ge=1,
        description="Project one cash account alone (a main account): an active "
                    "projection-cash account you hold a direct role on, else 404 / 400."),
    horizon: Optional[forecast_svc.Horizon] = Query(
        None,
        description="A named period instead of days (422 with both). 30d, 60d and 90d are "
                    "those days; 6m runs through the date six months on and eoy through 31 "
                    "December, and window_end is then that last day."),
    estimate: bool = Query(
        False,
        description="Also estimate the everyday spending that isn't planned yet, from past "
                    "months, and what it leaves of each balance. Needs horizon, else 422."),
    adjust: int = Query(
        0, ge=-30, le=30,
        description="Change the estimated spending by this percentage; its likely range "
                    "keeps its width. Read with estimate only."),
):
    """
    Dated running-balance timeline (pre-due-date solvency).

    Unlike /cashflow (which nets whole months), this walks every income/payable in
    date order and reports the running balance after each, the trough (lowest point
    + date), and any shortfall — i.e. whether bills due before payday can be covered
    with funds on hand. Available cash excludes credit-card balances.

    With ``account_id`` the walk is that account's own balance and cash legs, in
    its currency; ``account`` echoes the scope (null when pooled). The server
    never applies the user's main account on its own: the client sends it.

    With ``horizon`` the reply also says whether the period ends today and how it is
    grouped, and each ``by_currency`` row its groups, each day's closing balance and
    the facts behind its first shortfall.

    With ``estimate`` as well the reply has ``estimate``: the spending expected on top of
    what is planned, and each day's balance less it with a low and a high one. The
    planned figures stay as they are.
    """
    if horizon is not None and "days" in request.query_params:
        raise HTTPException(status_code=422, detail="Send horizon or days, not both.")
    if estimate and horizon is None:
        raise HTTPException(status_code=422, detail="Send horizon with estimate.")
    if account_id is not None:
        forecast_svc.require_main_account(db, current_user, account_id)
    if estimate:
        return timeline_with_estimate(
            db, current_user, horizon=horizon, adjust=adjust,
            tag_id=filter_tag_id(db, current_user, tag), fx=fx, account_id=account_id)
    return forecast_svc.timeline_by_currency(
        db=db,
        user_id=current_user.id,
        days=days,
        tag_id=filter_tag_id(db, current_user, tag),
        fx=fx,
        account_id=account_id,
        horizon=horizon,
    )


@router.get("/disposable")
def get_disposable(
    ctx: RequestContext = Depends(request_context),
    tag: Optional[int] = Query(None, description=TAG_FILTER_HELP),
):
    """
    Monthly net disposable income =
    total recurring monthly income − total recurring monthly expenses
    (each cadence is normalized to a monthly equivalent), plus money moved in
    minus money moved out across currencies, per currency.
    """
    return forecast_svc.disposable_by_currency(
        ctx,
        tag_id=filter_tag_id(ctx.db, ctx.user, tag),
    )
