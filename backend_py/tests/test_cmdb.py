import uuid

import pytest

from itms.errors import AppError
from itms.routes.cmdb import validate_relationship_type

URL = "/api/v1/cmdb"


def mk_asset(db, marker, label):
    return db.scalar(
        "INSERT INTO assets (asset_tag, name, category, serial_number, status) "
        "VALUES ($1, $2, 'SERVER', $3, 'IN_STOCK') RETURNING id",
        f"CMDB-{label}-{marker}", f"cmdb-{label}-{marker}", f"CMDBSN-{label}-{marker}")


def cleanup(db, marker, edge_ids):
    if edge_ids:
        db.execute("DELETE FROM audit_logs WHERE target_id = ANY($1)", list(edge_ids))
    db.execute("DELETE FROM ci_relationships WHERE parent_asset_id IN "
               "(SELECT id FROM assets WHERE asset_tag LIKE $1)", f"%{marker}%")
    db.execute("DELETE FROM assets WHERE asset_tag LIKE $1", f"%{marker}%")


def test_relationship_type_normalizes_and_validates():
    assert validate_relationship_type(" runs_on ") == "RUNS_ON"
    assert validate_relationship_type("connects_to") == "CONNECTS_TO"
    assert validate_relationship_type("A1_B2") == "A1_B2"
    assert validate_relationship_type("A" * 50) == "A" * 50
    for bad in ["", "   ", "has space", "hy-phen", "type!", "types/runs", "café", "A" * 51]:
        with pytest.raises(AppError) as exc:
            validate_relationship_type(bad)
        assert exc.value.status == 422 and exc.value.message == "invalid relationship_type"


def test_create_validation_is_422_before_db(client, as_):
    r = client.post(f"{URL}/relationships", headers=as_("admin"), json={
        "parent_asset_id": str(uuid.uuid4()), "child_asset_id": str(uuid.uuid4()),
        "relationship_type": "bad type!"})
    assert (r.status_code, r.json()) == (422, {"error": "invalid relationship_type"})
    same = str(uuid.uuid4())
    r = client.post(f"{URL}/relationships", headers=as_("admin"), json={
        "parent_asset_id": same, "child_asset_id": same, "relationship_type": "RUNS_ON"})
    assert (r.status_code, r.json()) == (422, {"error": "parent and child must differ"})


