import uuid

import pytest

from itms.db import Sql
from itms.errors import AppError
from itms.routes.requests import REQUEST_SELECT, RequestQuery, push_request_filters

URL = "/api/v1/requests"
EMP = uuid.UUID("00000000-0000-0000-0000-0000000000a3")
AGENT = uuid.UUID("00000000-0000-0000-0000-0000000000a2")


def _catalog_body(code, **kw):
    body = {"code": code, "name": "r3p2 dup item", "category": "IT",
            "approval_required": False, "form_fields": [], "active": True, "sort_order": 0}
    body.update(kw)
    return body


def test_duplicate_catalog_code_is_409(client, as_):
    code = "R3P2DUP" + uuid.uuid4().hex[:10].upper()
    created = client.post(f"{URL}/catalog", headers=as_("admin"), json=_catalog_body(code))
    assert created.status_code == 201
    assert created.json()["code"] == code.upper()
    r = client.post(f"{URL}/catalog", headers=as_("admin"), json=_catalog_body(code.lower()))
    assert (r.status_code, r.json()) == (409, {"error": "catalog code already exists"})


def test_catalog_create_defaults_and_validation(client, db, as_):
    code = "CAT" + uuid.uuid4().hex[:10].upper()
    r = client.post(f"{URL}/catalog", headers=as_("admin"),
                    json={"code": f"  {code.lower()} ", "name": "  My Item  "})
    assert r.status_code == 201, r.text
    item = r.json()
    assert item["code"] == code and item["name"] == "My Item"
    assert item["category"] == "IT" and item["approval_required"] is False
    assert item["active"] is False and item["sort_order"] == 0 and item["form_fields"] is None
    assert item["description"] is None
    for bad in ({"code": " ", "name": "x"}, {"code": "X", "name": " "}):
        r = client.post(f"{URL}/catalog", headers=as_("admin"), json=bad)
        assert (r.status_code, r.json()) == (400, {"error": "code and name are required"})
    # space in code -> underscore (Rust replace(' ', "_"))
    code2 = "CATSP" + uuid.uuid4().hex[:6].upper()
    r = client.post(f"{URL}/catalog", headers=as_("admin"),
                    json={"code": f"{code2} extra", "name": "Spaced", "category": "  "})
    assert r.json()["code"] == f"{code2}_EXTRA" and r.json()["category"] == "IT"
    row = db.fetch_one("SELECT actor_id, action, diff FROM audit_logs WHERE target_id = $1",
                       uuid.UUID(item["id"]))
    assert row["action"] == "CATALOG_CREATE" and row["diff"] == {
        "code": code, "name": "My Item", "approval_required": False}


def test_catalog_gates_and_list_active_only(client, as_):
    code = "CATG" + uuid.uuid4().hex[:10].upper()
    made = client.post(f"{URL}/catalog", headers=as_("admin"),
                       json=_catalog_body(code, active=True, name="Gate Item"))
    assert made.status_code == 201
    inactive = client.post(f"{URL}/catalog", headers=as_("admin"),
                           json=_catalog_body(code + "IN", active=False))
    assert inactive.status_code == 201
    assert client.post(f"{URL}/catalog", json=_catalog_body(code + "X")).status_code == 401
    r = client.post(f"{URL}/catalog", headers=as_("emp"), json=_catalog_body(code + "Y"))
    assert (r.status_code, r.json()) == (403, {"error": "admin role required"})
    r = client.patch(f"{URL}/catalog/{made.json()['id']}", headers=as_("agent"), json={"name": "No"})
    assert r.status_code == 403
    ids = [i["id"] for i in client.get(f"{URL}/catalog", headers=as_("emp")).json()]
    assert made.json()["id"] in ids and inactive.json()["id"] not in ids
    ids = [i["id"] for i in client.get(f"{URL}/catalog?include_inactive=true",
                                       headers=as_("emp")).json()]
    assert inactive.json()["id"] in ids
    assert client.get(f"{URL}/catalog?include_inactive=maybe", headers=as_("emp")).status_code == 400
    assert client.get(f"{URL}/catalog").status_code == 401


