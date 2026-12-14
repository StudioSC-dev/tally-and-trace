from datetime import date, datetime
from typing import List, Literal, Optional

from pydantic import AliasChoices, BaseModel, Field, field_validator

HEX_COLOR = r"^#[0-9A-Fa-f]{6}$"

# STU-903: a tag's kind, and the archive choice stored on a temporary tag.
TagKind = Literal["long_lived", "temporary"]
ArchiveState = Optional[Literal["archived", "kept"]]


def _clean_name(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    value = value.strip()
    if not value:
        raise ValueError("name cannot be blank")
    return value


class TagCreate(BaseModel):
    """A new tag. Only a temporary tag has dates; the date rules answer 400."""
    name: str = Field(..., min_length=1, max_length=50)
    color: Optional[str] = Field(None, pattern=HEX_COLOR)
    kind: TagKind = "long_lived"
    starts_on: Optional[date] = None
    ends_on: Optional[date] = None

    @field_validator("name")
    @classmethod
    def _name_not_blank(cls, v):
        return _clean_name(v)


class TagUpdate(BaseModel):
    """Rename, recolour or change a tag's kind and dates. Omit a field to leave it
    unchanged; null clears a date. The resulting date pair is checked (400)."""
    name: Optional[str] = Field(None, min_length=1, max_length=50)
    color: Optional[str] = Field(None, pattern=HEX_COLOR)
    kind: Optional[TagKind] = None
    starts_on: Optional[date] = None
    ends_on: Optional[date] = None

    @field_validator("name")
    @classmethod
    def _name_not_null(cls, v):
        if v is None:
            raise ValueError("name cannot be null")
        return _clean_name(v)

    @field_validator("kind")
    @classmethod
    def _kind_not_null(cls, v):
        if v is None:
            raise ValueError("kind cannot be null")
        return v


class TagSummary(BaseModel):
    """A tag as it appears on a record: only the caller's own tags are listed."""
    id: int
    name: str
    color: Optional[str] = None
    is_system: bool
    # Computed for the request's Manila day (``services/tag_archive.annotate_tags``).
    archived: bool

    class Config:
        from_attributes = True


class TagResponse(TagSummary):
    created_at: datetime
    kind: TagKind
    starts_on: Optional[date] = None
    ends_on: Optional[date] = None
    archive_state: ArchiveState = None
    # The Manila day it was archived; null while active.
    archived_on: Optional[date] = None


# Tag fields shared by the records that carry tags (accounts, transactions and
# recurring entries). On create, ``tag_ids`` are the caller's own tags to put
# on the record. On update, an omitted ``tag_ids`` leaves the caller's tags as
# they are and a list replaces them (``[]`` removes them); null is refused.
MAX_TAGS = 50


def tag_ids_create_field():
    return Field(default_factory=list, max_length=MAX_TAGS,
                 description="The caller's own tag ids to put on the record")


def tag_ids_update_field():
    return Field(None, max_length=MAX_TAGS,
                 description="Replaces the caller's tags on the record; omit to keep them")


def tag_ids_not_null(value):
    if value is None:
        raise ValueError("tag_ids cannot be null; omit it to leave the tags unchanged")
    return value


def tags_response_field():
    """The record's explicit tags the caller may see (their own), as ``tags``."""
    return Field(default_factory=list,
                 validation_alias=AliasChoices("visible_tags", "tags"))


TagIds = List[int]
TagSummaries = List[TagSummary]
