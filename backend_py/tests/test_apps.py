import json
import uuid
from datetime import UTC, datetime

import pytest

from itms.db import Sql
from itms.errors import AppError
from itms.routes.apps import APP_SELECT, AppListQuery, DiscoveredApp, push_app_filters
from itms.wire import dumps, project

URL = "/api/v1/apps"


def test_search_injection_never_reaches_sql_text():
    for payload in ["' OR '1'='1", "'; DROP TABLE users; --", "%_\\"]:
        q = AppListQuery(search=payload)
        qb = Sql(APP_SELECT)
        push_app_filters(qb, q)
        assert payload not in qb.text, f"payload leaked into SQL: {qb.text}"


def test_app_list_invalid_status_filter_is_422(client, as_):
    with pytest.raises(AppError) as exc:
        push_app_filters(Sql(APP_SELECT), AppListQuery(status="bogus"))
    assert exc.value.status == 422
    r = client.get(f"{URL}?status=bogus", headers=as_("agent"))
    assert (r.status_code, r.json()) == (
        422, {"error": "status must be one of NEW, IN_REVIEW, APPROVED, BLOCKED"})


def test_app_serializes_snake_case():
    ts = datetime(2026, 1, 1, tzinfo=UTC)
    app = DiscoveredApp(
        id=uuid.UUID(int=1), name="Acme", purpose="chat", uses_ai=True,
        users_count=7, monthly_cost=12.5, currency="USD", source="Manual",
        risk="HIGH", risk_note="note", status="NEW", owner_id=uuid.UUID(int=2),
        created_at=ts, updated_at=ts)
    val = json.loads(dumps(project(DiscoveredApp, app.model_dump())))
    for key in ["id", "name", "purpose", "uses_ai", "users_count", "monthly_cost",
                "currency", "source", "risk", "risk_note", "status", "owner_id",
                "created_at", "updated_at"]:
        assert key in val, f"missing snake_case key {key}"
    for key in ["usesAi", "usersCount", "monthlyCost", "riskNote", "ownerId"]:
        assert key not in val, f"unexpected camelCase key {key}"
    assert val["monthly_cost"] == 12.5
    assert val["currency"] == "USD"
    assert val["created_at"] == "2026-01-01T00:00:00Z"
