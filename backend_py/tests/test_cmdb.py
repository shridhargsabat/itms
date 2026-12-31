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


def test_relationship_type_normalizes_and_validates():
    assert validate_relationship_type(" runs_on ") == "RUNS_ON"
    assert validate_relationship_type("connects_to") == "CONNECTS_TO"
    assert validate_relationship_type("A1_B2") == "A1_B2"
    assert validate_relationship_type("A" * 50) == "A" * 50
    for bad in ["", "   ", "has space", "hy-phen", "type!", "types/runs", "café", "A" * 51]:
        with pytest.raises(AppError) as exc:
            validate_relationship_type(bad)
        assert exc.value.status == 422 and exc.value.message == "invalid relationship_type"


def test_topology_and_impact_reads(client, db, as_):
    marker = uuid.uuid4().hex
    a, b, c = (mk_asset(db, marker, x) for x in "abc")
    try:
        db.execute("INSERT INTO ci_relationships (parent_asset_id, child_asset_id, relationship_type) "
                   "VALUES ($1, $2, 'RUNS_ON'), ($3, $4, 'CONNECTS_TO')", a, b, b, c)
        assert client.get(f"{URL}/topology").status_code == 401
        r = client.get(f"{URL}/topology", headers=as_("emp"))
        assert r.status_code == 200
        topo = r.json()
        assert [e["relationship_type"] for e in topo["edges"] if e["parent_asset_id"] == str(a)] == ["RUNS_ON"]
        assert not any("created_at" in e for e in topo["edges"])
        assert any(n["id"] == str(a) and n["status"] == "IN_STOCK" for n in topo["nodes"])
        r = client.get(f"{URL}/impact/nope", headers=as_("emp"))
        assert r.status_code == 400 and r.headers["content-type"].startswith("text/plain")
        r = client.get(f"{URL}/impact/{uuid.uuid4()}", headers=as_("emp"))
        assert (r.status_code, r.json()) == (404, {"error": "asset not found"})
        r = client.get(f"{URL}/impact/{a}", headers=as_("emp"))
        assert r.status_code == 200 and r.json()["impact_count"] == 2
        assert [x["asset_id"] for x in r.json()["impacted"]] == [str(b), str(c)]
        assert [x["depth"] for x in r.json()["impacted"]] == [1, 2]
    finally:
        db.execute("DELETE FROM ci_relationships WHERE parent_asset_id IN "
                   "(SELECT id FROM assets WHERE asset_tag LIKE $1)", f"%{marker}%")
        db.execute("DELETE FROM assets WHERE asset_tag LIKE $1", f"%{marker}%")
