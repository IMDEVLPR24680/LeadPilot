-- Phase 5 decision 1.3: campaign managers manage automation rules.
-- Existing installs get this grant once here (the seed only adds permissions that are new
-- in a release, so an admin's later removal sticks). Fresh installs get it from the seed.
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "roles" r, "permissions" p
WHERE r."slug" = 'campaign_manager' AND p."key" = 'automation:manage'
ON CONFLICT DO NOTHING;
