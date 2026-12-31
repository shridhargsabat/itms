import json
import re
import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Annotated, Any

from fastapi import Depends, Request
from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, ValidationError
from starlette.formparsers import MultiPartException, MultiPartParser
from starlette.responses import Response

from itms.errors import AppError, Rejection

DEFAULT_BODY_LIMIT = 2 * 1024 * 1024  # axum default

# ---- out ----


def rfc3339(dt: datetime) -> str:
    """chrono's serde form: UTC, 'Z', and 0, 3 or 6 fractional digits."""
    dt = dt.astimezone(UTC)
    base, us = dt.strftime("%Y-%m-%dT%H:%M:%S"), dt.microsecond
    if us == 0:
        return base + "Z"
    return base + (f".{us // 1000:03d}Z" if us % 1000 == 0 else f".{us:06d}Z")


def _default(o: Any) -> Any:
    if isinstance(o, uuid.UUID):
        return str(o)
    if isinstance(o, datetime):  # before date: datetime subclasses it
        return rfc3339(o)
    if isinstance(o, date):
        return o.isoformat()
    if isinstance(o, Decimal):
        return float(o)
    raise TypeError(f"not JSON serialisable: {type(o)}")


def dumps(o: Any) -> str:
    return json.dumps(o, ensure_ascii=False, separators=(",", ":"), default=_default, allow_nan=False)


class JsonOut(Response):
    media_type = "application/json"

    def render(self, content: Any) -> bytes:
        return dumps(content).encode()


def project(model: type[BaseModel], row: dict) -> dict:
    """Row -> response in struct shape. A missing column without a default raises, as sqlx does."""
    out = {}
    for name, f in model.model_fields.items():
        if name in row:
            out[f.serialization_alias or name] = row[name]
        elif f.is_required():
            raise KeyError(f"{model.__name__}.{name} not selected")
        else:
            out[f.serialization_alias or name] = f.get_default(call_default_factory=True)
    return out


# ---- in ----


class In(BaseModel):
    model_config = ConfigDict(strict=True, extra="ignore", allow_inf_nan=False)

    def given(self, name: str) -> bool:
        """serde double_option: True for an explicit null, False when absent."""
        return name in self.model_fields_set


def _blank_to_none(v: Any) -> Any:
    return (v.strip() or None) if isinstance(v, str) else v


_INT = re.compile(r"[+-]?[0-9]+")


def parse_i64(raw: str) -> int | None:
    """Rust str::parse::<i64>. Python int() also accepts ' 5' and '1_000'."""
    if not _INT.fullmatch(raw):
        return None
    n = int(raw)
    return n if -(2**63) <= n < 2**63 else None


def _q_int(v: str) -> int:
    n = parse_i64(v)
    if n is None:
        raise ValueError("invalid digit found in string")
    return n


def _q_bool(v: str) -> bool:
    if v not in ("true", "false"):
        raise ValueError("expected true or false")
    return v == "true"


I32 = Annotated[int, Field(ge=-(2**31), le=2**31 - 1)]
I64 = Annotated[int, Field(ge=-(2**63), le=2**63 - 1)]
BlankUuid = Annotated[uuid.UUID | None, BeforeValidator(_blank_to_none)]
QInt = Annotated[int, BeforeValidator(_q_int)]
QBool = Annotated[bool, BeforeValidator(_q_bool)]


async def read_body(request: Request, limit: int = DEFAULT_BODY_LIMIT) -> bytes:
    buf = bytearray()
    async for chunk in request.stream():
        buf += chunk
        if len(buf) > limit:
            raise Rejection(413, "Failed to buffer the request body: length limit exceeded")
    return bytes(buf)


def raw_body(limit: int = DEFAULT_BODY_LIMIT):
    async def dep(request: Request) -> bytes:
        return await read_body(request, limit)

    return Depends(dep)


def json_body(model: type[In]):
    async def dep(request: Request):
        ct = request.headers.get("content-type", "").split(";")[0].strip().lower()
        if ct != "application/json" and not (ct.startswith("application/") and ct.endswith("+json")):
            raise Rejection(415, "Expected request with `Content-Type: application/json`")
        raw = await read_body(request)
        try:
            return model.model_validate_json(raw)
        except ValidationError as e:
            if any(x["type"] == "json_invalid" for x in e.errors(include_url=False)):
                raise Rejection(400, "Failed to parse the request body as JSON") from None
            raise Rejection(422, "Failed to deserialize the JSON body into the target type") from None

    return Depends(dep)


def query(model: type[BaseModel]):
    async def dep(request: Request):
        try:
            return model.model_validate(dict(request.query_params))
        except ValidationError:
            raise Rejection(400, "Failed to deserialize query string") from None

    return Depends(dep)


_UUID = re.compile(r"[0-9a-fA-F]{32}|[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")


def _parse_uuid(raw: str) -> uuid.UUID | None:
    if raw.startswith("urn:uuid:"):
        raw = raw[9:]
    elif raw.startswith("{") and raw.endswith("}"):
        raw = raw[1:-1]
    return uuid.UUID(raw) if _UUID.fullmatch(raw) else None


def uuid_path(name: str):
    """Use where Rust has UuidPath: 422 envelope."""

    async def dep(request: Request) -> uuid.UUID:
        v = _parse_uuid(request.path_params[name])
        if v is None:
            raise AppError(422, "invalid id in path")
        return v

    return Depends(dep)


def plain_uuid_path(name: str):
    """Use where Rust has plain Path<Uuid>: 400 text/plain."""

    async def dep(request: Request) -> uuid.UUID:
        v = _parse_uuid(request.path_params[name])
        if v is None:
            raise Rejection(400, f"Invalid URL: Cannot parse `{name}`")
        return v

    return Depends(dep)


@dataclass(frozen=True)
class Upload:
    filename: str | None
    content_type: str | None
    data: bytes


def multipart_file(limit: int, over: Exception, field: str = "file"):
    async def dep(request: Request) -> Upload | None:
        if not request.headers.get("content-type", "").lower().startswith("multipart/form-data"):
            raise Rejection(400, "Invalid `boundary` for `multipart/form-data` request")
        seen = 0

        async def capped():
            nonlocal seen
            async for chunk in request.stream():
                seen += len(chunk)
                if seen > limit:
                    raise over
                yield chunk

        try:
            form = await MultiPartParser(request.headers, capped()).parse()
        except MultiPartException as e:
            raise AppError(400, f"multipart error: {e.message}") from None
        out = None
        for key, v in form.multi_items():  # last one wins, as in Rust
            if key == field:
                out = (
                    Upload(None, None, v.encode())
                    if isinstance(v, str)
                    else Upload(v.filename, v.content_type, await v.read())
                )
        await form.close()
        return out

    return Depends(dep)
