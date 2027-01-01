-- 0035_onboarding_task_license.sql — Opus B4 (#445) lifecycle write-through.
-- Optional license link per onboarding task: completing a LICENSE task
-- allocates (joiner) or revokes (leaver) the seat on this license.
ALTER TABLE onboarding_tasks ADD COLUMN IF NOT EXISTS license_id UUID REFERENCES licenses(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_onboarding_tasks_license ON onboarding_tasks (license_id);