def test_catalog_update_fields_and_description_null_keeps(client, db, as_):
    code = "CATU" + uuid.uuid4().hex[:10].upper()
    made = client.post(f"{URL}/catalog", headers=as_("admin"),
                       json=_catalog_body(code, description="keep me", name="Orig"))
    oid = made.json()["id"]
    r = client.patch(f"{URL}/catalog/{oid}", headers=as_("admin"),
                     json={"name": "  Renamed ", "category": " Ops ", "active": False,
                           "sort_order": 7, "approval_required": True,
                           "form_fields": [{"key": "k"}]})
    assert r.status_code == 200, r.text
    item = r.json()
    assert (item["name"], item["category"], item["active"], item["sort_order"],
            item["approval_required"], item["description"]) == \
        ("Renamed", "Ops", False, 7, True, "keep me")
    assert item["form_fields"] == [{"key": "k"}] and item["code"] == code
    # absent description keeps; explicit null also keeps (plain
    # Option<Option<String>> without a double_option deserializer in Rust)
    r = client.patch(f"{URL}/catalog/{oid}", headers=as_("admin"), json={"description": "new"})
    assert r.json()["description"] == "new"
    r = client.patch(f"{URL}/catalog/{oid}", headers=as_("admin"), json={"description": None})
    assert r.json()["description"] == "new"
    row = db.fetch_one("SELECT actor_id, action, diff FROM audit_logs WHERE target_id = $1 "
                       "AND action = 'CATALOG_UPDATE' ORDER BY created_at ASC LIMIT 1", uuid.UUID(oid))
    assert row["action"] == "CATALOG_UPDATE" and row["diff"] == {"code": code, "name": "Orig"}
    r = client.patch(f"{URL}/catalog/{uuid.uuid4()}", headers=as_("admin"), json={"name": "x"})
    assert (r.status_code, r.json()) == (404, {"error": "catalog item not found"})
    assert client.patch(f"{URL}/catalog/nope", headers=as_("admin"),
                        json={"name": "x"}).status_code == 400


def _filtered_sql(q, role="EMPLOYEE", actor=EMP):
    qb = Sql(REQUEST_SELECT)
    push_request_filters(qb, q, role, actor)
    return qb.text


def test_search_injection_never_reaches_sql_text():
    actor = uuid.uuid4()
    for payload in ["' OR '1'='1", "'; DROP TABLE users; --", "%_\\", "me'--"]:
        sql = _filtered_sql(RequestQuery(search=payload), actor=actor)
        assert payload not in sql, f"payload leaked into SQL: {sql}"
    sql = _filtered_sql(RequestQuery(search="' OR '1'='1"), actor=actor)
    assert "' OR '" not in sql


def test_assignee_garbage_rejected_with_422():
    actor = uuid.uuid4()
    for bad in ["' OR '1'='1", "not-a-uuid", "", "me ", "NULL"]:
        with pytest.raises(AppError) as exc:
            push_request_filters(Sql(REQUEST_SELECT), RequestQuery(assignee=bad), "ADMIN", actor)
        assert exc.value.status == 422, bad
        assert exc.value.message == "invalid assignee"


def test_assignee_literals_and_uuid_accepted():
    actor = uuid.uuid4()
    other = uuid.uuid4()
    sql = _filtered_sql(RequestQuery(assignee="me"), role="ADMIN", actor=actor)
    assert "r.assignee_id = $" in sql
    sql = _filtered_sql(RequestQuery(assignee="unassigned"), role="ADMIN", actor=actor)
    assert "r.assignee_id IS NULL" in sql
    sql = _filtered_sql(RequestQuery(assignee=str(other)), role="ADMIN", actor=actor)
    assert "r.assignee_id = $" in sql
    assert str(other) not in sql


def test_invalid_status_filter_is_422(client, as_):
    with pytest.raises(AppError) as exc:
        push_request_filters(Sql(REQUEST_SELECT), RequestQuery(status="BOGUS"), "ADMIN", uuid.uuid4())
    assert exc.value.status == 422 and exc.value.message == "invalid status"
    r = client.get(f"{URL}?status=BOGUS", headers=as_("admin"))
    assert (r.status_code, r.json()) == (422, {"error": "invalid status"})


def _seed_request(db, subject, requester=EMP, approval=False, status=None, assignee=None):
    code = "SEED" + uuid.uuid4().hex[:12].upper()
    item = db.scalar(
        "INSERT INTO request_catalog_items (code, name, active, approval_required) "
        "VALUES ($1, 'seed item', TRUE, $2) RETURNING id", code, approval)
    number = "REQ-SEED-" + uuid.uuid4().hex[:12]
    kw = {}
    if status:
        kw["status"] = status
    return db.scalar(
        "INSERT INTO service_requests (request_number, catalog_item_id, requester_id, subject, "
        "assignee_id, status) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
        number, item, requester, subject, assignee, status or "SUBMITTED")


def test_injection_search_returns_no_rows_but_legit_search_works(client, db, as_):
    marker = "r3p1" + uuid.uuid4().hex[:8]
    _seed_request(db, f"{marker} alpha laptop")
    _seed_request(db, f"{marker} beta monitor")
    r = client.get(f"{URL}?search=' OR '1'='1", headers=as_("emp"))
    assert r.status_code == 200 and r.headers["x-total-count"] == "0" and r.json() == []
    r = client.get(f"{URL}?search={marker} alpha", headers=as_("emp"))
    assert r.headers["x-total-count"] == "1" and len(r.json()) == 1


