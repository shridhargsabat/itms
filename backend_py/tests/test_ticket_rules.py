"""Ported Rust tests from backend/src/routes/tickets.rs (test module at
1474-1742, R4 regression at 2232-2364) for the helpers that live in
``itms/shared/ticket_rules.py``. DB tests roll back via a sentinel exception
so the shared session database keeps no residue.
"""

import uuid

import psycopg
import pytest

from itms.db import Sql, jsonb
from itms.errors import AppError
from itms.shared.ticket_rules import (
    ALLOWED_PRIORITIES,
    ALLOWED_STATUSES,
    ALLOWED_TICKET_TYPES,
    MAX_DESCRIPTION_CHARS,
    TICKET_SELECT,
    ParsedFilters,
    TicketListParams,
    allowed_transitions,
    check_assignee,
    check_description_len,
    check_requester,
    ensure_visible,
    escape_like,
    in_canonical_or_masters,
    map_fk_violation,
    next_ticket_number,
    normalize_ticket_type,
    parse_filters,
    parse_list_limit,
    parse_list_offset,
    parse_order_asc,
    parse_overdue_filter,
    parse_sort_key,
    parse_status_filter,
    push_filter_clauses,
    push_order_by,
    push_visibility_scope,
    ticket_sort,
    validate_priority,
    validate_priority_db,
    validate_status_value,
    validate_ticket_type,
    validate_ticket_type_db,
    validate_ticket_type_update,
    validate_ticket_type_update_db,
)

ADMIN = uuid.UUID("00000000-0000-0000-0000-0000000000a1")
AGENT = uuid.UUID("00000000-0000-0000-0000-0000000000a2")
EMP = uuid.UUID("00000000-0000-0000-0000-0000000000a3")
OTHER = uuid.UUID("00000000-0000-0000-0000-0000000000a4")
INACTIVE = uuid.UUID("00000000-0000-0000-0000-0000000000a5")


class _Rollback(Exception):
    pass


def _err(fn, *args):
    with pytest.raises(AppError) as e:
        fn(*args)
    return e.value


def test_plan_exports_exist():
    import itms.shared.ticket_rules as m

    for name in (
        "ALLOWED_PRIORITIES", "ALLOWED_STATUSES", "ALLOWED_TICKET_TYPES",
        "TICKET_SELECT", "normalize_ticket_type", "validate_priority",
        "validate_ticket_type", "validate_ticket_type_update",
        "validate_status_value", "validate_priority_db",
        "validate_ticket_type_db", "validate_ticket_type_update_db",
        "push_visibility_scope", "ensure_visible", "map_fk_violation",
        "allowed_transitions", "next_ticket_number",
    ):
        assert hasattr(m, name), name
    assert ALLOWED_STATUSES == ("OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED")
    assert TICKET_SELECT.startswith("SELECT t.id, t.ticket_number")
    assert "FROM tickets t" in TICKET_SELECT and "t.license_id" in TICKET_SELECT


def test_normalize_ticket_type_defaults_and_maps_legacy():
    assert normalize_ticket_type(None) == "INCIDENT"
    assert normalize_ticket_type("") == "INCIDENT"
    assert normalize_ticket_type("  ") == "INCIDENT"
    assert normalize_ticket_type(" request ") == "SERVICE_REQUEST"
    assert normalize_ticket_type("change") == "CHANGE"


def test_priority_allowlist_normalizes_and_rejects_garbage():
    assert validate_priority("HIGH") == "HIGH"
    assert validate_priority("  high ") == "HIGH"
    assert validate_priority("MEDIUM ") == "MEDIUM"
    for bad in ("CRITICAL", "", "high!", "none"):
        err = _err(validate_priority, bad)
        assert err.status == 422, bad
    err = _err(validate_priority, "CRITICAL")
    assert err.message == "invalid priority: CRITICAL (expected one of: LOW, MEDIUM, HIGH, URGENT)"
    assert _err(validate_priority, " high! ").message.startswith("invalid priority: high!")


