-- 0034_license_last_used.sql — Opus B2 (#443) insights savings honesty.
-- Nullable last-used timestamp per seat allocation. Existing rows stay
-- NULL (no backfill): insights must then describe aging seats as
-- "assigned >60 days ago" (savings_basis "assigned"), never "unused".
ALTER TABLE license_allocations ADD COLUMN IF NOT EXISTS last_used_at TIMESTAMPTZ NULL;
