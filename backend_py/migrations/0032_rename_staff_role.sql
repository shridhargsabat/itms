-- Staff-tier built-in role display name: "Support Agent" → "IT Support Engineer".
-- Internal code stays AGENT (users.role / RBAC unchanged). Idempotent.
UPDATE roles
   SET name        = 'IT Support Engineer',
       description = 'IT Support: manage tickets, assets, licenses and knowledge base.',
       updated_at  = NOW()
 WHERE code = 'AGENT' AND is_system;