def test_ticket_type_allowlist_defaults_and_maps_legacy():
    assert validate_ticket_type(None) == "INCIDENT"
    assert validate_ticket_type("incident") == "INCIDENT"
    assert validate_ticket_type("REQUEST") == "SERVICE_REQUEST"
    assert validate_ticket_type("change") == "CHANGE"
    assert validate_ticket_type("problem") == "PROBLEM"
    # "" normalizes to INCIDENT (legacy default), so only truly unknown fail.
    assert validate_ticket_type("") == "INCIDENT"
    for bad in ("whatever", "INC"):
        err = _err(validate_ticket_type, bad)
        assert err.status == 422, bad
    err = _err(validate_ticket_type, "whatever")
    assert err.message == (
        "invalid ticket_type: WHATEVER (expected one of: "
        "INCIDENT, SERVICE_REQUEST, CHANGE, PROBLEM, ACCESS, OTHER)"
    )


def test_update_rejects_blank_ticket_type_but_ignores_absent():
    # R2-BE-11 (#144): None stays unchanged; blank is 422 (never a
    # silent reset to INCIDENT); valid values still normalize.
    assert validate_ticket_type_update(None) is None
    for bad in ("", "   ", "\t"):
        assert _err(validate_ticket_type_update, bad).status == 422
    assert validate_ticket_type_update("change") == "CHANGE"
    assert validate_ticket_type_update("REQUEST") == "SERVICE_REQUEST"
    assert _err(validate_ticket_type_update, "bogus").status == 422
    assert _err(validate_ticket_type_update, "").message == "ticket_type must not be empty"


def test_validate_status_value():
    assert validate_status_value(" open ") == "OPEN"
    err = _err(validate_status_value, "bogus")
    assert err.status == 422
    assert err.message == "invalid status: bogus (expected one of: OPEN, IN_PROGRESS, RESOLVED, CLOSED)"


def test_multi_status_filter_validates_each_entry():
    assert parse_status_filter("OPEN,IN_PROGRESS") == ["OPEN", "IN_PROGRESS"]
    assert parse_status_filter(" open , resolved ") == ["OPEN", "RESOLVED"]
    # empty segments are skipped, not errors
    assert parse_status_filter("OPEN,,CLOSED,") == ["OPEN", "CLOSED"]
    for bad in ("OPEN,BOGUS", "bogus"):
        assert _err(parse_status_filter, bad).status == 422


def test_list_limit_defaults_caps_and_escapes():
    assert parse_list_limit(None) == 100
    assert parse_list_limit("") == 100
    assert parse_list_limit("all") is None
    assert parse_list_limit(" ALL ") is None
    assert parse_list_limit("25") == 25
    assert parse_list_limit("9999") == 500
    for bad in ("0", "-5", "abc", "10x", "1_0"):
        assert _err(parse_list_limit, bad).status == 422, bad
    assert parse_list_offset(None) == 0
    assert parse_list_offset("40") == 40
    assert parse_list_offset("-3") == 0
    assert _err(parse_list_offset, "abc").status == 422
    assert _err(parse_list_limit, "0").message == "invalid limit: 0 (expected a positive integer or 'all')"


def test_be14_overdue_accepts_bool_forms_and_rejects_garbage():
    # R2-BE-14 (#161): ?overdue=maybe is 422, not axum 400.
    params = TicketListParams(overdue="maybe")
    assert params.overdue == "maybe"
    assert parse_overdue_filter(None) is False
    assert parse_overdue_filter("") is False
    assert parse_overdue_filter("   ") is False
    for yes in ("true", "TRUE", " True ", "1"):
        assert parse_overdue_filter(yes) is True, yes
    for no in ("false", "FALSE", " False ", "0"):
        assert parse_overdue_filter(no) is False, no
    for bad in ("maybe", "yes", "2", "truee", "on"):
        assert _err(parse_overdue_filter, bad).status == 422, bad
    assert _err(parse_overdue_filter, "maybe").message == (
        "invalid overdue: maybe (expected true, false, 1 or 0)"
    )


def test_sort_and_order_reject_garbage():
    assert parse_sort_key(None) == "t.created_at"
    assert parse_sort_key("priority") == ticket_sort("priority")
    assert parse_sort_key(" Priority ") == ticket_sort("priority")
    assert _err(parse_sort_key, "sla").status == 422
    assert parse_order_asc(None) is False
    assert parse_order_asc("asc") is True
    assert parse_order_asc("ASC") is True
    assert parse_order_asc("desc") is False
    assert _err(parse_order_asc, "sideways").status == 422


