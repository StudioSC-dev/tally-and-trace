"""Describe a reply in OpenAPI without rebuilding it (STU-967).

The big replies are dicts built by the services. Their models here are for the
OpenAPI file only: a route names one in ``responses`` (no ``response_model``),
and a field of a response model uses ``Described``, so nothing validates,
reorders, converts or fills in a value on the way out.
"""
from typing import Annotated, Any, Optional

from pydantic import Field, TypeAdapter


def _no_default(schema: dict) -> None:
    schema.pop("default", None)


def absent() -> Any:
    """A key some rows do not carry; when present it holds the annotated type,
    so it is not nullable unless the annotation says ``Nullable``."""
    return Field(None, json_schema_extra=_no_default)


class _NullableSchema:
    def __get_pydantic_json_schema__(self, core_schema, handler):
        schema = handler(core_schema)
        inner = next(o for o in schema["anyOf"] if o != {"type": "null"})
        if "$ref" in inner:
            inner = handler.resolve_ref_schema(inner)
        rest = {k: v for k, v in schema.items() if k != "anyOf"}
        out = {**inner, **rest, "type": [inner["type"], "null"]}
        if "enum" in out:
            out["enum"] = [*out["enum"], None]
        return out


class Nullable:
    """``Nullable[X]`` is ``Optional[X]`` shown as ``type: [..., "null"]``.
    Apple's Swift generator drops a property written ``anyOf: [X, null]``, which
    is how Pydantic writes ``Optional``; it reads this form as an optional."""

    def __class_getitem__(cls, item: Any):
        return Annotated[Optional[item], _NullableSchema()]


class Described:
    """``Annotated[Dict[str, Any], Described(model)]``: serialised as the dict it
    is, shown in OpenAPI as ``model`` (a model or a union of models)."""

    def __init__(self, shape: Any):
        self.shape = shape

    def __get_pydantic_json_schema__(self, core_schema, handler):
        return handler(TypeAdapter(self.shape).core_schema)
