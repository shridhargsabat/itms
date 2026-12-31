INSERT INTO users (id, email, name, role, department, active, password_hash)
SELECT id::uuid, email, name, role, 'IT', active,
       '$argon2id$v=19$m=19456,t=2,p=1$l/ODILCbmSkDIH+IZpJMXA$mZFQLW4fl906Gi01wc6ZKKiakkmx6vRXJlXfeiMGvSM'
FROM (VALUES
  ('00000000-0000-0000-0000-0000000000a1', 'admin@parity.example',    'Ada Admin',    'ADMIN',    TRUE),
  ('00000000-0000-0000-0000-0000000000a2', 'agent@parity.example',    'Gus Agent',    'AGENT',    TRUE),
  ('00000000-0000-0000-0000-0000000000a3', 'emp@parity.example',      'Eve Employee', 'EMPLOYEE', TRUE),
  ('00000000-0000-0000-0000-0000000000a4', 'other@parity.example',    'Oli Other',    'EMPLOYEE', TRUE),
  ('00000000-0000-0000-0000-0000000000a5', 'inactive@parity.example', 'Ina Inactive', 'EMPLOYEE', FALSE),
  ('00000000-0000-0000-0000-0000000000a6', 'demo@itms.local',         'Demo User',    'EMPLOYEE', TRUE)
) AS v(id, email, name, role, active);

INSERT INTO sessions (user_id, token_hash, expires_at)
SELECT u::uuid, encode(sha256(repeat(c, 64)::bytea), 'hex'), NOW() + INTERVAL '7 days'
FROM (VALUES
  ('00000000-0000-0000-0000-0000000000a1', 'a'),
  ('00000000-0000-0000-0000-0000000000a2', 'b'),
  ('00000000-0000-0000-0000-0000000000a3', 'c'),
  ('00000000-0000-0000-0000-0000000000a4', 'd')
) AS s(u, c);