def test_ux12_sla_due_at_sort_key_accepted():
    # UX-12 (#186): the Tickets.tsx sibling writes ?sort=sla_due_at — the
    # key must resolve (case-insensitively, like every other key) and show
    # up in the 422 allowlist message; near-misses still 422.
    assert parse_sort_key("sla_due_at") == "t.sla_due_at"
    assert parse_sort_key("SLA_DUE_AT") == "t.sla_due_at"
    assert parse_sort_key(" Sla_Due_At ") == "t.sla_due_at"
    assert ticket_sort("sla_due_at") == "t.sla_due_at"
    for bad in ("sla", "sla_due", "due_at", "sla-due-at"):
        err = _err(parse_sort_key, bad)
        assert err.status == 422, bad
        assert "sla_due_at" in err.message, err.message


def test_ux12_sla_due_at_orders_nulls_last_both_directions():
    def order_by_for(key, asc):
        q = Sql("SELECT 1")
        push_order_by(q, parse_sort_key(key), asc)
        return q.text

    assert order_by_for("sla_due_at", True) == (
        "SELECT 1 ORDER BY t.sla_due_at ASC NULLS LAST, t.created_at DESC"
    )
    assert order_by_for("sla_due_at", False) == (
        "SELECT 1 ORDER BY t.sla_due_at DESC NULLS LAST, t.created_at DESC"
    )
    for key in ("created_at", "priority", "title", "status", "ticket_number", "ticket_type", "updated_at"):
        for asc in (True, False):
            sql = order_by_for(key, asc)
            assert "NULLS" not in sql, (key, asc, sql)
            assert sql.endswith(", t.created_at DESC"), sql


def test_like_escapes_wildcards_and_caps_length():
    assert escape_like("printer") == "printer"
    assert escape_like("100%_x\\y") == "100\\%\\_x\\\\y"
    assert escape_like("%") == "\\%"
    assert len(escape_like("a" * 500)) == 200


def test_canonical_or_masters_membership():
    assert in_canonical_or_masters("HIGH", ALLOWED_PRIORITIES, [])
    assert in_canonical_or_masters("PROBLEM", ALLOWED_TICKET_TYPES, ["INCIDENT"])
    assert in_canonical_or_masters("CUSTOM", ALLOWED_PRIORITIES, ["CUSTOM"])
    assert not in_canonical_or_masters("NOPE", ALLOWED_PRIORITIES, [])
    assert not in_canonical_or_masters("NOPE", ALLOWED_PRIORITIES, ["HIGH"])


def test_description_cap_is_4000_chars():
    # GL-CT-06 (#346): the 4000-char cap constant mirrors the frontend cap.
    assert MAX_DESCRIPTION_CHARS == 4000
    check_description_len("x" * MAX_DESCRIPTION_CHARS)
    check_description_len("é" * MAX_DESCRIPTION_CHARS)
    for over in (MAX_DESCRIPTION_CHARS + 1, MAX_DESCRIPTION_CHARS + 100):
        err = _err(check_description_len, "x" * over)
        assert err.status == 422, over
        assert f"exceeds {MAX_DESCRIPTION_CHARS} characters" in err.message
    assert _err(check_description_len, "é" * (MAX_DESCRIPTION_CHARS + 1)).status == 422


def test_two_step_resolution_stays_rejected():
    # TBE-35: direct OPEN→RESOLVED / IN_PROGRESS→CLOSED jumps stay illegal.
    assert "RESOLVED" not in allowed_transitions("OPEN")
    assert "CLOSED" not in allowed_transitions("IN_PROGRESS")
    assert "OPEN" in allowed_transitions("CLOSED")
    assert allowed_transitions("OPEN") == ("IN_PROGRESS", "CLOSED")
    assert allowed_transitions("IN_PROGRESS") == ("RESOLVED", "OPEN")
    assert allowed_transitions("RESOLVED") == ("CLOSED", "OPEN")
    assert allowed_transitions("BOGUS") == ()


