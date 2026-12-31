import uuid

URL = "/api/v1/requests"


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


def test_catalog_update_fields_and_description_clear(client, db, as_):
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
    # absent description keeps; explicit null clears (double_option)
    r = client.patch(f"{URL}/catalog/{oid}", headers=as_("admin"), json={"description": "new"})
    assert r.json()["description"] == "new"
    r = client.patch(f"{URL}/catalog/{oid}", headers=as_("admin"), json={"description": None})
    assert r.json()["description"] is None
    row = db.fetch_one("SELECT actor_id, action, diff FROM audit_logs WHERE target_id = $1 "
                       "AND action = 'CATALOG_UPDATE' ORDER BY created_at ASC LIMIT 1", uuid.UUID(oid))
    assert row["action"] == "CATALOG_UPDATE" and row["diff"] == {"code": code, "name": "Orig"}
    r = client.patch(f"{URL}/catalog/{uuid.uuid4()}", headers=as_("admin"), json={"name": "x"})
    assert (r.status_code, r.json()) == (404, {"error": "catalog item not found"})
    assert client.patch(f"{URL}/catalog/nope", headers=as_("admin"),
                        json={"name": "x"}).status_code == 400
