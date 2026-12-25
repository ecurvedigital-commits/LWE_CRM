import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { logger } from "../config/logger.js";
import { prisma } from "../config/prisma.js";
import { fetchWhatsAppMedia } from "../integrations/whatsapp.js";
import { uploadDir } from "../middleware/upload.js";
import { getCredentials } from "./integration.service.js";
import { enqueueJob } from "./job-queue.service.js";
import { defineAutomationJob } from "./automation/jobs.js";
import { AUTO_PREFIX } from "./automation/queue.js";

/**
 * Meta deletes media received in a webhook after 7 days, so the CRM keeps its own copy of every photo, voice note,
 * video and document. Copies sit in the private upload folder and are only served through the authorised media route.
 */
const KEPT_BY_META_MS = 7 * 24 * 3_600_000;
const copyPath = (mediaId: string) => path.join(uploadDir, `wa-${crypto.createHash("sha256").update(mediaId).digest("hex")}`);

export async function loadWhatsAppMedia(mediaId: string): Promise<{ buffer: Buffer; mimeType?: string }> {
  const file = copyPath(mediaId);
  try {
    return { buffer: await fs.readFile(file) };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const { creds } = await getCredentials("WHATSAPP");
  const media = await fetchWhatsAppMedia(creds, mediaId);
  try {
    // Written aside first: a crash never leaves half a file behind under the real name.
    const partial = `${file}.${crypto.randomUUID()}.part`;
    await fs.writeFile(partial, media.buffer);
    await fs.rename(partial, file);
  } catch (e) {
    logger.error({ error: (e as Error).message }, "Could not keep a copy of WhatsApp media");
  }
  return media;
}

/** Queues a copy of every WhatsApp file Meta still has. Each file is queued once. */
export async function scanWhatsAppMedia(now = new Date()) {
  const messages = await prisma.message.findMany({
    where: { kind: "MEDIA", createdAt: { gte: new Date(now.getTime() - KEPT_BY_META_MS) }, conversation: { channel: "WHATSAPP" } },
    select: { attachments: true },
  });
  const ids = new Set(messages.flatMap((m) => (Array.isArray(m.attachments) ? (m.attachments as { providerMediaId?: string }[]) : []).map((a) => a?.providerMediaId)).filter((id): id is string => !!id));
  if (!ids.size) return 0;
  const key = (id: string) => `wa_media:${id}`;
  const known = new Set((await prisma.job.findMany({ where: { idempotencyKey: { in: [...ids].map(key) } }, select: { idempotencyKey: true } })).map((j) => j.idempotencyKey));
  const fresh = [...ids].filter((id) => !known.has(key(id)));
  for (const id of fresh) await enqueueJob(`${AUTO_PREFIX}wa_media`, { mediaId: id }, { idempotencyKey: key(id) });
  return fresh.length;
}

export function registerWhatsAppMediaJob() {
  defineAutomationJob<{ mediaId: string }>("wa_media", true, async (p) => ({ bytes: (await loadWhatsAppMedia(p.mediaId)).buffer.length }));
}
