-- 0028_sla_started_at.sql — R4-LG-01 (#322): persist the SLA window anchor.
-- Previously sla_due_at was recomputed from created_at on every status
-- advance / priority change, so a reopened ticket reset to
-- created_at + policy hours on the next recompute (instantly OVERDUE).
-- sla_started_at is the start of the current SLA window: set at create
-- (= created_at), reset at reopen (= reopen time), preserved across
-- OPEN -> IN_PROGRESS and priority changes while OPEN/IN_PROGRESS.
-- Backfill-safe: existing OPEN/IN_PROGRESS rows derive the anchor from
-- their current sla_due_at minus the current priority's policy hours
-- (rules in sla.rs); every other row anchors at created_at (a later
-- reopen overwrites it anyway). No rows are deleted or re-stated.
ALTER TABLE tickets
    ADD COLUMN sla_started_at TIMESTAMPTZ;

UPDATE tickets
SET sla_started_at = CASE
    WHEN status IN ('OPEN', 'IN_PROGRESS') AND sla_due_at IS NOT NULL AND priority = 'URGENT'
        THEN sla_due_at - INTERVAL '4 hours'
    WHEN status IN ('OPEN', 'IN_PROGRESS') AND sla_due_at IS NOT NULL AND priority = 'HIGH'
        THEN sla_due_at - INTERVAL '8 hours'
    WHEN status IN ('OPEN', 'IN_PROGRESS') AND sla_due_at IS NOT NULL AND priority = 'MEDIUM'
        THEN sla_due_at - INTERVAL '24 hours'
    WHEN status IN ('OPEN', 'IN_PROGRESS') AND sla_due_at IS NOT NULL AND priority = 'LOW'
        THEN sla_due_at - INTERVAL '72 hours'
    ELSE created_at
END;