def test_parse_filters_normalizes_and_wraps_search():
    f = parse_filters(TicketListParams(
        status=" open ,resolved ", priority=" high ",
        ticket_type="request", overdue="true", search=" 100%_x ",
    ))
    assert f.statuses == ["OPEN", "RESOLVED"]
    assert f.priority == "HIGH"
    assert f.ticket_type == "SERVICE_REQUEST"
    assert f.overdue is True
    assert f.search_like == "%100\\%\\_x%"
    empty = parse_filters(TicketListParams())
    assert empty.statuses == [] and empty.priority is None
    assert empty.ticket_type is None and empty.overdue is False and empty.search_like is None


def test_push_visibility_scope_shape():
    q = Sql("SELECT 1 WHERE ")
    push_visibility_scope(q, "t", OTHER)
    assert q.args == [OTHER, OTHER, OTHER, str(OTHER)]
    assert "(t.requester_id = $1 OR t.assignee_id = $2 OR EXISTS " in q.text
    assert "c.mentions ? $4" in q.text and q.text.endswith(")))")


def test_push_filter_clauses_service_request_and_empty():
    q = Sql("SELECT 1 WHERE ")
    push_filter_clauses(q, ParsedFilters(), None)
    assert q.text == "SELECT 1 WHERE 1 = 1" and q.args == []

    q = Sql("SELECT 1 WHERE ")
    push_filter_clauses(
        q,
        ParsedFilters(statuses=["OPEN"], ticket_type="SERVICE_REQUEST", overdue=True),
        None,
    )
    assert "t.status = ANY($1)" in q.text and q.args == [["OPEN"]]
    assert "t.ticket_type IN ('SERVICE_REQUEST', 'REQUEST')" in q.text
    assert "t.sla_due_at IS NOT NULL AND t.sla_due_at < NOW()" in q.text


class _FakeDiag:
    constraint_name = "tickets_requester_id_fkey"
    message_primary = "insert or update violates foreign key"


class _FakeDbErr(Exception):
    sqlstate = "23503"
    diag = _FakeDiag()


def test_map_fk_violation_maps_fk_and_other_errors():
    mapped = map_fk_violation(_FakeDbErr())
    assert (mapped.status, mapped.message) == (422, "referenced user or asset no longer exists")

    class _Other(Exception):
        sqlstate = "42P01"

    mapped = map_fk_violation(_Other())
    assert (mapped.status, mapped.message) == (500, "internal server error")

    class _ConstraintOnly(Exception):
        sqlstate = None
        diag = _FakeDiag()

    assert map_fk_violation(_ConstraintOnly()).status == 422


def test_validate_db_canonical_and_masters(db):
    assert validate_priority_db(db, " high ") == "HIGH"
    assert validate_ticket_type_db(db, None) == "INCIDENT"
    assert validate_ticket_type_db(db, "REQUEST") == "SERVICE_REQUEST"
    assert validate_ticket_type_update_db(db, None) is None
    assert _err(validate_priority_db, db, "NOPE").status == 422
    assert _err(validate_ticket_type_db, db, "NOPE").status == 422
    assert _err(validate_ticket_type_update_db, db, "  ").message == "ticket_type must not be empty"

    # An active masters code also passes (GL-CT-05); rolled back afterwards.
    with pytest.raises(_Rollback), db.begin() as tx:
        tx.execute(
            "INSERT INTO lookup_options (family, code, label) VALUES ($1, $2, $3)",
            "ticket_priority", "CUSTOM", "Custom",
        )
        tx.execute(
            "INSERT INTO lookup_options (family, code, label) VALUES ($1, $2, $3)",
            "ticket_type", "CUSTOMT", "Custom T",
        )
        assert validate_priority_db(tx, "custom") == "CUSTOM"
        assert validate_ticket_type_db(tx, "customt") == "CUSTOMT"
        assert validate_ticket_type_update_db(tx, "customt") == "CUSTOMT"
        raise _Rollback
    assert not db.scalar(
        "SELECT EXISTS(SELECT 1 FROM lookup_options WHERE code = 'CUSTOM')"
    )


