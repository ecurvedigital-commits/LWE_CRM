import { prisma } from "../config/prisma.js";
import { PERMISSIONS, ROLES } from "../config/permissions.js";

/**
 * Adds permissions introduced by a code update (e.g. ai.*) and grants them to the default roles that
 * have them in ROLES. Only new permissions are granted, so role changes an admin made are kept.
 * Runs at startup because production deploys do not re-run the seed.
 */
export async function syncNewPermissions() {
  const existing = new Set((await prisma.permission.findMany({ select: { key: true } })).map((p) => p.key));
  const added = Object.keys(PERMISSIONS).filter((key) => !existing.has(key));
  if (!added.length) return [];
  await prisma.permission.createMany({
    data: added.map((key) => ({ key, description: PERMISSIONS[key as keyof typeof PERMISSIONS] })),
    skipDuplicates: true,
  });
  const perms = await prisma.permission.findMany({ where: { key: { in: added } } });
  const roles = await prisma.role.findMany({ where: { key: { in: Object.keys(ROLES) } } });
  for (const role of roles) {
    const grant = perms.filter((p) => (ROLES[role.key].permissions as string[]).includes(p.key));
    if (grant.length) {
      await prisma.rolePermission.createMany({ data: grant.map((p) => ({ roleId: role.id, permissionId: p.id })), skipDuplicates: true });
    }
  }
  return added;
}