def test_injection_assignee_is_422_not_500(client, as_):
    r = client.get(f"{URL}?assignee=' OR '1'='1", headers=as_("emp"))
    assert (r.status_code, r.json()) == (422, {"error": "invalid assignee"})


def test_list_scoping_filters_and_pagination(client, db, as_):
    marker = "lst" + uuid.uuid4().hex[:8]
    mine1 = _seed_request(db, f"{marker} one", approval=True)
    _seed_request(db, f"{marker} two", requester=uuid.UUID("00000000-0000-0000-0000-0000000000a4"))
    _seed_request(db, f"{marker} three", assignee=AGENT)
    # employee sees only own rows (search marker scopes the assertion)
    r = client.get(f"{URL}?search={marker}", headers=as_("emp"))
    assert r.headers["x-total-count"] == "2"
    # agent sees all
    r = client.get(f"{URL}?search={marker}", headers=as_("agent"))
    assert r.headers["x-total-count"] == "3"
    # pagination over the same marker set
    r = client.get(f"{URL}?search={marker}&limit=2&offset=1", headers=as_("agent"))
    assert r.headers["x-total-count"] == "3" and len(r.json()) == 2
    # mine=true restricts an agent to their own (none here)
    r = client.get(f"{URL}?search={marker}&mine=true", headers=as_("agent"))
    assert r.headers["x-total-count"] == "0"
    # pending queue: non-agent gets an empty list; agent gets approval-required SUBMITTED
    r = client.get(f"{URL}?search={marker}&pending=true", headers=as_("emp"))
    assert r.status_code == 200 and r.headers["x-total-count"] == "0" and r.json() == []
    r = client.get(f"{URL}?search={marker}&pending=true", headers=as_("agent"))
    assert [x["id"] for x in r.json()] == [str(mine1)]
    # assignee filters
    r = client.get(f"{URL}?search={marker}&assignee=unassigned", headers=as_("agent"))
    assert r.headers["x-total-count"] == "2"
    r = client.get(f"{URL}?search={marker}&assignee=me", headers=as_("agent"))
    assert r.headers["x-total-count"] == "1"
    r = client.get(f"{URL}?search={marker}&assignee={AGENT}", headers=as_("agent"))
    assert r.headers["x-total-count"] == "1"
    # status filter + bad query params
    r = client.get(f"{URL}?search={marker}&status=SUBMITTED", headers=as_("agent"))
    assert r.headers["x-total-count"] == "3"
    r = client.get(f"{URL}?search={marker}&status=COMPLETED", headers=as_("agent"))
    assert r.headers["x-total-count"] == "0"
    assert client.get(f"{URL}?limit=abc", headers=as_("emp")).status_code == 400
    assert client.get(f"{URL}?mine=maybe", headers=as_("emp")).status_code == 400
    assert client.get(URL).status_code == 401


def test_get_request_owner_staff_other_and_bad_id(client, db, as_):
    marker = "get" + uuid.uuid4().hex[:8]
    rid = _seed_request(db, f"{marker} subject")
    r = client.get(f"{URL}/{rid}", headers=as_("emp"))
    assert r.status_code == 200 and r.json()["request"]["id"] == str(rid)
    assert r.json()["request"]["requester_name"] == "Eve Employee"
    assert r.json()["request"]["catalog_name"] == "seed item"
    assert client.get(f"{URL}/{rid}", headers=as_("agent")).status_code == 200
    r = client.get(f"{URL}/{rid}", headers=as_("other"))
    assert (r.status_code, r.json()) == (403, {"error": "not your request"})
    r = client.get(f"{URL}/{uuid.uuid4()}", headers=as_("emp"))
    assert (r.status_code, r.json()) == (404, {"error": "request not found"})
    r = client.get(f"{URL}/nope", headers=as_("emp"))
    assert r.status_code == 400 and r.text == "Invalid URL: Cannot parse `id`"
    assert client.get(f"{URL}/{rid}").status_code == 401


def test_catalog_required_fields_enforced():
    from itms.routes.requests import validate_catalog_required

    fields = [
        {"key": "employee_name", "label": "Employee name", "type": "text", "required": True},
        {"key": "justification", "label": "Justification", "type": "textarea", "required": True},
        {"key": "model_preference", "label": "Model preference", "type": "select", "required": False},
    ]
    validate_catalog_required(fields, {"employee_name": "Ada", "justification": "new joiner"})
    with pytest.raises(AppError) as exc:
        validate_catalog_required(fields, {"employee_name": "Ada"})
    assert exc.value.status == 400 and "Justification" in exc.value.message
    for bad in ({"employee_name": "", "justification": "x"},
                {"employee_name": "   ", "justification": "x"},
                {"employee_name": None, "justification": "x"}, {}, None):
        with pytest.raises(AppError):
            validate_catalog_required(fields, bad)
    # Non-string present values count as answered.
    validate_catalog_required(fields, {"employee_name": 42, "justification": ["because"]})
    with pytest.raises(AppError):
        validate_catalog_required(fields, {"employee_name": {}, "justification": "x"})
    # Malformed form_fields → no requirements.
    validate_catalog_required({}, {})
    validate_catalog_required([], {})


