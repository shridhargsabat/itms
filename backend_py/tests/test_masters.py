import uuid

from itms.routes.masters import canonical_codes
from itms.shared.ticket_rules import ALLOWED_PRIORITIES, ALLOWED_STATUSES, ALLOWED_TICKET_TYPES

URL = "/api/v1/masters"


def test_canonical_codes_constrain_only_ticket_families():
    assert canonical_codes("ticket_priority") == ALLOWED_PRIORITIES
    assert canonical_codes("ticket_type") == ALLOWED_TICKET_TYPES
    assert canonical_codes("ticket_status") == ALLOWED_STATUSES
    assert canonical_codes("asset_category") is None and canonical_codes("department") is None
    assert "CRITICAL" not in ALLOWED_PRIORITIES


def test_patch_blank_label_rejected(client, db, as_):
    code = "BE06" + uuid.uuid4().hex[:10].upper()
    made = client.post(URL, headers=as_("admin"), json={"family": "asset_category", "code": code, "label": "Keep"})
    oid = made.json()["id"]
    for blank in ("", "   "):
        r = client.patch(f"{URL}/{oid}", headers=as_("admin"), json={"label": blank})
        assert (r.status_code, r.json()) == (400, {"error": "label must not be empty"})
        assert db.scalar("SELECT label FROM lookup_options WHERE id = $1", uuid.UUID(oid)) == "Keep"
    assert client.patch(f"{URL}/{oid}", headers=as_("admin"), json={"label": "  New  "}).json()["label"] == "New"


def test_audit_rows_are_attributed(client, db, as_):
    code = "AUD" + uuid.uuid4().hex[:10].upper()
    oid = client.post(URL, headers=as_("admin"), json={"family": "department", "code": code, "label": "A"}).json()["id"]
    row = db.fetch_one("SELECT actor_id, action, diff FROM audit_logs WHERE target_id = $1", uuid.UUID(oid))
    assert str(row["actor_id"]).endswith("a1") and row["action"] == "MASTER_CREATE"
    assert row["diff"] == {"old": {}, "new": {"family": "department", "code": code, "label": "A"}}
