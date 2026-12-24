import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import { env } from "../config/env.js";
import { logger } from "../config/logger.js";
import { loadAuthUser, verifyAccessToken } from "../middleware/auth.js";

let io: Server | null = null;

/**
 * Rooms:
 *  user:<id>      – events for one user (assignments, notifications, own leads)
 *  leads:all      – users allowed to see every lead (leads.read.all)
 *  inbox:all      – users who see every conversation
 *  inbox:pool     – everyone with inbox.read (unassigned conversations)
 *  dashboard      – users with dashboard.read (aggregate refresh pings, no PII)
 */
export function initSocket(server: HttpServer) {
  io = new Server(server, {
    path: "/socket.io",
    cors: { origin: env.corsOrigin, credentials: true },
  });

  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token as string | undefined;
      if (!token) return next(new Error("unauthorized"));
      const { sub } = verifyAccessToken(token);
      const user = await loadAuthUser(sub);
      if (!user) return next(new Error("unauthorized"));
      socket.data.user = user;
      next();
    } catch {
      next(new Error("unauthorized"));
    }
  });

  io.on("connection", (socket) => {
    const user = socket.data.user;
    socket.join(`user:${user.id}`);
    if (user.permissions.has("leads.read.all")) socket.join(["leads:all", "inbox:all"]);
    if (user.permissions.has("inbox.read")) socket.join("inbox:pool");
    if (user.permissions.has("dashboard.read")) socket.join("dashboard");
    if (user.permissions.has("automation.read")) socket.join("automations");
    logger.debug({ userId: user.id }, "socket connected");
  });
  return io;
}

const rooms = (...r: (string | null | undefined | false)[]) => [...new Set(r.filter(Boolean) as string[])];

export const realtime = {
  leadEvent(event: "lead:created" | "lead:updated" | "lead:status" | "lead:assigned" | "lead:deleted", lead: { id: string; ownerId?: string | null }, extra: Record<string, unknown> = {}) {
    if (!io) return;
    io.to(rooms("leads:all", lead.ownerId && `user:${lead.ownerId}`)).emit(event, { id: lead.id, ...extra });
    io.to("dashboard").emit("dashboard:refresh", { reason: event });
  },
  conversationEvent(event: "conversation:new" | "conversation:updated" | "message:new", conv: { id: string; assignedToId?: string | null; leadOwnerId?: string | null }, extra: Record<string, unknown> = {}) {
    if (!io) return;
    const target = conv.assignedToId ? rooms("inbox:all", `user:${conv.assignedToId}`, conv.leadOwnerId && `user:${conv.leadOwnerId}`) : rooms("inbox:pool");
    io.to(target).emit(event, { conversationId: conv.id, ...extra });
    // The dashboard shows unread conversations and the latest chats (aggregate ping only, no PII).
    if (event !== "conversation:updated" || extra.read) io.to("dashboard").emit("dashboard:refresh", { reason: event });
  },
  toUser(userId: string, event: string, payload: unknown) {
    io?.to(`user:${userId}`).emit(event, payload);
  },
  /** Automation runs, queue and approvals changed (counts and ids only, no patient data). */
  automationEvent(event: "automation:run" | "automation:approval" | "automation:queue", payload: Record<string, unknown>) {
    io?.to("automations").emit(event, payload);
  },
  dashboardRefresh(reason: string) {
    io?.to("dashboard").emit("dashboard:refresh", { reason });
  },
};
