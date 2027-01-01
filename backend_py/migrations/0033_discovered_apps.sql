-- 0033_discovered_apps.sql — Opus B1 (#442) discovered-apps register.
-- Software IT has found in use (shadow IT) that needs a verdict: approved,
-- blocked, in review, or not yet checked. Feeds the employee-portal
-- "Can I use this app?" check (GET /api/v1/apps/check).
-- monthly_cost is NUMERIC for exact money; the Rust model decodes f64 via a
-- ::double precision cast in SELECTs (sqlx f64 cannot decode NUMERIC —
-- see 0005/0008 notes).
CREATE TABLE discovered_apps (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    purpose TEXT NOT NULL DEFAULT '',
    uses_ai BOOLEAN NOT NULL DEFAULT FALSE,
    users_count INTEGER NOT NULL DEFAULT 0 CHECK (users_count >= 0),
    monthly_cost NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (monthly_cost >= 0),
    source TEXT NOT NULL DEFAULT 'Manual',
    risk TEXT NOT NULL DEFAULT 'MEDIUM' CHECK (risk IN ('HIGH', 'MEDIUM', 'LOW')),
    risk_note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'NEW' CHECK (status IN ('NEW', 'IN_REVIEW', 'APPROVED', 'BLOCKED')),
    owner_id UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_discovered_apps_status ON discovered_apps(status);
CREATE INDEX idx_discovered_apps_owner ON discovered_apps(owner_id);