def test_relationship_authoring_cycle_audit_and_topology(client, db, as_):
    marker = uuid.uuid4().hex
    a, b, c = (mk_asset(db, marker, x) for x in "abc")
    missing = uuid.uuid4()
    edge_ids = []
    try:
        for parent, child in [(a, missing), (missing, a)]:
            r = client.post(f"{URL}/relationships", headers=as_("admin"), json={
                "parent_asset_id": str(parent), "child_asset_id": str(child),
                "relationship_type": "RUNS_ON"})
            assert (r.status_code, r.json()) == (404, {"error": "asset not found"})
        r = client.post(f"{URL}/relationships", headers=as_("admin"), json={
            "parent_asset_id": str(a), "child_asset_id": str(a), "relationship_type": "RUNS_ON"})
        assert (r.status_code, r.json()) == (422, {"error": "parent and child must differ"})

        r = client.post(f"{URL}/relationships", headers=as_("admin"), json={
            "parent_asset_id": str(a), "child_asset_id": str(b), "relationship_type": " runs_on "})
        assert r.status_code == 201
        edge = r.json()
        assert edge["parent_asset_id"] == str(a) and edge["child_asset_id"] == str(b)
        assert edge["relationship_type"] == "RUNS_ON" and edge["created_at"]
        edge_ids.append(uuid.UUID(edge["id"]))
        topo = client.get(f"{URL}/topology", headers=as_("agent")).json()
        assert any(e["id"] == edge["id"] for e in topo["edges"])
        assert any(n["id"] == str(a) for n in topo["nodes"])

        r = client.post(f"{URL}/relationships", headers=as_("admin"), json={
            "parent_asset_id": str(a), "child_asset_id": str(b), "relationship_type": "runs_on"})
        assert (r.status_code, r.json()) == (409, {"error": "relationship already exists"})

        r = client.post(f"{URL}/relationships", headers=as_("admin"), json={
            "parent_asset_id": str(b), "child_asset_id": str(a), "relationship_type": "RUNS_ON"})
        assert (r.status_code, r.json()) == (422, {"error": "relationship would create a cycle"})

        r = client.post(f"{URL}/relationships", headers=as_("admin"), json={
            "parent_asset_id": str(b), "child_asset_id": str(c), "relationship_type": "CONNECTS_TO"})
        assert r.status_code == 201
        edge_ids.append(uuid.UUID(r.json()["id"]))
        r = client.post(f"{URL}/relationships", headers=as_("admin"), json={
            "parent_asset_id": str(c), "child_asset_id": str(a), "relationship_type": "CONNECTS_TO"})
        assert (r.status_code, r.json()) == (422, {"error": "relationship would create a cycle"})

        r = client.get(f"{URL}/impact/{a}", headers=as_("agent"))
        assert r.status_code == 200 and r.json()["impact_count"] == 2
        assert r.json()["root_asset_id"] == str(a)
        assert [x["asset_id"] for x in r.json()["impacted"]] == [str(b), str(c)]

        r = client.get(f"{URL}/impact/{missing}", headers=as_("agent"))
        assert (r.status_code, r.json()) == (404, {"error": "asset not found"})

        row = db.fetch_one("SELECT actor_id, action, diff FROM audit_logs "
                           "WHERE target_id = $1 AND action = 'CI_RELATIONSHIP_CREATED'",
                           uuid.UUID(edge["id"]))
        assert str(row["actor_id"]).endswith("a1") and row["action"] == "CI_RELATIONSHIP_CREATED"
        assert row["diff"] == {"parent_asset_id": str(a), "child_asset_id": str(b),
                               "relationship_type": "RUNS_ON"}

        r = client.delete(f"{URL}/relationships/{uuid.uuid4()}", headers=as_("admin"))
        assert (r.status_code, r.json()) == (404, {"error": "relationship not found"})

        r = client.delete(f"{URL}/relationships/{edge['id']}", headers=as_("admin"))
        assert r.status_code == 204 and r.content == b""
        topo = client.get(f"{URL}/topology", headers=as_("agent")).json()
        assert not any(e["id"] == edge["id"] for e in topo["edges"])
        row = db.fetch_one("SELECT actor_id, diff FROM audit_logs "
                           "WHERE target_id = $1 AND action = 'CI_RELATIONSHIP_DELETED'",
                           uuid.UUID(edge["id"]))
        assert str(row["actor_id"]).endswith("a1")
        assert row["diff"] == {"parent_asset_id": str(a), "child_asset_id": str(b),
                               "relationship_type": "RUNS_ON"}
    finally:
        cleanup(db, marker, edge_ids)


