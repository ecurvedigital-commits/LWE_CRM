import { prisma } from "../config/prisma.js";
import { realtime } from "../realtime/socket.js";

export async function notify(userId: string | null | undefined, n: { type: string; title: string; body?: string; link?: string }) {
  if (!userId) return;
  const row = await prisma.notification.create({ data: { userId, ...n } });
  realtime.toUser(userId, "notification", row);
}

export async function notifyPermissionHolders(perm: string, n: { type: string; title: string; body?: string; link?: string }, excludeUserId?: string) {
  const users = await prisma.user.findMany({
    where: { isActive: true, role: { permissions: { some: { permission: { key: perm } } } }, ...(excludeUserId ? { id: { not: excludeUserId } } : {}) },
    select: { id: true },
  });
  await Promise.all(users.map((u) => notify(u.id, n)));
}
