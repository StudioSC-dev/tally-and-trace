"""One person's saved settings of the spending estimate (STU-980): the mode and the
adjustment, the categories left out and the entries chosen by hand.

Every read and write here is for ``user`` alone. A stored choice that no longer fits
(a transaction they can't read any more, a category that is inactive or not an expense
one) is neither listed nor used, and stays stored. Nothing here commits.
"""
from typing import Dict, List, NamedTuple, Set

from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.access import household_grants, readable_criterion, viewable_account_ids
from app.core.redaction import LIMITED, redactor_for
from app.core.time import manila_day
from app.models.category import Category, CategoryKind
from app.models.estimate_settings import (
    EstimateEntryChoice, EstimateLeftOutCategory, EstimateSetting,
)
from app.models.transaction import Transaction, TransactionType

DEFAULT_MODE = "default"
KEEP, LEAVE_OUT = "keep", "leave_out"


class SavedChoices(NamedTuple):
    """What the estimate reads. ``keep`` and ``leave_out`` are transaction ids, readable
    or not: the estimate only meets those the caller reads."""
    mode: str
    adjust: int
    keep: Set[int]
    leave_out: Set[int]
    leave_out_categories: Set[int]


def _setting(db: Session, user) -> tuple:
    """``(mode, adjust)``, the defaults when never saved."""
    found = db.query(EstimateSetting.mode, EstimateSetting.adjust).filter(
        EstimateSetting.user_id == user.id).first()
    return (DEFAULT_MODE, 0) if found is None else tuple(found)


def _categories(db: Session, user) -> List[tuple]:
    """``(id, name)`` of the left-out categories that still fit, by name."""
    return db.query(Category.id, Category.name).join(
        EstimateLeftOutCategory, EstimateLeftOutCategory.category_id == Category.id).filter(
        EstimateLeftOutCategory.user_id == user.id, Category.user_id == user.id,
        Category.is_active.is_(True), Category.kind == CategoryKind.EXPENSE,
    ).order_by(Category.name, Category.id).all()


def _choices(db: Session, user) -> Dict[int, str]:
    return dict(db.query(EstimateEntryChoice.transaction_id, EstimateEntryChoice.choice).filter(
        EstimateEntryChoice.user_id == user.id).all())


def saved_choices(db: Session, user) -> SavedChoices:
    """Three reads, however much is saved."""
    mode, adjust = _setting(db, user)
    categories = {category_id for category_id, _ in _categories(db, user)}
    choices = _choices(db, user)
    return SavedChoices(
        mode, adjust, {i for i, choice in choices.items() if choice == KEEP},
        {i for i, choice in choices.items() if choice == LEAVE_OUT}, categories)


def _entries(db: Session, user, choices: Dict[int, str]) -> List[dict]:
    """The chosen transactions the caller reads, each from their own view of it."""
    if not choices:
        return []
    found = db.query(Transaction).filter(
        Transaction.id.in_(list(choices)),
        readable_criterion(Transaction, user, viewable_account_ids(db, user),
                           household_grants(db, user)),
    ).all()
    redactor = redactor_for(db, user)
    out = []
    for record, view in zip(found, redactor.transactions(found)):
        if view["view"] == LIMITED:
            when, description = view["date"], view["display_description"]
            account, category_id = view["account"], None
            category = view["category_name"]
        else:
            when, description = view["transaction_date"], view["description"]
            source = (view["transfer_from_account_id"]
                      if view["transaction_type"] == TransactionType.TRANSFER else None)
            account = redactor.account_ref(source or view["account_id"])
            category_id = view.get("category_id")
            category = redactor.category_name(record)
        out.append({
            "transaction_id": record.id, "choice": choices[record.id], "date": manila_day(when),
            "amount": float(view["amount"]), "currency": view["currency"],
            "description": description,
            "account_id": account["id"] if account else None,
            "account_name": account["name"] if account else None,
            "category_id": category_id, "category": category,
        })
    return sorted(out, key=lambda e: (e["date"], e["transaction_id"]))


def settings_reply(db: Session, user) -> dict:
    mode, adjust = _setting(db, user)
    return {
        "mode": mode, "adjust": adjust,
        "categories_left_out": [{"category_id": category_id, "name": name}
                                for category_id, name in _categories(db, user)],
        "entries": _entries(db, user, _choices(db, user)),
    }


# --- Writes: one statement each, so two requests at once leave one row -------------------


def save_setting(db: Session, user, changes: dict) -> None:
    """Save the sent ``mode`` and ``adjust``; nothing sent, nothing written."""
    if not changes:
        return
    db.execute(insert(EstimateSetting).values(user_id=user.id, **changes).on_conflict_do_update(
        index_elements=["user_id"], set_=changes))


def leave_out_category(db: Session, user, category_id: int) -> None:
    db.execute(insert(EstimateLeftOutCategory).values(
        user_id=user.id, category_id=category_id).on_conflict_do_nothing())


def restore_category(db: Session, user, category_id: int) -> None:
    db.query(EstimateLeftOutCategory).filter_by(
        user_id=user.id, category_id=category_id).delete(synchronize_session=False)


def choose(db: Session, user, transaction_id: int, choice: str) -> None:
    """One choice an entry: the new one replaces the other."""
    db.execute(insert(EstimateEntryChoice).values(
        user_id=user.id, transaction_id=transaction_id, choice=choice,
    ).on_conflict_do_update(index_elements=["user_id", "transaction_id"],
                            set_={"choice": choice}))


def clear_choice(db: Session, user, transaction_id: int) -> None:
    db.query(EstimateEntryChoice).filter_by(
        user_id=user.id, transaction_id=transaction_id).delete(synchronize_session=False)


def reset(db: Session, user) -> None:
    """Clear the adjustment and the left-out categories; the mode and the chosen entries
    stay."""
    db.query(EstimateSetting).filter_by(user_id=user.id).update(
        {"adjust": 0}, synchronize_session=False)
    db.query(EstimateLeftOutCategory).filter_by(
        user_id=user.id).delete(synchronize_session=False)
