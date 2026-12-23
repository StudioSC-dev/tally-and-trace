"""The saved settings of the spending estimate (``/forecast/estimate-settings``, STU-980)."""
from datetime import date as Day
from typing import List, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt

from app.schemas.described import Nullable, absent

Mode = Literal["on", "off", "default"]
Choice = Literal["keep", "leave_out"]


class EstimateSettingsUpdate(BaseModel):
    """What is sent changes, the rest stays as saved. Neither may be null."""
    model_config = ConfigDict(extra="forbid")

    mode: Mode = absent()
    adjust: StrictInt = Field(None, ge=-30, le=30, json_schema_extra=lambda s: s.pop("default"))


class EstimateEntryChoiceUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    choice: Choice


class LeftOutCategory(BaseModel):
    category_id: int
    name: str


class ChosenEntry(BaseModel):
    """A transaction chosen by hand, as the caller's own view of it shows it.
    ``account_id`` is null on an account they aren't shown, ``account_name`` then a neutral
    label. ``category_id`` is only ever their own."""
    transaction_id: int
    choice: Choice
    date: Day
    amount: float
    currency: str
    description: Nullable[str]
    account_id: Nullable[int]
    account_name: Nullable[str]
    category_id: Nullable[int]
    category: Nullable[str]


class EstimateSettings(BaseModel):
    """The caller's own settings. ``default`` counts a currency's estimate only once it
    has three full months. A stored choice for a transaction they can no longer read, or
    a category that is no longer an active expense one, isn't listed."""
    mode: Mode
    adjust: int
    categories_left_out: List[LeftOutCategory]  # by name
    entries: List[ChosenEntry]  # oldest first
