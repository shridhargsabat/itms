import uuid
from concurrent.futures import ThreadPoolExecutor

import pytest

from itms.errors import AppError
from itms.shared.seats import allocate_seat

ACTOR = uuid.UUID("00000000-0000-0000-0000-0000000000a1")


def _marker():
    return uuid.uuid4().hex[:12]


def _seed_user(db, marker, label, active=True):
    return db.scalar(
        "INSERT INTO users (name, email, role, department, password_hash, active)"
        " VALUES ($1, $2, 'EMPLOYEE', 'IT', 'test-hash', $3) RETURNING id",
        f"f15-{label}-{marker}",
        f"f15-{label}-{marker}@example.com",
        active,
    )


def _seed_license(db, marker, label, seats=5, active=True):
    return db.scalar(
        "INSERT INTO licenses (name, seats_total, active) VALUES ($1, $2, $3) RETURNING id",
        f"f15 {label} {marker}",
        seats,
        active,
    )


def _cleanup(db, marker, license_ids=()):
    ids = [uuid.UUID(str(i)) for i in license_ids]
    if ids:
        db.execute("DELETE FROM audit_logs WHERE target_id = ANY($1)", ids)
        db.execute("DELETE FROM license_allocations WHERE license_id = ANY($1)", ids)
        db.execute("DELETE FROM licenses WHERE id = ANY($1)", ids)
    db.execute("DELETE FROM users WHERE email LIKE $1", f"f15-%-{marker}@example.com")


def _alloc(db, license_id, user_id, actor=ACTOR):
    with db.begin() as tx:
        return allocate_seat(tx, license_id, user_id, actor)


def test_allocate_seat_returns_allocated_row_and_writes_audit(db):
    marker = _marker()
    lic = _seed_license(db, marker, "happy")
    user = _seed_user(db, marker, "target")
    try:
        kind, row = _alloc(db, lic, user)
        assert kind == "allocated"
        assert set(row) == {
            "id", "license_id", "user_id", "assigned_at", "revoked_at", "user_name", "user_email",
        }
        assert row["license_id"] == lic and row["user_id"] == user
        assert row["revoked_at"] is None
        assert row["user_name"] == f"f15-target-{marker}"
        assert row["user_email"] == f"f15-target-{marker}@example.com"
        audit_row = db.fetch_one(
            "SELECT actor_id, action, target_type, diff FROM audit_logs"
            " WHERE target_id = $1 AND action = 'LICENSE_ASSIGN'",
            lic,
        )
        assert audit_row["actor_id"] == ACTOR
        assert audit_row["target_type"] == "license"
        assert audit_row["diff"] == {"name": f"f15 happy {marker}", "user": f"f15-target-{marker}"}
    finally:
        _cleanup(db, marker, [lic])


def test_allocate_seat_held_when_user_already_has_seat_even_on_full_license(db):
    marker = _marker()
    lic = _seed_license(db, marker, "held", seats=1)
    user = _seed_user(db, marker, "target")
    try:
        kind, row = _alloc(db, lic, user)
        assert kind == "allocated"
        # Duplicate check runs before capacity: a full license still reports held.
        assert _alloc(db, lic, user) == ("held", row["id"])
        assert db.scalar(
            "SELECT COUNT(*) FROM license_allocations WHERE license_id = $1", lic
        ) == 1
        assert db.scalar(
            "SELECT COUNT(*) FROM audit_logs WHERE target_id = $1 AND action = 'LICENSE_ASSIGN'", lic
        ) == 1
    finally:
        _cleanup(db, marker, [lic])


def test_allocate_seat_capacity_conflict_on_full_license(db):
    marker = _marker()
    lic = _seed_license(db, marker, "full", seats=1)
    first = _seed_user(db, marker, "first")
    second = _seed_user(db, marker, "second")
    try:
        _alloc(db, lic, first)
        with pytest.raises(AppError) as exc:
            _alloc(db, lic, second)
        assert exc.value.status == 409
        assert exc.value.message == f"no seats left on f15 full {marker} (1/1 used)"
        assert db.scalar(
            "SELECT COUNT(*) FROM license_allocations WHERE license_id = $1 AND user_id = $2",
            lic, second,
        ) == 0
    finally:
        _cleanup(db, marker, [lic])


def test_allocate_seat_license_not_found(db):
    with pytest.raises(AppError) as exc:
        _alloc(db, uuid.uuid4(), ACTOR)
    assert (exc.value.status, exc.value.message) == (404, "license not found")