def test_pick_agent_least_loaded(db):
    from itms.routes.requests import pick_agent

    # Other test files share this DB and may seed their own AGENTs, so first
    # give every existing AGENT one open request: a fresh agent (load 0) is
    # then the unique minimum regardless of suite order.
    seeded_ids = []
    for row in db.fetch_all("SELECT id FROM users WHERE role = 'AGENT'"):
        seeded_ids.append(_seed_request(db, "pick preload", assignee=row["id"]))
    email = f"pick-{uuid.uuid4().hex[:8]}@example.com"
    agent2 = db.scalar(
        "INSERT INTO users (name, email, role, department, password_hash, active) "
        "VALUES ('Aaa Pick Agent', $1, 'AGENT', 'IT', 'test-hash', TRUE) RETURNING id", email)
    agent3 = None
    try:
        assert pick_agent(db) == agent2
        # Load the new agent too, add a third with no load: the third wins.
        seeded_ids.append(_seed_request(db, "pick load", assignee=agent2))
        email3 = f"pick3-{uuid.uuid4().hex[:8]}@example.com"
        agent3 = db.scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) "
            "VALUES ('Zzz Pick Agent', $1, 'AGENT', 'IT', 'test-hash', TRUE) RETURNING id", email3)
        assert pick_agent(db) == agent3
    finally:
        if seeded_ids:
            db.execute("DELETE FROM service_requests WHERE id = ANY($1)", seeded_ids)
        if agent3 is not None:
            db.execute("DELETE FROM users WHERE id = $1", agent3)
        db.execute("DELETE FROM users WHERE id = $1", agent2)


def test_pick_agent_includes_custom_staff_role_excludes_admin_tier(db):
    """P-3: auto-routing honours the role-tier model — a custom staff-tier
    role is picked, while tier "admin" (built-in ADMIN included) is not,
    matching the old role = 'AGENT' behaviour for built-ins."""
    from itms import role_tiers
    from itms.routes.requests import pick_agent

    # Give every existing AGENT one open request (see test_pick_agent_least_loaded).
    seeded_ids = [_seed_request(db, "pick custom preload", assignee=row["id"])
                  for row in db.fetch_all("SELECT id FROM users WHERE role = 'AGENT'")]
    code = "CUSTP3" + uuid.uuid4().hex[:6].upper()
    created = []
    try:
        db.execute("INSERT INTO roles (code, name, tier, active) VALUES ($1, 'P3 Custom', 'staff', TRUE)", code)
        role_tiers.refresh(db)
        # Admin-tier probe sorts first by name at load 0 but must be skipped.
        admin_probe = db.scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) "
            "VALUES ('Aaa Admin Probe', $1, 'ADMIN', 'IT', 'test-hash', TRUE) RETURNING id",
            f"pick3adm-{uuid.uuid4().hex[:8]}@example.com")
        created.append(admin_probe)
        custom = db.scalar(
            "INSERT INTO users (name, email, role, department, password_hash, active) "
            "VALUES ('Aaa Custom Staff', $1, $2, 'IT', 'test-hash', TRUE) RETURNING id",
            f"pick3cst-{uuid.uuid4().hex[:8]}@example.com", code)
        created.append(custom)
        assert pick_agent(db) == custom
    finally:
        if seeded_ids:
            db.execute("DELETE FROM service_requests WHERE id = ANY($1)", seeded_ids)
        for uid in created:
            db.execute("DELETE FROM users WHERE id = $1", uid)
        db.execute("DELETE FROM roles WHERE code = $1", code)
        role_tiers.refresh(db)


def _make_catalog(client, as_, **kw):
    code = "MK" + uuid.uuid4().hex[:10].upper()
    body = _catalog_body(code, **kw)
    r = client.post(f"{URL}/catalog", headers=as_("admin"), json=body)
    assert r.status_code == 201, r.text
    return r.json()


