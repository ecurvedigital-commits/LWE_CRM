INSERT INTO "Permission" ("id", "key", "description")
VALUES ('audit_delete_permission', 'audit.delete', 'Delete selected audit log entries')
ON CONFLICT ("key") DO UPDATE SET "description" = EXCLUDED."description";

INSERT INTO "RolePermission" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "Role" r
CROSS JOIN "Permission" p
WHERE r."key" IN ('SUPER_ADMIN', 'ADMIN')
  AND p."key" = 'audit.delete'
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
