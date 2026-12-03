import type { Request } from "express";
import type { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { logger } from "../config/logger.js";

export async function audit(req: Request | null, action: string, entity: string, entityId?: string | null, changes?: unknown) {
  try {
    await prisma.auditLog.create({
      data: {
        userId: req?.user?.id,
        action,
        entity,
        entityId: entityId ?? undefined,
        changes: (changes ?? undefined) as Prisma.InputJsonValue | undefined,
        ip: req?.ip,
        userAgent: req?.get("user-agent")?.slice(0, 255),
      },
    });
  } catch (err) {
    logger.warn({ err }, "Failed to write audit log");
  }
}