def test_router_gates_non_admin_403_and_admin_writes(client, db, as_):
    marker = uuid.uuid4().hex
    a, b = mk_asset(db, marker, "ga"), mk_asset(db, marker, "gb")
    body = {"parent_asset_id": str(a), "child_asset_id": str(b), "relationship_type": "RUNS_ON"}
    edge_ids = []
    try:
        assert client.post(f"{URL}/relationships", json=body).status_code == 401
        assert client.get(f"{URL}/topology").status_code == 401
        assert client.get(f"{URL}/impact/{a}").status_code == 401
        for who in ("emp", "agent"):
            r = client.post(f"{URL}/relationships", headers=as_(who), json=body)
            assert (r.status_code, r.json()) == (403, {"error": "admin role required"})
            r = client.delete(f"{URL}/relationships/{uuid.uuid4()}", headers=as_(who))
            assert r.status_code == 403
        r = client.get(f"{URL}/topology", headers=as_("emp"))
        assert (r.status_code, r.json()) == (403, {"error": "staff role required"})
        r = client.get(f"{URL}/impact/{a}", headers=as_("emp"))
        assert (r.status_code, r.json()) == (403, {"error": "staff role required"})
        assert client.get(f"{URL}/topology", headers=as_("agent")).status_code == 200
        assert client.get(f"{URL}/impact/{a}", headers=as_("agent")).status_code == 200
        assert client.get(f"{URL}/topology", headers=as_("admin")).status_code == 200
        assert client.get(f"{URL}/impact/{a}", headers=as_("admin")).status_code == 200
        # impact is plain Path (400 text); delete is UuidPath (422 JSON) — do not unify.
        r = client.get(f"{URL}/impact/nope", headers=as_("agent"))
        assert r.status_code == 400 and r.headers["content-type"].startswith("text/plain")
        r = client.delete(f"{URL}/relationships/nope", headers=as_("admin"))
        assert (r.status_code, r.json()) == (422, {"error": "invalid id in path"})

        r = client.post(f"{URL}/relationships", headers=as_("admin"), json=body)
        assert r.status_code == 201
        created = r.json()
        edge_ids.append(uuid.UUID(created["id"]))
        assert created["parent_asset_id"] == str(a) and created["child_asset_id"] == str(b)
        assert created["relationship_type"] == "RUNS_ON" and created["created_at"]
        r = client.delete(f"{URL}/relationships/{created['id']}", headers=as_("admin"))
        assert r.status_code == 204
        r = client.delete(f"{URL}/relationships/{created['id']}", headers=as_("admin"))
        assert (r.status_code, r.json()) == (404, {"error": "relationship not found"})
    finally:
        cleanup(db, marker, edge_ids)


def test_topology_and_impact_reads(client, db, as_):
    marker = uuid.uuid4().hex
    a, b, c = (mk_asset(db, marker, x) for x in "abc")
    try:
        db.execute("INSERT INTO ci_relationships (parent_asset_id, child_asset_id, relationship_type) "
                   "VALUES ($1, $2, 'RUNS_ON'), ($3, $4, 'CONNECTS_TO')", a, b, b, c)
        r = client.get(f"{URL}/topology", headers=as_("agent"))
        assert r.status_code == 200
        topo = r.json()
        assert [e["relationship_type"] for e in topo["edges"] if e["parent_asset_id"] == str(a)] == ["RUNS_ON"]
        assert not any("created_at" in e for e in topo["edges"])
        assert any(n["id"] == str(a) and n["status"] == "IN_STOCK" for n in topo["nodes"])
        r = client.get(f"{URL}/impact/{a}", headers=as_("agent"))
        assert r.status_code == 200 and r.json()["impact_count"] == 2
        assert [x["asset_id"] for x in r.json()["impacted"]] == [str(b), str(c)]
        assert [x["depth"] for x in r.json()["impacted"]] == [1, 2]
    finally:
        cleanup(db, marker, [])


def test_topology_and_impact_staff_gate(client, db, as_):
    # T1 regression: reads enumerate the full asset graph, so EMPLOYEE (requester) is denied.
    marker = uuid.uuid4().hex
    a = mk_asset(db, marker, "gate")
    try:
        assert client.get(f"{URL}/topology").status_code == 401
        assert client.get(f"{URL}/impact/{a}").status_code == 401
        for path in (f"{URL}/topology", f"{URL}/impact/{a}"):
            r = client.get(path, headers=as_("emp"))
            assert (r.status_code, r.json()) == (403, {"error": "staff role required"})
            assert client.get(path, headers=as_("agent")).status_code == 200
            assert client.get(path, headers=as_("admin")).status_code == 200
    finally:
        cleanup(db, marker, [])