def test_check_requester_and_assignee(db):
    check_requester(db, EMP)
    check_assignee(db, AGENT)
    check_assignee(db, ADMIN)
    assert _err(check_requester, db, uuid.uuid4()).message == "requester not found"
    assert _err(check_requester, db, INACTIVE).message == "requester is inactive"
    assert _err(check_assignee, db, uuid.uuid4()).message == "assignee not found"
    assert _err(check_assignee, db, INACTIVE).message == "assignee is inactive"
    err = _err(check_assignee, db, EMP)
    assert err.status == 422
    assert err.message == "assignee must be an IT support engineer or admin"


def _seed_mentioned_ticket(tx, tag: str):
    tid = tx.scalar(
        "INSERT INTO tickets (ticket_number, title, description, requester_id) "
        "VALUES ($1, 'f12 mentioned ticket', 'd', $2) RETURNING id",
        f"INC-F12{tag}", EMP,
    )
    tx.execute(
        "INSERT INTO ticket_comments (ticket_id, author_id, body, mentions) VALUES ($1, $2, $3, $4)",
        tid, AGENT, "you were mentioned here", jsonb([str(OTHER)]),
    )
    return tid


def test_ensure_visible_mentioned_passes_outsider_404(db):
    # R4-BE-01/R4-BE-02 (#315/#316): mentioned non-participant can view;
    # unrelated outsider gets 404; staff always pass.
    with pytest.raises(_Rollback), db.begin() as tx:
        tid = _seed_mentioned_ticket(tx, "A1")
        ensure_visible(tx, tid, OTHER, "EMPLOYEE")  # mentioned
        ensure_visible(tx, tid, EMP, "EMPLOYEE")  # requester
        ensure_visible(tx, tid, AGENT, "AGENT")  # staff
        err = _err(ensure_visible, tx, tid, uuid.uuid4(), "EMPLOYEE")
        assert err.status == 404 and err.message == "ticket not found"
        raise _Rollback
    assert db.scalar("SELECT count(*) FROM tickets WHERE ticket_number = 'INC-F12A1'") == 0


def test_visibility_scope_list_includes_mentioned_excludes_outsider(db):
    # List scoping stays consistent with ensure_visible (R4 regression).
    with pytest.raises(_Rollback), db.begin() as tx:
        tid = _seed_mentioned_ticket(tx, "B2")

        def listed(actor):
            q = Sql(TICKET_SELECT + " WHERE t.ticket_number = ").bind("INC-F12B2").push(" AND ")
            push_filter_clauses(q, ParsedFilters(), actor)
            return [r["id"] for r in tx.fetch_all(q.text, *q.args)]

        assert listed(OTHER) == [tid]
        assert listed(EMP) == [tid]
        assert listed(uuid.uuid4()) == []
        raise _Rollback


def test_next_ticket_number_uses_max_suffix_not_count(db):
    with pytest.raises(_Rollback), db.begin() as tx:
        # Shared session DB: earlier tests may have committed tickets with
        # arbitrarily large numeric suffixes, so seed relative to the
        # current table max instead of assuming a fresh table. The gap
        # (base+2, base+4) still distinguishes MAX+1 from COUNT+1.
        base = tx.scalar(
            "SELECT COALESCE(MAX((substring(ticket_number FROM '([0-9]+)$'))::bigint), COUNT(*)) "
            "FROM tickets",
        )
        for n in (base + 2, base + 4):
            tx.execute(
                "INSERT INTO tickets (ticket_number, title, description, requester_id) "
                "VALUES ($1, 'f12 numbering', 'd', $2)",
                f"INC-{n:04d}", EMP,
            )
        assert next_ticket_number(tx) == f"INC-{base + 5:04d}"
        raise _Rollback


def test_map_fk_violation_real_postgres_error(db):
    err = None
    try:
        with db.begin() as tx:
            tx.execute(
                "INSERT INTO tickets (ticket_number, title, description, requester_id) "
                "VALUES ('INC-F12FK', 'x', 'd', $1)",
                uuid.uuid4(),
            )
    except psycopg.errors.ForeignKeyViolation as e:
        err = e
    assert err is not None
    mapped = map_fk_violation(err)
    assert (mapped.status, mapped.message) == (422, "referenced user or asset no longer exists")
    assert db.scalar("SELECT count(*) FROM tickets WHERE ticket_number = 'INC-F12FK'") == 0
