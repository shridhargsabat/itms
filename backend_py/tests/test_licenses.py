import uuid

import pytest

from itms.db import Sql
from itms.errors import AppError
from itms.routes.licenses import (
    LICENSE_SELECT,
    LicenseQuery,
    invalid_money,
    push_license_filters,
    validate_money,
)

URL = "/api/v1/licenses"


def test_validate_money_rejects_negative_and_non_finite():
    assert invalid_money(-1.0)
    assert invalid_money(float("nan"))
    assert invalid_money(float("inf"))
    assert not invalid_money(0.0)
    validate_money("cost_total", None)
    validate_money("cost_total", 0.0)
    with pytest.raises(AppError) as exc:
        validate_money("cost_total", -5.0)
    assert exc.value.status == 422
    assert "cost_total must be >= 0" in exc.value.message


def _query_with(search=None, scope=None):
    return LicenseQuery(search=search, scope=scope)


def test_search_injection_never_reaches_sql_text():
    for payload in ["' OR '1'='1", "'; DROP TABLE users; --", "%_\\"]:
        qb = Sql(LICENSE_SELECT)
        push_license_filters(qb, _query_with(payload))
        assert payload not in qb.text


def test_invalid_scope_filter_is_422():
    with pytest.raises(AppError) as exc:
        push_license_filters(Sql("SELECT 1 FROM licenses l"), _query_with(scope="bogus"))
    assert exc.value.status == 422
    assert exc.value.message == "scope must be all, expired or expiring"


def test_injection_search_returns_no_rows_but_legit_search_works(client, db, as_):
    marker = uuid.uuid4().hex[:12]
    names = [f"r3p1 acme editor {uuid.uuid4().hex[:12]}", f"r3p1 acme viewer {uuid.uuid4().hex[:12]}"]
    wanted = f"r3p1 acme wanted {marker}"
    for name in [*names, wanted]:
        db.execute("INSERT INTO licenses (name) VALUES ($1)", name)
    try:
        r = client.get(f"{URL}?search=' OR '1'='1", headers=as_("admin"))
        assert r.status_code == 200
        assert r.headers["x-total-count"] == "0"
        r = client.get(f"{URL}?search={marker}", headers=as_("admin"))
        assert r.headers["x-total-count"] == "1"
    finally:
        db.execute("DELETE FROM licenses WHERE name = ANY($1)", [*names, wanted])