def test_create_request_status_routing_and_validation(client, db, as_):
    from datetime import UTC, datetime

    needs_approval = _make_catalog(client, as_, approval_required=True)
    auto = _make_catalog(client, as_, approval_required=False)
    inactive = _make_catalog(client, as_, active=False)
    year = datetime.now(UTC).year
    # Shared session DB: earlier tests (test_intake) seed REQ-{year}-<6-digit>
    # rows, so the allocated number is current-max+1 (same query the handler
    # uses), not a fresh-database sequence starting near 1.
    seq = db.scalar(
        "SELECT COALESCE(MAX((substring(request_number FROM '([0-9]+)$'))::bigint), 0) "
        "FROM service_requests WHERE request_number LIKE $1", f"REQ-{year}-%")
    expected_number = f"REQ-{year}-{seq + 1:04d}"
    r = client.post(URL, headers=as_("emp"), json={
        "catalog_item_id": needs_approval["id"], "subject": "  New laptop please  ",
        "priority": " high "})
    assert r.status_code == 201, r.text
    req = r.json()
    assert req["request_number"] == expected_number
    assert req["status"] == "SUBMITTED" and req["priority"] == "HIGH"
    assert req["subject"] == "New laptop please" and req["details"] == {}
    assert req["requester_id"] == str(EMP)
    # Routed to *some* active AGENT (other test files may seed AGENTS ahead
    # of the parity seed agent, so assert the name matches the DB row).
    assert req["assignee_id"] is not None
    assert req["assignee_name"] == db.scalar(
        "SELECT name FROM users WHERE id = $1", uuid.UUID(req["assignee_id"]))
    assert req["catalog_name"] == needs_approval["name"]
    assert req["requester_name"] is None and req["catalog_code"] is None
    row = db.fetch_one("SELECT actor_id, action, diff FROM audit_logs WHERE target_id = $1",
                       uuid.UUID(req["id"]))
    assert row["action"] == "REQUEST_CREATE" and str(row["actor_id"]).endswith("a3")
    assert row["diff"] == {"number": req["request_number"], "catalog": needs_approval["name"],
                           "priority": "HIGH", "status": "SUBMITTED",
                           "routed_to": req["assignee_id"]}
    note = db.fetch_one("SELECT kind, title, body FROM notifications WHERE ref_id = $1",
                        uuid.UUID(req["id"]))
    assert note["kind"] == "REQUEST_ASSIGNED" and note["title"] == "New request: New laptop please"
    # auto-approved catalog + default priority
    r = client.post(URL, headers=as_("emp"), json={
        "catalog_item_id": auto["id"], "subject": "Reset my password",
        "details": {"system": "Email"}})
    assert r.status_code == 201 and r.json()["status"] == "APPROVED"
    assert r.json()["priority"] == "MEDIUM" and r.json()["details"] == {"system": "Email"}
    # 404s: unknown and inactive catalog
    for cid in (str(uuid.uuid4()), inactive["id"]):
        r = client.post(URL, headers=as_("emp"), json={"catalog_item_id": cid, "subject": "x"})
        assert (r.status_code, r.json()) == (404, {"error": "catalog item not found or inactive"})
    r = client.post(URL, headers=as_("emp"), json={"catalog_item_id": auto["id"], "subject": "  "})
    assert (r.status_code, r.json()) == (400, {"error": "subject is required"})
    r = client.post(URL, headers=as_("emp"), json={
        "catalog_item_id": auto["id"], "subject": "x", "priority": "bogus"})
    assert (r.status_code, r.json()) == (400, {"error": "priority must be LOW, MEDIUM, HIGH or URGENT"})
    assert client.post(URL, json={"catalog_item_id": auto["id"], "subject": "x"}).status_code == 401


def test_create_request_catalog_required_fields(client, as_):
    item = _make_catalog(client, as_, form_fields=[
        {"key": "employee_name", "label": "Employee name", "required": True},
        {"key": "justification", "label": "Justification", "required": True}])
    r = client.post(URL, headers=as_("emp"), json={
        "catalog_item_id": item["id"], "subject": "laptop",
        "details": {"employee_name": "Ada"}})
    assert (r.status_code, r.json()) == (400, {"error": "missing required catalog fields: Justification"})
    r = client.post(URL, headers=as_("emp"), json={
        "catalog_item_id": item["id"], "subject": "laptop",
        "details": {"employee_name": "Ada", "justification": "new joiner"}})
    assert r.status_code == 201


def test_concurrent_creates_both_succeed_with_distinct_numbers(client, db, as_):
    from concurrent.futures import ThreadPoolExecutor

    item = _make_catalog(client, as_)
    marker = uuid.uuid4().hex[:8]

    def create(tag):
        return client.post(URL, headers=as_("emp"), json={
            "catalog_item_id": item["id"], "subject": f"ops16 {tag} {marker}"})

    numbers = []
    for round_ in range(5):
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(create, [f"a-{round_}", f"b-{round_}"]))
        for r in results:
            assert r.status_code == 201, r.text
        pair = [r.json()["request_number"] for r in results]
        assert pair[0] != pair[1], f"round {round_}: concurrent creates must not share a number"
        numbers.extend(pair)
    assert len(set(numbers)) == 10


def test_update_fields_reject_bogus_priority_and_empty_subject():
    from itms.routes.requests import validate_request_update_fields

    with pytest.raises(AppError) as exc:
        validate_request_update_fields(None, "bogus")
    assert exc.value.status == 422
    assert exc.value.message == "priority must be LOW, MEDIUM, HIGH or URGENT"
    for empty in ("", "   "):
        with pytest.raises(AppError) as exc:
            validate_request_update_fields(empty, None)
        assert exc.value.status == 422 and exc.value.message == "subject is required"
    assert validate_request_update_fields(None, None) == (None, None)
    assert validate_request_update_fields("  new laptop ", " high ") == ("new laptop", "HIGH")


