"""Shared joined asset SELECT, ported verbatim from ``ASSET_SELECT`` in
``backend/src/routes/assets.rs``.

The SQL text is byte-faithful to the Rust constant (line continuations in
the Rust literal collapse to single spaces): it is interpolated into
several queries, so any drift changes the enriched asset shape every
handler returns.
"""

ASSET_SELECT = (
    "SELECT a.id, a.asset_tag, a.name, a.category, a.serial_number, "
    "a.status, a.assigned_to_user_id, a.specs, a.purchase_date, a.warranty_expiry, "
    "a.unit_cost, a.currency, a.expected_eol, a.created_at, a.updated_at, "
    "u.name AS assigned_user_name, "
    "a.location_id, CASE WHEN l.id IS NULL THEN NULL "
    "ELSE concat_ws(' / ', NULLIF(l.site, ''), NULLIF(l.building, ''), "
    "NULLIF(l.floor, ''), NULLIF(l.room, '')) END AS location_name, "
    "ROUND((a.unit_cost * LEAST(1.0, GREATEST(0.0, "
    "(CURRENT_DATE - COALESCE(a.purchase_date, a.expected_eol))::float8 / 1095.0)))::numeric, 2)::float8 "
    "AS current_value, a.vendor_id, v.name AS vendor_name "
    "FROM assets a LEFT JOIN users u ON u.id = a.assigned_to_user_id "
    "LEFT JOIN vendors v ON v.id = a.vendor_id "
    "LEFT JOIN locations l ON l.id = a.location_id"
)
