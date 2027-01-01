-- Role master: role codes referenced by users.role become data; `tier` drives
-- RBAC (admin > staff > requester). Built-in roles are protected rows.
CREATE TABLE roles (
    code        VARCHAR(50)  PRIMARY KEY,
    name        VARCHAR(100) NOT NULL,
    description TEXT         NOT NULL DEFAULT '',
    tier        VARCHAR(20)  NOT NULL CHECK (tier IN ('admin','staff','requester')),
    is_system   BOOLEAN      NOT NULL DEFAULT FALSE,
    active      BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

INSERT INTO roles (code, name, description, tier, is_system) VALUES
 ('ADMIN',    'Administrator', 'Full access: users, masters, settings and all records.',            'admin',     TRUE),
 ('AGENT',    'Support Agent', 'Staff: manage tickets, assets, licenses and knowledge base.',       'staff',     TRUE),
 ('EMPLOYEE', 'Employee',      'Requester: own tickets, own assets, knowledge base read-only.',      'requester', TRUE);