def test_non_owner_cannot_edit_subject_or_priority(client, db, as_):
    rid = _seed_request(db, "owner subject")
    r = client.patch(f"{URL}/{rid}", headers=as_("other"),
                     json={"subject": "pwned", "priority": "URGENT"})
    assert r.status_code == 403, r.text
    assert db.scalar("SELECT subject FROM service_requests WHERE id = $1", rid) == "owner subject"
    r = client.patch(f"{URL}/{rid}", headers=as_("emp"), json={"subject": "owner edit"})
    assert r.status_code == 200 and r.json()["subject"] == "owner edit"
    r = client.patch(f"{URL}/{rid}", headers=as_("agent"), json={"priority": "LOW"})
    assert r.status_code == 200 and r.json()["priority"] == "LOW"


def test_non_owner_empty_body_patch_is_403_and_leaks_no_row(client, db, as_):
    """T4: an all-absent body must not bypass ownership. The old guard only
    fired on subject/priority, so PATCH {} (or assignee_id: null, which is
    absent) reached UPDATE ... RETURNING and returned the full row."""
    marker = "t4empty" + uuid.uuid4().hex[:8]
    rid = _seed_request(db, f"{marker} secret subject")
    db.execute("UPDATE service_requests SET details = '{\"leakcheck\": \"t4-secret\"}'::jsonb "
               "WHERE id = $1", rid)
    for body in ({}, {"assignee_id": None}):
        r = client.patch(f"{URL}/{rid}", headers=as_("other"), json=body)
        assert r.status_code == 403, r.text
        assert r.json() == {"error": "only the requester or IT support engineers can edit this request"}
        assert marker not in r.text and "t4-secret" not in r.text
    assert db.scalar("SELECT subject FROM service_requests WHERE id = $1", rid) == \
        f"{marker} secret subject"
    # The requester can still PATCH their own request (incl. an empty body),
    # and staff can still update any request.
    r = client.patch(f"{URL}/{rid}", headers=as_("emp"), json={})
    assert r.status_code == 200, r.text
    assert r.json()["subject"] == f"{marker} secret subject"
    r = client.patch(f"{URL}/{rid}", headers=as_("emp"), json={"subject": "owner still edits"})
    assert r.status_code == 200 and r.json()["subject"] == "owner still edits"
    r = client.patch(f"{URL}/{rid}", headers=as_("agent"), json={})
    assert r.status_code == 200, r.text
    r = client.patch(f"{URL}/{rid}", headers=as_("agent"), json={"priority": "URGENT"})
    assert r.status_code == 200 and r.json()["priority"] == "URGENT"


def test_update_request_validation_and_assignee_fk(client, db, as_):
    rid = _seed_request(db, "r3p2 subject")
    r = client.patch(f"{URL}/{rid}", headers=as_("emp"), json={"priority": "bogus"})
    assert (r.status_code, r.json()) == (422, {"error": "priority must be LOW, MEDIUM, HIGH or URGENT"})
    r = client.patch(f"{URL}/{rid}", headers=as_("emp"), json={"subject": "  "})
    assert (r.status_code, r.json()) == (422, {"error": "subject is required"})
    r = client.patch(f"{URL}/{rid}", headers=as_("agent"),
                     json={"assignee_id": str(uuid.uuid4())})
    assert (r.status_code, r.json()) == (422, {"error": "invalid assignee_id"})
    row = db.fetch_one("SELECT subject, priority FROM service_requests WHERE id = $1", rid)
    assert (row["subject"], row["priority"]) == ("r3p2 subject", "MEDIUM")
    r = client.patch(f"{URL}/{rid}", headers=as_("emp"),
                     json={"subject": "r3p2 renamed", "priority": "high"})
    assert r.status_code == 200 and r.json()["subject"] == "r3p2 renamed"
    assert r.json()["priority"] == "HIGH"


