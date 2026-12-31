"""Seed the ITMS database with demo data.

Usage: DATABASE_URL=postgres://itms:***@localhost:5432/itms python -m tools.seed

Port of backend/src/bin/seed.rs: truncates, then inserts 5 users, 10 assets,
5 tickets and 4 CI relationships, printing row counts per table at the end.
Unlike the Rust tool, this refuses to run unless ITMS_ALLOW_TRUNCATE=yes
is set in the environment (checked before the database is touched).
"""

import os
import sys
import uuid
from datetime import date
from pathlib import Path

import psycopg
from argon2.exceptions import HashingError

from itms.db import SESSION_OPTIONS, jsonb
from itms.security import hash_password

# Demo password for every seeded user (documented on the login page).
# Mirrors seed.rs:20 `const DEMO_PASSWORD: &str = "demo1234";` — a hardcoded
# const in the Rust source, not read from the environment.
DEMO_PASSWORD = "demo1234"


def _load_dotenv() -> None:
    """Load KEY=VALUE lines from ./.env into environ without overwriting.

    Mirrors seed.rs's `dotenv().ok()`. Deviation: only the current directory
    is searched (dotenvy also walks ancestors); walking up from backend_py/
    would pick up the repo-root .env of a live deploy checkout.
    """
    path = Path.cwd() / ".env"
    try:
        lines = path.read_text().splitlines()
    except OSError:
        return
    for line in lines:
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key, value = key.strip(), value.strip().strip("'\"")
        if key and key not in os.environ:
            os.environ[key] = value


def insert_user(conn: psycopg.Connection, email: str, name: str, role: str,
                department: str) -> uuid.UUID:
    try:
        password_hash = hash_password(DEMO_PASSWORD)
    except HashingError as e:
        raise RuntimeError(f"hash failed: {e}") from e
    return conn.execute(
        "INSERT INTO users (email, name, role, department, password_hash)"
        " VALUES (%s, %s, %s, %s, %s) RETURNING id",
        (email, name, role, department, password_hash),
    ).fetchone()[0]


def insert_asset(conn: psycopg.Connection, asset_tag: str, name: str, category: str,
                 serial_number: str, status: str,
                 assigned_to_user_id: uuid.UUID | None, specs: dict,
                 purchase_date: date | None, warranty_expiry: date | None) -> uuid.UUID:
    return conn.execute(
        "INSERT INTO assets (asset_tag, name, category, serial_number, status,"
        " assigned_to_user_id, specs, purchase_date, warranty_expiry)"
        " VALUES (%s, %s, %s, %s, %s, %s::uuid, %s, %s::date, %s::date) RETURNING id",
        (asset_tag, name, category, serial_number, status, assigned_to_user_id,
         jsonb(specs), purchase_date, warranty_expiry),
    ).fetchone()[0]


def insert_ticket(conn: psycopg.Connection, ticket_number: str, title: str,
                  description: str, ticket_type: str, priority: str, status: str,
                  requester_id: uuid.UUID, assignee_id: uuid.UUID | None,
                  asset_id: uuid.UUID | None) -> uuid.UUID:
    return conn.execute(
        "INSERT INTO tickets (ticket_number, title, description, ticket_type, priority,"
        " status, requester_id, assignee_id, asset_id)"
        " VALUES (%s, %s, %s, %s, %s, %s, %s::uuid, %s::uuid, %s::uuid) RETURNING id",
        (ticket_number, title, description, ticket_type, priority, status,
         requester_id, assignee_id, asset_id),
    ).fetchone()[0]


def insert_relationship(conn: psycopg.Connection, parent_asset_id: uuid.UUID,
                        child_asset_id: uuid.UUID, relationship_type: str) -> None:
    conn.execute(
        "INSERT INTO ci_relationships (parent_asset_id, child_asset_id, relationship_type)"
        " VALUES (%s::uuid, %s::uuid, %s)",
        (parent_asset_id, child_asset_id, relationship_type),
    )


