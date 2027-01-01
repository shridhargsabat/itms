-- Default theme: Opus for new users. Existing rows untouched.
ALTER TABLE users ALTER COLUMN theme SET DEFAULT 'opus-light';