def test_update_status_cancel_reassign_gates_and_audit(client, db, as_):
    rid = _seed_request(db, "gate subject", assignee=AGENT)
    # bogus status is a 400 on update (422 only on the list filter)
    r = client.patch(f"{URL}/{rid}", headers=as_("agent"), json={"status": "BOGUS"})
    assert (r.status_code, r.json()) == (400, {"error": "invalid status"})
    # non-agent cannot set a non-cancel status, nor cancel someone else's
    # (a non-owner is now stopped by the entry ownership guard before the
    # cancel-specific check)
    r = client.patch(f"{URL}/{rid}", headers=as_("emp"), json={"status": "IN_PROGRESS"})
    assert (r.status_code, r.json()) == (403, {"error": "you may only cancel your own pending request"})
    r = client.patch(f"{URL}/{rid}", headers=as_("other"), json={"status": "CANCELLED"})
    assert (r.status_code, r.json()) == \
        (403, {"error": "only the requester or IT support engineers can edit this request"})
    # non-agent cannot reassign to a real user; explicit null is absent in
    # Rust (plain Option<Option<Uuid>>) and passes the gate as a no-op
    r = client.patch(f"{URL}/{rid}", headers=as_("emp"),
                     json={"assignee_id": "00000000-0000-0000-0000-0000000000a4"})
    assert (r.status_code, r.json()) == (403, {"error": "only IT support engineers can reassign"})
    r = client.patch(f"{URL}/{rid}", headers=as_("emp"), json={"assignee_id": None})
    assert r.status_code == 200 and r.json()["assignee_id"] == str(AGENT)
    # agent status change audits once; same-status rewrite does not re-audit
    r = client.patch(f"{URL}/{rid}", headers=as_("agent"), json={"status": "IN_PROGRESS"})
    assert r.status_code == 200 and r.json()["status"] == "IN_PROGRESS"
    n = db.scalar("SELECT COUNT(*) FROM audit_logs WHERE target_id = $1 AND action = 'REQUEST_STATUS'",
                  rid)
    assert n == 1
    row = db.fetch_one("SELECT diff FROM audit_logs WHERE target_id = $1 AND action = 'REQUEST_STATUS'",
                       rid)
    assert row["diff"]["from"] == "SUBMITTED" and row["diff"]["to"] == "IN_PROGRESS"
    r = client.patch(f"{URL}/{rid}", headers=as_("agent"), json={"status": "IN_PROGRESS"})
    assert r.status_code == 200
    assert db.scalar("SELECT COUNT(*) FROM audit_logs WHERE target_id = $1 AND action = 'REQUEST_STATUS'",
                     rid) == 1
    # owner cancel only from SUBMITTED/APPROVED: now IN_PROGRESS -> 403
    r = client.patch(f"{URL}/{rid}", headers=as_("emp"), json={"status": "CANCELLED"})
    assert r.status_code == 403
    # agent explicit-null assignee keeps the current assignee (null == absent)
    r = client.patch(f"{URL}/{rid}", headers=as_("agent"), json={"assignee_id": None})
    assert r.json()["assignee_id"] == str(AGENT) and r.json()["assignee_name"] == "Gus Agent"
    # owner cancel from SUBMITTED succeeds
    rid2 = _seed_request(db, "cancel me")
    r = client.patch(f"{URL}/{rid2}", headers=as_("emp"), json={"status": "CANCELLED"})
    assert r.status_code == 200 and r.json()["status"] == "CANCELLED"
    # 404 / bad id / unauth
    r = client.patch(f"{URL}/{uuid.uuid4()}", headers=as_("emp"), json={"subject": "x"})
    assert (r.status_code, r.json()) == (404, {"error": "request not found"})
    assert client.patch(f"{URL}/nope", headers=as_("emp"), json={}).status_code == 400
    assert client.patch(f"{URL}/{rid}", json={"subject": "x"}).status_code == 401


def test_approve_request_flow_and_guards(client, db, as_):
    rid = _seed_request(db, "approve subject", approval=True)
    # non-staff is refused before existence is even checked
    r = client.post(f"{URL}/{uuid.uuid4()}/approve", headers=as_("emp"))
    assert (r.status_code, r.json()) == (403, {"error": "only IT support engineers can approve"})
    r = client.post(f"{URL}/{rid}/approve", headers=as_("emp"))
    assert r.status_code == 403
    r = client.post(f"{URL}/{uuid.uuid4()}/approve", headers=as_("agent"))
    assert (r.status_code, r.json()) == (404, {"error": "request not found"})
    r = client.post(f"{URL}/{rid}/approve", headers=as_("agent"))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["status"] == "APPROVED" and body["approved_by"] == str(AGENT)
    assert body["approved_at"] is not None and body["requester_name"] == "Eve Employee"
    row = db.fetch_one("SELECT actor_id, action, diff FROM audit_logs WHERE target_id = $1", rid)
    assert row["action"] == "REQUEST_APPROVE" and row["diff"] == {"number": body["request_number"]}
    note = db.fetch_one("SELECT kind, title, body FROM notifications WHERE ref_id = $1", rid)
    assert note["kind"] == "REQUEST_APPROVED" and note["title"] == "Request approved: approve subject"
    assert note["body"] == f"{body['request_number']} was approved by an IT support engineer."
    # already decided -> 400 naming the state
    r = client.post(f"{URL}/{rid}/approve", headers=as_("agent"))
    assert (r.status_code, r.json()) == (400, {"error": "cannot approve request in state APPROVED"})
    assert client.post(f"{URL}/{rid}/approve").status_code == 401
    assert client.post(f"{URL}/nope/approve", headers=as_("agent")).status_code == 400


