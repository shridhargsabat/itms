-- Opus B5 (#446): optional license seat-request link on tickets.
-- Portal seat requests (POST /api/v1/portal/tickets with license_id) and the
-- staff grant-seat loop (POST /api/v1/tickets/{id}/grant-seat) key off this.
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS license_id UUID REFERENCES licenses(id) ON DELETE SET NULL;
