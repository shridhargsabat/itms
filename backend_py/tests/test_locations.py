import uuid

from itms.routes.locations import search_pattern

URL = "/api/v1/locations"


def test_search_pattern_escapes_and_lowercases():
    assert search_pattern("HQ") == "%hq%"
    assert search_pattern("100%_x") == "%100\\%\\_x%"


def _site():
    return "TST-" + uuid.uuid4().hex[:10].upper()


def test_location_create_writes_attributed_audit_row(client, db, as_):
    admin_id = db.scalar("SELECT id FROM users WHERE email = 'admin@parity.example'")
    r = client.post(URL, headers=as_("admin"), json={"site": _site(), "building": "B1"})
    assert r.status_code == 201
    row = r.json()
    assert row["floor"] == "" and row["room"] == ""
    audit = db.fetch_one("SELECT actor_id, action, diff FROM audit_logs WHERE target_id = $1", uuid.UUID(row["id"]))
    assert audit["actor_id"] == admin_id and audit["action"] == "LOCATION_CREATED"
    assert audit["diff"] == {"site": row["site"], "building": "B1", "floor": "", "room": ""}


def test_create_requires_a_level_and_admin(client, as_):
    assert client.post(URL, headers=as_("admin"), json={"site": "  "}).json() == {
        "error": "location needs at least one level (site/building/floor/room)"}
    assert client.post(URL, headers=as_("admin"), json={}).status_code == 422
    r = client.post(URL, headers=as_("emp"), json={"site": "X1"})
    assert (r.status_code, r.json()) == (403, {"error": "admin only"})


def test_create_duplicate_conflicts(client, as_):
    site = _site()
    assert client.post(URL, headers=as_("admin"), json={"site": site}).status_code == 201
    r = client.post(URL, headers=as_("admin"), json={"site": site})
    assert (r.status_code, r.json()) == (409, {"error": "location already exists"})


def test_list_search_and_asset_count(client, db, as_):
    site = _site()
    made = client.post(URL, headers=as_("admin"), json={"site": site, "building": "B1"}).json()
    db.execute(
        "INSERT INTO assets (asset_tag, name, category, serial_number, location_id) VALUES ($1, $2, 'LAPTOP', $3, $4)",
        f"AST-{site}", "Thing", f"SN-{site}", uuid.UUID(made["id"]))
    rows = client.get(URL, headers=as_("emp"), params={"search": site.lower()}).json()
    assert [r["id"] for r in rows] == [made["id"]] and rows[0]["asset_count"] == 1
    assert client.get(URL, headers=as_("emp"), params={"search": "no-such-" + site}).json() == []
    assets = client.get(f"{URL}/{made['id']}/assets", headers=as_("agent")).json()
    assert [a["asset_tag"] for a in assets] == [f"AST-{site}"]


def test_location_assets_staff_gate(client, db, as_):
    site = _site()
    made = client.post(URL, headers=as_("admin"), json={"site": site}).json()
    db.execute(
        "INSERT INTO assets (asset_tag, name, category, serial_number, location_id) VALUES ($1, $2, 'LAPTOP', $3, $4)",
        f"AST-{site}", "Thing", f"SN-{site}", uuid.UUID(made["id"]))
    try:
        r = client.get(f"{URL}/{made['id']}/assets", headers=as_("emp"))
        assert (r.status_code, r.json()) == (403, {"error": "staff role required"})
        for who in ("agent", "admin"):
            r = client.get(f"{URL}/{made['id']}/assets", headers=as_(who))
            assert r.status_code == 200, (who, r.text)
            assert [a["asset_tag"] for a in r.json()] == [f"AST-{site}"]
        # The location list itself (counts only, no register rows) stays open.
        assert client.get(URL, headers=as_("emp"), params={"search": site.lower()}).status_code == 200
    finally:
        db.execute("DELETE FROM assets WHERE location_id = $1", uuid.UUID(made["id"]))


def test_location_assets_not_found_and_bad_id(client, as_):
    r = client.get(f"{URL}/{uuid.uuid4()}/assets", headers=as_("agent"))
    assert (r.status_code, r.json()) == (404, {"error": "location not found"})
    assert client.get(f"{URL}/nope/assets", headers=as_("agent")).status_code == 400


def test_location_mutations_write_attributed_audit_rows(client, db, as_):
    admin_id = db.scalar("SELECT id FROM users WHERE email = 'admin@parity.example'")
    site = _site()
    created = client.post(URL, headers=as_("admin"), json={"site": site, "building": "B1"}).json()
    r = client.put(f"{URL}/{created['id']}", headers=as_("admin"), json={"site": site, "building": "B1", "room": "R2"})
    assert r.status_code == 200 and r.json()["room"] == "R2"
    assert client.delete(f"{URL}/{created['id']}", headers=as_("admin")).status_code == 204
    for action in ("LOCATION_CREATED", "LOCATION_UPDATED", "LOCATION_DELETED"):
        row = db.fetch_one(
            "SELECT actor_id FROM audit_logs WHERE target_id = $1 AND action = $2 ORDER BY created_at DESC LIMIT 1",
            uuid.UUID(created["id"]), action)
        assert row["actor_id"] == admin_id, action


def test_update_gates_and_conflicts(client, as_):
    site = _site()
    made = client.post(URL, headers=as_("admin"), json={"site": site}).json()
    other = client.post(URL, headers=as_("admin"), json={"site": _site()}).json()
    r = client.put(f"{URL}/{made['id']}", headers=as_("emp"), json={"site": "Z"})
    assert (r.status_code, r.json()) == (403, {"error": "admin only"})
    assert client.put(f"{URL}/nope", headers=as_("admin"), json={"site": "Z"}).status_code == 400
    r = client.put(f"{URL}/{uuid.uuid4()}", headers=as_("admin"), json={"site": "Z"})
    assert (r.status_code, r.json()) == (404, {"error": "location not found"})
    r = client.put(f"{URL}/{made['id']}", headers=as_("admin"), json={})
    assert r.status_code == 422
    r = client.put(f"{URL}/{other['id']}", headers=as_("admin"), json={"site": site})
    assert (r.status_code, r.json()) == (409, {"error": "location already exists"})


def test_delete_blocked_while_assets_reference_it(client, db, as_):
    site = _site()
    made = client.post(URL, headers=as_("admin"), json={"site": site}).json()
    db.execute(
        "INSERT INTO assets (asset_tag, name, category, serial_number, location_id) VALUES ($1, $2, 'LAPTOP', $3, $4)",
        f"AST-{site}", "Thing", f"SN-{site}", uuid.UUID(made["id"]))
    r = client.delete(f"{URL}/{made['id']}", headers=as_("emp"))
    assert (r.status_code, r.json()) == (403, {"error": "admin only"})
    r = client.delete(f"{URL}/{made['id']}", headers=as_("admin"))
    assert (r.status_code, r.json()) == (409, {"error": "location still has assets — move them first"})
    db.execute("DELETE FROM assets WHERE location_id = $1", uuid.UUID(made["id"]))
    assert client.delete(f"{URL}/{made['id']}", headers=as_("admin")).status_code == 204
    r = client.delete(f"{URL}/{made['id']}", headers=as_("admin"))
    assert (r.status_code, r.json()) == (404, {"error": "location not found"})
    assert client.delete(f"{URL}/nope", headers=as_("admin")).status_code == 400
