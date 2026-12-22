"""Describe a reply in OpenAPI without rebuilding it (STU-967).

The big replies are dicts built by the services. Their models here are for the
OpenAPI file only: a route names one in ``responses`` (no ``response_model``),
and a field of a response model uses ``Described``, so nothing validates,
reorders, converts or fills in a value on the way out.
"""
from typing import Any, Optional

from pydantic import Field, TypeAdapter


def _no_default(schema: dict) -> None:
    schema.pop("default", None)


def absent() -> Any:
    """A key some rows do not carry; when present it holds the annotated type,
    so it is not nullable unless the annotation says ``Nullable``."""
    return Field(None, json_schema_extra=_no_default)


# Plain ``Optional``: ``app.core.openapi_nulls`` writes every nullable value in the
# form Apple's Swift generator reads (STU-968), and keeps a shared shape's name.
Nullable = Optional


class Described:
    """``Annotated[Dict[str, Any], Described(model)]``: serialised as the dict it
    is, shown in OpenAPI as ``model`` (a model or a union of models)."""

    def __init__(self, shape: Any):
        self.shape = shape

    def __get_pydantic_json_schema__(self, core_schema, handler):
        return handler(TypeAdapter(self.shape).core_schema)
