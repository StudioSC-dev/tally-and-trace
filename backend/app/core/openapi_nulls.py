"""Write "may be null" in the OpenAPI file so that Apple's Swift generator reads it (STU-968).

Pydantic writes an optional value as ``anyOf: [X, {type: null}]``. The generator skips
whatever is written that way: the property, parameter or field is missing from its code.
Only the published document changes here; validation and serialisation never read it.

* a value with a ``type`` gets ``type: [X, "null"]`` (and ``null`` in its ``enum``);
* a choice of shapes stays ``anyOf``, each of them able to be null;
* a named shape (``$ref``) used only where it may be null becomes nullable itself, and
  keeps its name; one used both ways gets one nullable twin, ``<name>OrNull``, so the
  client has one type for all of its nullable uses.
"""
from typing import Any

from fastapi import FastAPI

_REF = "#/components/schemas/"
_NULL = {"type": "null"}


def _options(node: dict):
    """The options without null of an ``anyOf`` with null, else None."""
    options = node.get("anyOf")
    if isinstance(options, list) and _NULL in options:
        return [o for o in options if o != _NULL]
    return None


def _plain_refs(node: Any, found: set) -> None:
    """The names referenced anywhere but as an option beside null."""
    if isinstance(node, dict):
        options = _options(node)
        if options is not None:
            for option in options:
                _plain_refs({k: v for k, v in option.items() if k != "$ref"}, found)
            _plain_refs({k: v for k, v in node.items() if k != "anyOf"}, found)
            return
        ref = node.get("$ref")
        if isinstance(ref, str) and ref.startswith(_REF):
            found.add(ref[len(_REF):])
        for value in node.values():
            _plain_refs(value, found)
    elif isinstance(node, list):
        for value in node:
            _plain_refs(value, found)


def readable_nulls(document: dict) -> dict:
    """``document`` with every union with null rewritten. The argument is left as it was."""
    plain: set = set()
    _plain_refs(document, plain)
    twins: dict = {}  # name -> twin's name
    in_place: set = set()

    def nullable(schema: dict) -> dict:
        if "$ref" in schema:
            name = schema["$ref"][len(_REF):]
            if name not in plain:
                in_place.add(name)
                return schema
            twins[name] = f"{name}OrNull"
            return {**schema, "$ref": _REF + twins[name]}
        if "type" in schema:
            types = schema["type"] if isinstance(schema["type"], list) else [schema["type"]]
            out = {**schema, "type": types if "null" in types else [*types, "null"]}
            if "const" in out:
                out["enum"] = [out.pop("const")]
            if "enum" in out and None not in out["enum"]:
                out["enum"] = [*out["enum"], None]
            return out
        if "anyOf" in schema:
            return {**schema, "anyOf": [nullable(o) for o in schema["anyOf"]]}
        if not set(schema) - {"title", "description"}:
            return schema  # any value, null included
        raise ValueError(f"no way to write this schema as nullable: {schema}")

    def rewrite(node: Any) -> Any:
        if isinstance(node, list):
            return [rewrite(v) for v in node]
        if not isinstance(node, dict):
            return node
        node = {k: rewrite(v) for k, v in node.items()}
        options = _options(node)
        if options is None:
            return node
        rest = {k: v for k, v in node.items() if k != "anyOf"}
        if len(options) == 1:
            return {**nullable(options[0]), **rest}
        return {**rest, "anyOf": [nullable(o) for o in options]}

    out = rewrite(document)
    schemas = out.get("components", {}).get("schemas", {})
    # A nullable shape may itself name shapes that now need the same.
    made: set = set()
    while True:
        todo = sorted((in_place | set(twins)) - made)
        if not todo:
            return out
        for name in todo:
            made.add(name)
            if name in twins:
                assert twins[name] not in schemas, f"{twins[name]} is already a schema"
                schemas[twins[name]] = nullable(schemas[name])
            else:
                schemas[name] = nullable(schemas[name])


def install(app: FastAPI) -> None:
    """Publish ``app``'s OpenAPI document through ``readable_nulls``."""
    generate = app.openapi

    def openapi() -> dict:
        if not app.openapi_schema:
            app.openapi_schema = readable_nulls(generate())
        return app.openapi_schema

    app.openapi = openapi