def test_patch_approved_transition_blocked_mirroring_approve_endpoint(client, db, as_):
    """P-5: PATCH may not set APPROVED (that bypassed approved_by/at, the
    REQUEST_APPROVE audit and the requester notice). The block mirrors the
    approve endpoint's checks/shapes in order; a same-status APPROVED
    rewrite stays a no-op."""
    # staff + approval-required + SUBMITTED: all approve checks pass, still
    # blocked — approval must go through POST /approve, atomically (the
    # bundled subject edit must not land either).
    rid = _seed_request(db, "patch approve subject", approval=True)
    r = client.patch(f"{URL}/{rid}", headers=as_("agent"),
                     json={"status": "APPROVED", "subject": "pwned"})
    assert (r.status_code, r.json()) == (400, {"error": "use the approve endpoint to approve this request"})
    row = db.fetch_one("SELECT subject, status, approved_by FROM service_requests WHERE id = $1", rid)
    assert (row["subject"], row["status"], row["approved_by"]) == ("patch approve subject", "SUBMITTED", None)
    assert db.scalar("SELECT COUNT(*) FROM audit_logs WHERE target_id = $1 AND action = 'REQUEST_APPROVE'", rid) == 0
    # non-staff gets the approve endpoint's 403 shape
    r = client.patch(f"{URL}/{rid}", headers=as_("emp"), json={"status": "APPROVED"})
    assert (r.status_code, r.json()) == (403, {"error": "only IT support engineers can approve"})
    # catalog without approval_required -> approve endpoint's 400
    rid2 = _seed_request(db, "patch approve noapproval", approval=False)
    r = client.patch(f"{URL}/{rid2}", headers=as_("agent"), json={"status": "APPROVED"})
    assert (r.status_code, r.json()) == (400, {"error": "this catalog item does not require approval"})
    # wrong state (approval-required) -> approve endpoint's 400 naming the state
    rid3 = _seed_request(db, "patch approve wrongstate", approval=True, status="IN_PROGRESS")
    r = client.patch(f"{URL}/{rid3}", headers=as_("agent"), json={"status": "APPROVED"})
    assert (r.status_code, r.json()) == (400, {"error": "cannot approve request in state IN_PROGRESS"})
    # same-status APPROVED rewrite is not a transition: staff no-op passes
    rid4 = _seed_request(db, "patch approve same", approval=True, status="APPROVED")
    r = client.patch(f"{URL}/{rid4}", headers=as_("agent"), json={"status": "APPROVED"})
    assert r.status_code == 200 and r.json()["status"] == "APPROVED"


def test_approve_rejects_non_approval_catalog(client, db, as_):
    rid = _seed_request(db, "no approval subject", approval=False)
    r = client.post(f"{URL}/{rid}/approve", headers=as_("agent"))
    assert (r.status_code, r.json()) == (400, {"error": "this catalog item does not require approval"})


def test_reject_request_flow_and_guards(client, db, as_):
    # reject does not require approval_required (unlike approve)
    rid = _seed_request(db, "reject subject", approval=False)
    r = client.post(f"{URL}/{rid}/reject", headers=as_("emp"))
    assert (r.status_code, r.json()) == (403, {"error": "only IT support engineers can reject"})
    r = client.post(f"{URL}/{uuid.uuid4()}/reject", headers=as_("agent"))
    assert (r.status_code, r.json()) == (404, {"error": "request not found"})
    r = client.post(f"{URL}/{rid}/reject", headers=as_("agent"))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["status"] == "REJECTED" and body["approved_by"] == str(AGENT)
    assert body["approved_at"] is not None
    row = db.fetch_one("SELECT action, diff FROM audit_logs WHERE target_id = $1", rid)
    assert row["action"] == "REQUEST_REJECT" and row["diff"] == {"number": body["request_number"]}
    note = db.fetch_one("SELECT kind, title, body FROM notifications WHERE ref_id = $1", rid)
    assert note["kind"] == "REQUEST_REJECTED" and note["title"] == "Request rejected: reject subject"
    assert note["body"] == f"{body['request_number']} was rejected."
    r = client.post(f"{URL}/{rid}/reject", headers=as_("agent"))
    assert (r.status_code, r.json()) == (400, {"error": "cannot reject request in state REJECTED"})
    r = client.post(f"{URL}/{rid}/approve", headers=as_("agent"))
    assert (r.status_code, r.json()) == (400, {"error": "this catalog item does not require approval"})
    assert client.post(f"{URL}/{rid}/reject").status_code == 401


def test_open_request_count(db):
    from itms.routes.requests import open_request_count

    before = open_request_count(db)
    _seed_request(db, "open one", status="SUBMITTED")
    _seed_request(db, "open two", status="COMPLETED")
    assert open_request_count(db) == before + 1
