from datetime import UTC, datetime, timedelta, timezone

import pytest
from fastapi import Depends, FastAPI, Request
from fastapi.testclient import TestClient
from pydantic import BaseModel

from itms.app import finalize_routes
from itms.errors import AppError, install
from itms.wire import (
    I32,
    BlankUuid,
    In,
    JsonOut,
    QInt,
    json_body,
    multipart_file,
    parse_i64,
    plain_uuid_path,
    query,
    rfc3339,
    uuid_path,
)

J = {"content-type": "application/json"}


class Body(In):
    name: str
    n: I32 | None = None
    link: BlankUuid = None


class Q(BaseModel):
    limit: QInt | None = None


def gate(request: Request):
    if "authorization" not in request.headers:
        raise AppError(401, "authentication required")


@pytest.fixture
def c():
    app = FastAPI(openapi_url=None, redirect_slashes=False)
    deps = [Depends(gate)]

    @app.get("/x/{id}", dependencies=deps)
    def one(id=plain_uuid_path("id")):  # noqa: B008 - FastAPI Depends-in-default pattern
        return JsonOut({"id": id})

    @app.get("/x/alerts", dependencies=deps)
    def alerts():
        return JsonOut([])

    @app.get("/x", dependencies=deps)
    def lst(q: Q = query(Q)):  # noqa: B008 - FastAPI Depends-in-default pattern
        return JsonOut(q.model_dump())

    @app.post("/x", dependencies=deps)
    def create(body: Body = json_body(Body)):  # noqa: B008 - FastAPI Depends-in-default pattern
        return JsonOut({"given": sorted(body.model_fields_set)}, 201)

    @app.patch("/x/{id}", dependencies=deps)
    def patch(id=uuid_path("id"), body: Body = json_body(Body)):  # noqa: B008 - FastAPI Depends-in-default pattern
        return JsonOut({})

    @app.post("/up")
    def up(f=multipart_file(400, AppError(413, "file exceeds 10 MB limit"))):  # noqa: B008
        return JsonOut({"n": f.filename, "len": len(f.data)})

    install(app)
    finalize_routes(app)
    return TestClient(app, headers={"authorization": "Bearer t"})


def test_auth_runs_before_body_parsing(c):
    r = TestClient(c.app).post("/x", content=b"{", headers=J)
    assert (r.status_code, r.json()) == (401, {"error": "authentication required"})


def test_static_route_beats_param_registered_earlier(c):
    assert c.get("/x/alerts").json() == []


def test_two_kinds_of_bad_path_id(c):
    r = c.get("/x/nope")
    assert r.status_code == 400 and r.headers["content-type"].startswith("text/plain")
    r = c.patch("/x/nope", content=b"{", headers=J)
    assert (r.status_code, r.json()) == (422, {"error": "invalid id in path"})


@pytest.mark.parametrize("raw,status", [
    (b"{", 400), (b"{}", 422), (b'{"name":null}', 422), (b'{"name":"a","n":"5"}', 422),
    (b'{"name":"a","n":5.0}', 422), (b'{"name":"a","n":2147483648}', 422),
    (b'{"name":"a","link":"zz"}', 422), (b'{"name":"a","link":"","zzz":1}', 201),
])
def test_body_rejections_match_serde(c, raw, status):
    assert c.post("/x", content=raw, headers=J).status_code == status


def test_missing_content_type_is_415(c):
    assert c.post("/x", content=b"{}").status_code == 415


def test_explicit_null_is_given_absent_is_not(c):
    assert c.post("/x", json={"name": "a", "link": None}).json() == {"given": ["link", "name"]}


@pytest.mark.parametrize("raw", ["abc", "", "1_000"])
def test_query_int_is_strict(c, raw):
    assert c.get(f"/x?limit={raw}").status_code == 400


def test_404_405_empty_and_head(c):
    assert (c.get("/zz").status_code, c.get("/zz").content) == (404, b"")
    assert (c.put("/x").status_code, c.put("/x").content) == (405, b"")
    assert c.get("/x/").status_code == 404
    assert c.head("/x/alerts").status_code == 200


def test_upload_and_cap(c):
    assert c.post("/up", files={"file": ("a.txt", b"hello", "text/plain")}).json() == {"n": "a.txt", "len": 5}
    assert c.post("/up", files={"file": ("a.txt", b"x" * 1000, "text/plain")}).status_code == 413


def test_rfc3339_matches_chrono():
    ist = timezone(timedelta(hours=5, minutes=30))
    assert rfc3339(datetime(2026, 1, 1, tzinfo=UTC)) == "2026-01-01T00:00:00Z"
    assert rfc3339(datetime(2026, 1, 1, 0, 0, 0, 120000, UTC)) == "2026-01-01T00:00:00.120Z"
    assert rfc3339(datetime(2026, 1, 1, 5, 30, 0, 123456, ist)) == "2026-01-01T00:00:00.123456Z"


def test_parse_i64():
    assert [parse_i64(x) for x in ("5", "+5", "-5", " 5", "1_0", "9223372036854775808")] == [5, 5, -5, None, None, None]