def test_allocate_seat_user_not_found_or_inactive(db):
    marker = _marker()
    lic = _seed_license(db, marker, "nouser")
    inactive = _seed_user(db, marker, "inactive", active=False)
    try:
        for user_id in (uuid.uuid4(), inactive):
            with pytest.raises(AppError) as exc:
                _alloc(db, lic, user_id)
            assert (exc.value.status, exc.value.message) == (404, "user not found or inactive")
        assert db.scalar(
            "SELECT COUNT(*) FROM license_allocations WHERE license_id = $1", lic
        ) == 0
    finally:
        _cleanup(db, marker, [lic])


def test_allocate_seat_revoked_seat_is_not_a_duplicate(db):
    marker = _marker()
    lic = _seed_license(db, marker, "revoked", seats=1)
    user = _seed_user(db, marker, "target")
    try:
        old_id = db.scalar(
            "INSERT INTO license_allocations (license_id, user_id, revoked_at)"
            " VALUES ($1, $2, NOW()) RETURNING id",
            lic, user,
        )
        kind, row = _alloc(db, lic, user)
        assert kind == "allocated" and row["id"] != old_id
    finally:
        _cleanup(db, marker, [lic])


def test_allocate_seat_does_not_commit_caller_transaction(db):
    marker = _marker()
    lic = _seed_license(db, marker, "rollback")
    user = _seed_user(db, marker, "target")
    try:
        with pytest.raises(RuntimeError), db.begin() as tx:
            kind, _row = allocate_seat(tx, lic, user, ACTOR)
            assert kind == "allocated"
            assert tx.scalar(
                "SELECT COUNT(*) FROM license_allocations WHERE license_id = $1", lic
            ) == 1
            raise RuntimeError("caller rolls back")
        assert db.scalar(
            "SELECT COUNT(*) FROM license_allocations WHERE license_id = $1", lic
        ) == 0
        assert db.scalar(
            "SELECT COUNT(*) FROM audit_logs WHERE target_id = $1", lic
        ) == 0
    finally:
        _cleanup(db, marker, [lic])


# --- Ported Rust tests (backend/src/routes/licenses.rs) ---


def test_inactive_license_seat_assignment_rejected(db):
    """GL-INV-BE-05 (#346), ported from Rust `inactive_license_seat_assignment_rejected`."""
    marker = _marker()
    actor = _seed_user(db, marker, "actor")
    target = _seed_user(db, marker, "target")
    inactive = _seed_license(db, marker, "inactive", seats=5, active=False)
    active = _seed_license(db, marker, "active", seats=5, active=True)
    try:
        with pytest.raises(AppError) as exc:
            _alloc(db, inactive, target, actor)
        assert exc.value.status == 422
        assert "license is inactive" in exc.value.message
        assert db.scalar(
            "SELECT COUNT(*) FROM license_allocations WHERE license_id = $1", inactive
        ) == 0

        kind, row = _alloc(db, active, target, actor)
        assert kind == "allocated"
        assert row["user_id"] == target
    finally:
        _cleanup(db, marker, [inactive, active])


def test_concurrent_assign_on_last_seat_yields_one_success_one_conflict(db):
    """R3-OPS-23 (#252), ported from Rust
    `concurrent_assign_on_last_seat_yields_one_success_one_conflict`."""
    marker = _marker()
    actor = _seed_user(db, marker, "actor")
    licenses = []
    try:
        for round_ in range(5):
            lic = _seed_license(db, marker, f"ops23-{round_}", seats=1)
            licenses.append(lic)
            u1 = _seed_user(db, marker, f"a{round_}")
            u2 = _seed_user(db, marker, f"b{round_}")

            def attempt(user_id, lic=lic):
                try:
                    return ("ok", _alloc(db, lic, user_id, actor))
                except AppError as e:
                    return ("err", e)

            with ThreadPoolExecutor(max_workers=2) as pool:
                results = list(pool.map(attempt, [u1, u2]))
            oks = [r for r in results if r[0] == "ok"]
            errs = [r[1] for r in results if r[0] == "err"]
            assert len(oks) == 1, f"round {round_}: exactly one assign must win"
            assert oks[0][1][0] == "allocated"
            assert len(errs) == 1 and errs[0].status == 409, f"round {round_}"
            assert db.scalar(
                "SELECT COUNT(*) FROM license_allocations"
                " WHERE license_id = $1 AND revoked_at IS NULL",
                lic,
            ) == 1, f"round {round_}: seats_total=1 must never be exceeded"
    finally:
        _cleanup(db, marker, licenses)