def run(conn: psycopg.Connection) -> None:
    print("Clearing existing data...")
    conn.execute(
        "TRUNCATE audit_logs, ci_relationships, tickets, assets, users RESTART IDENTITY CASCADE"
    )

    # ------------------------------------------------------------------ users
    admin_id = insert_user(conn, "admin@itms.local", "IT Admin", "ADMIN", "IT")
    agent1_id = insert_user(conn, "agent1@itms.local", "Support Lead", "AGENT", "IT")
    agent2_id = insert_user(conn, "agent2@itms.local", "Support Lead", "AGENT", "IT")
    emp_id = insert_user(conn, "emp@itms.local", "Finance Employee", "EMPLOYEE", "Finance")
    # demo login (#87) needs a real user — the endpoint looks it up by
    # DEMO_LOGIN_EMAIL. Fresh seeds must include it or the demo button 404s.
    insert_user(conn, "demo@itms.local", "Demo User", "EMPLOYEE", "IT")

    # ----------------------------------------------------------------- assets
    # 2 LAPTOP, 1 DESKTOP, 4 SERVER (2 physical + 2 app hosts for the CMDB
    # graph), 1 NETWORK_DEVICE (switch), 1 MONITOR, 1 LICENSE.
    laptop1_id = insert_asset(
        conn, "AST-0001", "Dell Latitude 5440", "LAPTOP", "SN-DELL-5440-001",
        "ASSIGNED", emp_id,
        {"cpu": "Intel Core i5-1345U", "ram_gb": 16, "storage_gb": 512, "os": "Windows 11 Pro"},
        date(2025, 3, 10), date(2028, 3, 10),
    )
    insert_asset(
        conn, "AST-0002", "MacBook Pro 14", "LAPTOP", "SN-APL-MBP14-002", "ASSIGNED",
        agent1_id,
        {"cpu": "Apple M3 Pro", "ram_gb": 18, "storage_gb": 512, "os": "macOS Sequoia"},
        date(2025, 6, 1), date(2028, 6, 1),
    )
    desktop1_id = insert_asset(
        conn, "AST-0003", "HP EliteDesk 800 G9", "DESKTOP", "SN-HP-800G9-003",
        "ASSIGNED", admin_id,
        {"cpu": "Intel Core i7-13700", "ram_gb": 32, "storage_gb": 1024, "os": "Ubuntu 24.04"},
        date(2024, 11, 15), date(2027, 11, 15),
    )
    server1_id = insert_asset(
        conn, "AST-0004", "ProLiant DL380 Gen11", "SERVER", "SN-HPE-DL380-004",
        "IN_STOCK", None,
        {"cpu": "2x Xeon Gold 6430", "ram_gb": 256, "storage_gb": 4800,
         "rack": "R1-U12", "role": "application host"},
        date(2025, 1, 20), date(2028, 1, 20),
    )
    server2_id = insert_asset(
        conn, "AST-0005", "PowerEdge R760", "SERVER", "SN-DELL-R760-005", "IN_STOCK", None,
        {"cpu": "2x Xeon Gold 6430", "ram_gb": 512, "storage_gb": 9600,
         "rack": "R1-U14", "role": "database host"},
        date(2025, 1, 20), date(2028, 1, 20),
    )
    switch1_id = insert_asset(
        conn, "AST-0006", "Catalyst 9300-48P", "NETWORK_DEVICE", "SN-CSCO-C9300-006",
        "MAINTENANCE", None, {"ports": 48, "poe": True},
        date(2024, 9, 5), date(2027, 9, 5),
    )
    monitor1_id = insert_asset(
        conn, "AST-0007", "Dell UltraSharp U2723QE", "MONITOR", "SN-DELL-U2723-007",
        "RETIRED", None, {"screen_size_in": 27, "resolution": "3840x2160"},
        date(2021, 5, 12), date(2024, 5, 12),
    )
    license1_id = insert_asset(
        conn, "AST-0008", "Adobe Creative Cloud - Team", "LICENSE", "LIC-ADOBE-CC-008",
        "IN_STOCK", None, {"seats": 10, "expiry": "2026-12-31"}, None, None,
    )
    # App-layer CIs for the CMDB graph (web-server RUNS_ON server-01 etc.).
    web_server_id = insert_asset(
        conn, "AST-0009", "Web Server (nginx)", "SERVER", "SN-APP-WEB-009", "IN_STOCK", None,
        {"cpu": "4 vCPU", "ram_gb": 8, "storage_gb": 100, "rack": "virtual",
         "role": "web server"},
        date(2025, 2, 1), date(2028, 2, 1),
    )
    db_server_id = insert_asset(
        conn, "AST-0010", "DB Server (PostgreSQL)", "SERVER", "SN-APP-DB-010", "IN_STOCK",
        None,
        {"cpu": "8 vCPU", "ram_gb": 32, "storage_gb": 500, "rack": "virtual",
         "role": "database server"},
        date(2025, 2, 1), date(2028, 2, 1),
    )

    # ----------------------------------------------------------------- tickets
    # 2 INCIDENT, 2 SERVICE_REQUEST, 1 CHANGE; OPEN/IN_PROGRESS/RESOLVED;
    # LOW/MEDIUM/HIGH/URGENT mix. Tickets #1 and #2 link to assets that are
    # assigned to their requester (requester-asset badge demo).
    insert_ticket(
        conn, "INC-0001", "Laptop won't boot after OS update",
        "Employee's Dell Latitude 5440 fails to reach the login screen since"
        " yesterday's update.",
        "INCIDENT", "HIGH", "IN_PROGRESS", emp_id, agent1_id, laptop1_id,
    )
    insert_ticket(
        conn, "INC-0002", "Desktop extremely slow - urgent",
        "IT Admin's desktop takes 10+ minutes to respond. Needs immediate attention.",
        "INCIDENT", "URGENT", "OPEN", admin_id, agent1_id, desktop1_id,
    )
    insert_ticket(
        conn, "INC-0003", "Replacement monitor requested",
        "Monitor shows flickering lines; user requests a replacement unit.",
        "SERVICE_REQUEST", "LOW", "RESOLVED", emp_id, agent2_id, monitor1_id,
    )
    insert_ticket(
        conn, "INC-0004", "License seat request for design tool",
        "Support team needs 2 additional Adobe Creative Cloud seats.",
        "SERVICE_REQUEST", "MEDIUM", "OPEN", agent1_id, agent2_id, license1_id,
    )
    insert_ticket(
        conn, "INC-0005", "Schedule OS patching for Server-01",
        "Plan maintenance window to apply security patches to the application host.",
        "CHANGE", "MEDIUM", "IN_PROGRESS", admin_id, agent1_id, server1_id,
    )

    # -------------------------------------------------------- ci_relationships
    # Direction is parent -> child (downstream). CONNECTS_TO edges point from
    # the switch to each server so impact(switch-01) = server-01 + server-02
    # at depth 1.
    insert_relationship(conn, web_server_id, server1_id, "RUNS_ON")
    insert_relationship(conn, db_server_id, server2_id, "RUNS_ON")
    insert_relationship(conn, switch1_id, server1_id, "CONNECTS_TO")
    insert_relationship(conn, switch1_id, server2_id, "CONNECTS_TO")

    # ------------------------------------------------------------------ report
    print("Seeding complete. Row counts:")
    print(f"  users: {conn.execute('SELECT COUNT(*) FROM users').fetchone()[0]}")
    print(f"  assets: {conn.execute('SELECT COUNT(*) FROM assets').fetchone()[0]}")
    print(f"  tickets: {conn.execute('SELECT COUNT(*) FROM tickets').fetchone()[0]}")
    print(
        "  ci_relationships:"
        f" {conn.execute('SELECT COUNT(*) FROM ci_relationships').fetchone()[0]}"
    )
    print(f"  audit_logs: {conn.execute('SELECT COUNT(*) FROM audit_logs').fetchone()[0]}")
    # Intentional public demo credential printed for Rust parity (seed.rs:284):
    # the seeded demo accounts are public by design, so this is not a secret leak.
    # codeql[py/clear-text-logging-sensitive-data]
    print(f"Login credentials (all users): {DEMO_PASSWORD}")  # codeql[py/clear-text-logging-sensitive-data]


def main() -> int:
    _load_dotenv()
    if os.environ.get("ITMS_ALLOW_TRUNCATE") != "yes":
        print(
            "refusing to run: seed truncates audit_logs, ci_relationships, tickets,"
            " assets and users; set ITMS_ALLOW_TRUNCATE=yes to confirm",
            file=sys.stderr,
        )
        return 1
    database_url = os.environ.get("DATABASE_URL")
    if not database_url:
        print("DATABASE_URL is not set", file=sys.stderr)
        return 1
    try:
        with psycopg.connect(database_url, autocommit=True,
                             options=SESSION_OPTIONS) as conn:
            run(conn)
    except (psycopg.Error, RuntimeError) as e:
        print(f"seed failed: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
