"""Ported Rust tests from backend/src/models.rs (testmap: models.rs 2/2).

Request bodies are parsed with ``model_validate_json`` — the same entry
point ``json_body`` uses in handlers — matching Rust's
``serde_json::from_value``. ``Some(None)`` (explicit clear) is asserted as
``value is None and body.given("<field>")``.
"""

import json
import uuid
from datetime import UTC, date, datetime

import pytest

from itms.models.requests import (
    AssignAssetRequest,
    CreateAssetRequest,
    CreateCatalogRequest,
    CreateLicenseRequest,
    CreateRequestInput,
    CreateTaskInput,
    UpdateAssetRequest,
    UpdateTaskRequest,
    normalize_currency_code,
)
from itms.models.rows import Asset, AssetDocument
from itms.wire import dumps, project


def _parse(model, payload: dict):
    return model.model_validate_json(json.dumps(payload))


def test_asset_document_serializes_snake_case():
    doc = AssetDocument(
        id=uuid.UUID(int=1),
        asset_id=uuid.UUID(int=2),
        filename="invoice.pdf",
        content_type="application/pdf",
        size_bytes=1234,
        uploaded_by=uuid.UUID(int=3),
        created_at=datetime(2026, 1, 1, tzinfo=UTC),
    )
    val = json.loads(dumps(doc.model_dump()))
    for key in (
        "id",
        "asset_id",
        "filename",
        "content_type",
        "size_bytes",
        "uploaded_by",
        "created_at",
    ):
        assert key in val, f"missing snake_case key {key}"
    for key in ("assetId", "contentType", "sizeBytes", "uploadedBy", "createdAt", "storagePath"):
        assert key not in val, f"unexpected camelCase key {key}"
    assert "storage_path" not in val
    back = AssetDocument.model_validate(val)
    assert back.filename == "invoice.pdf"
    assert back.content_type == "application/pdf"


def test_empty_string_uuid_tolerance_is_consistent():
    create = _parse(
        CreateAssetRequest,
        {
            "name": "x",
            "category": "LAPTOP",
            "serial_number": "s",
            "vendor_id": "",
            "location_id": "  ",
            "assigned_to_user_id": "",
        },
    )
    assert create.vendor_id is None
    assert create.location_id is None
    assert create.assigned_to_user_id is None

    assign = _parse(AssignAssetRequest, {"assigned_to_user_id": ""})
    assert assign.assigned_to_user_id is None

    upd = _parse(UpdateAssetRequest, {"vendor_id": "", "location_id": None})
    assert upd.vendor_id is None and upd.given("vendor_id")
    assert upd.location_id is None and upd.given("location_id")
    upd_absent = _parse(UpdateAssetRequest, {})
    assert upd_absent.vendor_id is None and not upd_absent.given("vendor_id")

    task = _parse(CreateTaskInput, {"title": "t", "asset_id": ""})
    assert task.asset_id is None

    upd_task = _parse(UpdateTaskRequest, {"asset_id": ""})
    assert upd_task.asset_id is None and upd_task.given("asset_id")

    # A real UUID still parses (tolerance must not swallow valid input).
    uid = uuid.uuid4()
    ok = _parse(
        CreateAssetRequest,
        {
            "name": "x",
            "category": "LAPTOP",
            "serial_number": "s",
            "vendor_id": str(uid),
        },
    )
    assert ok.vendor_id == uid
    ok_assignee = _parse(
        CreateAssetRequest,
        {
            "name": "x",
            "category": "LAPTOP",
            "serial_number": "s",
            "assigned_to_user_id": str(uid),
        },
    )
    assert ok_assignee.assigned_to_user_id == uid


def test_double_option_clear_vs_absent():
    cleared = _parse(UpdateAssetRequest, {"purchase_date": None, "unit_cost": None})
    assert cleared.purchase_date is None and cleared.given("purchase_date")
    assert cleared.unit_cost is None and cleared.given("unit_cost")
    absent = _parse(UpdateAssetRequest, {})
    assert not absent.given("purchase_date")
    set_value = _parse(UpdateAssetRequest, {"purchase_date": "2026-01-01", "unit_cost": 1200})
    assert set_value.purchase_date == date(2026, 1, 1)
    assert set_value.unit_cost == 1200.0


def test_request_defaults():
    lic = _parse(CreateLicenseRequest, {"name": "x"})
    assert lic.license_type == "SUBSCRIPTION"
    assert lic.seats_total == 1
    assert lic.currency == ""

    req = _parse(CreateRequestInput, {"catalog_item_id": str(uuid.uuid4()), "subject": "s"})
    assert req.priority == "MEDIUM"

    cat = _parse(CreateCatalogRequest, {"code": "c", "name": "n"})
    assert cat.category == ""
    assert cat.approval_required is False
    assert cat.active is False
    assert cat.sort_order == 0


def test_normalize_currency_code():
    assert normalize_currency_code(" eur ") == "EUR"
    assert normalize_currency_code("usd") == "USD"
    assert normalize_currency_code("US") is None
    assert normalize_currency_code("US1") is None
    assert normalize_currency_code("") is None


def _asset_row(**overrides):
    row = {
        "id": uuid.UUID(int=1),
        "asset_tag": "AST-1",
        "name": "Laptop",
        "category": "LAPTOP",
        "serial_number": "SN1",
        "status": "IN_STOCK",
        "assigned_to_user_id": None,
        "specs": {},
        "purchase_date": None,
        "warranty_expiry": None,
        "unit_cost": None,
        "currency": "INR",
        "expected_eol": None,
        "created_at": datetime(2026, 1, 1, tzinfo=UTC),
        "updated_at": datetime(2026, 1, 1, tzinfo=UTC),
    }
    row.update(overrides)
    return row


def test_project_raises_on_missing_required_nullable_column():
    # assigned_to_user_id is plain Option in Rust (no #[sqlx(default)]):
    # sqlx errors on a missing column, so project() must raise, not fill None.
    row = _asset_row()
    del row["assigned_to_user_id"]
    with pytest.raises(KeyError, match=r"Asset\.assigned_to_user_id not selected"):
        project(Asset, row)


def test_project_defaults_sqlx_default_columns():
    # vendor_id carries #[sqlx(default)] in Rust: absent column defaults to None.
    out = project(Asset, _asset_row())
    assert out["vendor_id"] is None
    assert out["assigned_user_name"] is None
    # Present-but-null required-nullable column still projects as None.
    assert out["assigned_to_user_id"] is None
