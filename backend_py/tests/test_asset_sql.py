from itms.shared.asset_sql import ASSET_SELECT

# Evaluated Rust literal (backend/src/routes/assets.rs:22-33): backslash-newline
# continuations collapse to single spaces. Pinned verbatim — this string is
# interpolated into several queries.
EXPECTED = (
    "SELECT a.id, a.asset_tag, a.name, a.category, a.serial_number, a.status, "
    "a.assigned_to_user_id, a.specs, a.purchase_date, a.warranty_expiry, a.unit_cost, "
    "a.currency, a.expected_eol, a.created_at, a.updated_at, u.name AS assigned_user_name, "
    "a.location_id, CASE WHEN l.id IS NULL THEN NULL ELSE concat_ws(' / ', "
    "NULLIF(l.site, ''), NULLIF(l.building, ''), NULLIF(l.floor, ''), "
    "NULLIF(l.room, '')) END AS location_name, ROUND((a.unit_cost * LEAST(1.0, "
    "GREATEST(0.0, (CURRENT_DATE - COALESCE(a.purchase_date, a.expected_eol))::float8 "
    "/ 1095.0)))::numeric, 2)::float8 AS current_value, a.vendor_id, "
    "v.name AS vendor_name FROM assets a LEFT JOIN users u ON u.id = "
    "a.assigned_to_user_id LEFT JOIN vendors v ON v.id = a.vendor_id "
    "LEFT JOIN locations l ON l.id = a.location_id"
)


def test_asset_select_is_byte_faithful_to_rust_constant():
    assert ASSET_SELECT == EXPECTED


def test_asset_select_shape_and_aliases():
    assert ASSET_SELECT.startswith("SELECT a.id, a.asset_tag, a.name, ")
    assert ASSET_SELECT.endswith("LEFT JOIN locations l ON l.id = a.location_id")
    for alias in (
        "u.name AS assigned_user_name",
        "END AS location_name",
        "::float8 AS current_value",
        "v.name AS vendor_name",
    ):
        assert alias in ASSET_SELECT
    for join in (
        "LEFT JOIN users u ON u.id = a.assigned_to_user_id",
        "LEFT JOIN vendors v ON v.id = a.vendor_id",
    ):
        assert join in ASSET_SELECT
    # Interpolated as f"{ASSET_SELECT} WHERE ..." by handlers: no trailing
    # punctuation beyond the final join condition.
    assert not ASSET_SELECT.endswith((";", " "))
    assert "  " not in ASSET_SELECT
