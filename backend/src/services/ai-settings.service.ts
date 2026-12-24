import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import type { AiMode } from "@prisma/client";
import { ApiError } from "../utils/errors.js";
import { CLOSED_LOST } from "./lead.service.js";

/** Dry-run is forced on by AI_DRY_RUN=true in the server environment, whatever the admin setting says. */
export const dryRunForcedByEnv = () => env.AI_DRY_RUN === "true";

async function row() {
  return prisma.aiSettings.upsert({ where: { id: "default" }, update: {}, create: { id: "default" } });
}

/** Settings as the API returns them. The encrypted key never leaves the server; only its last 4 characters do. */
export async function getAiSettings() {
  const r = await row();
  return {
    globalPause: r.globalPause,
    dryRun: r.dryRun || dryRunForcedByEnv(),
    dryRunForcedByEnv: dryRunForcedByEnv(),
    apiKeySaved: !!r.apiKeyEncrypted,
    apiKeyLast4: r.apiKeyEncrypted ? r.apiKeyLast4 : null,
    apiKeyUpdatedAt: r.apiKeyUpdatedAt,
    envKeyPresent: !!env.blank(env.ANTHROPIC_API_KEY),
    replyModel: r.replyModel || env.AI_REPLY_MODEL,
    classifyModel: r.classifyModel || env.AI_CLASSIFY_MODEL,
    sendWindowStart: r.sendWindowStart,
    sendWindowEnd: r.sendWindowEnd,
    defaultLeadAiMode: r.defaultLeadAiMode,
    updatedAt: r.updatedAt,
  };
}

export type AiSettingsPatch = {
  globalPause?: boolean;
  dryRun?: boolean;
  replyModel?: string | null;
  classifyModel?: string | null;
  sendWindowStart?: number;
  sendWindowEnd?: number;
  defaultLeadAiMode?: AiMode;
};

export async function updateAiSettings(patch: AiSettingsPatch, actorUserId: string) {
  if (patch.dryRun === false && dryRunForcedByEnv()) {
    throw ApiError.badRequest("Dry-run is forced on by AI_DRY_RUN=true in the server environment. Change it there to send real messages.");
  }
  const current = await row();
  const start = patch.sendWindowStart ?? current.sendWindowStart;
  const end = patch.sendWindowEnd ?? current.sendWindowEnd;
  if (start >= end) throw ApiError.badRequest("The send window must end after it starts");
  await prisma.aiSettings.update({ where: { id: "default" }, data: { ...patch, updatedById: actorUserId } });
  return getAiSettings();
}

/** What automated sending may do right now. Every AI send and automatic follow-up checks this first. */
export async function automationState() {
  const s = await getAiSettings();
  return { paused: s.globalPause, dryRun: s.dryRun, window: { start: s.sendWindowStart, end: s.sendWindowEnd } };
}

/** The AI reply mode a new lead starts with. */
export async function defaultLeadAiMode(): Promise<AiMode> {
  const r = await prisma.aiSettings.findUnique({ where: { id: "default" }, select: { defaultLeadAiMode: true } });
  return r?.defaultLeadAiMode ?? "DRAFT";
}

/**
 * Switches every open lead to `mode`. Leads a person turned OFF stay off unless `mode` is OFF,
 * and closed, finished, opted-out or deleted leads are left alone.
 */
export async function applyAiModeToOpenLeads(mode: AiMode) {
  const r = await prisma.lead.updateMany({
    where: {
      deletedAt: null,
      status: { notIn: [...CLOSED_LOST, "TREATMENT_DONE", "OPTED_OUT"] },
      aiMode: mode === "OFF" ? { not: "OFF" } : { notIn: ["OFF", mode] },
    },
    data: { aiMode: mode },
  });
  return r.count;
}
