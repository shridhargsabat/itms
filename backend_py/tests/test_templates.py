import uuid

URL = "/api/v1/templates"


def _name(tag: str) -> str:
    return f"r2p2-{tag}-{uuid.uuid4().hex}"


def _create(client, as_, name, ticket_type=None, priority=None, description=None):
    body = {"name": name, "ticket_type": ticket_type, "priority": priority, "description": description}
    return client.post(URL, headers=as_("agent"), json={k: v for k, v in body.items() if v is not None})


def test_create_rejects_garbage_ticket_type_422(client, as_):
    r = _create(client, as_, _name("badtype"), ticket_type="GARBAGE")
    assert r.status_code == 422
    assert "invalid ticket_type" in r.json()["error"]


def test_create_rejects_garbage_priority_422(client, as_):
    r = _create(client, as_, _name("badprio"), priority="CRITICAL")
    assert r.status_code == 422
    assert "invalid priority" in r.json()["error"]


def test_create_duplicate_name_returns_409_without_audit_orphan(client, db, as_):
    name = _name("dupe")
    assert _create(client, as_, name).status_code == 201
    r = _create(client, as_, name)
    assert r.status_code == 409
    assert "already exists" in r.json()["error"]
    assert db.scalar("SELECT COUNT(*) FROM ticket_templates WHERE name = $1", name) == 1
    assert db.scalar(
        "SELECT COUNT(*) FROM audit_logs WHERE action = 'TEMPLATE_CREATED' AND diff->>'name' = $1", name) == 1


def test_create_normalizes_case_and_legacy_values(client, as_):
    r = _create(client, as_, _name("norm"), ticket_type="request", priority="high")
    assert r.status_code == 201
    assert r.json()["ticket_type"] == "SERVICE_REQUEST"
    assert r.json()["priority"] == "HIGH"
